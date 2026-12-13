-- +migrate Up
BEGIN;

-- 1) Update novel_outline tool schema to include valid clue_status / to_status enums.
UPDATE agent_tool_versions AS tv
SET input_schema = '{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["read","upsert_node","upsert_beat","upsert_scene","upsert_clue"]},"level":{"type":"string","enum":["master","volume","chapter","scene",""]},"limit":{"type":"integer","minimum":1,"maximum":100},"node_id":{"type":"string","maxLength":64},"parent_id":{"type":"string","maxLength":64},"target_id":{"type":"string","maxLength":64},"beat_id":{"type":"string","maxLength":64},"scene_id":{"type":"string","maxLength":64},"clue_id":{"type":"string","maxLength":64},"title":{"type":"string","maxLength":160},"summary":{"type":"string","maxLength":2000},"description":{"type":"string","maxLength":4000},"status":{"type":"string","maxLength":40},"beat_type":{"type":"string","maxLength":64},"hook_type":{"type":"string","maxLength":64},"tension":{"type":"number","minimum":0,"maximum":100},"expected_words":{"type":"integer","minimum":0,"maximum":200000},"pov_entity_id":{"type":"string","maxLength":64},"location_entity_id":{"type":"string","maxLength":64},"pov_entity_name":{"type":"string","maxLength":120},"location_entity_name":{"type":"string","maxLength":120},"planned_reveal_node_id":{"type":"string","maxLength":64},"clue_status":{"type":"string","enum":["planned","planted","developing","revealed","closed","abandoned",""]},"to_status":{"type":"string","enum":["planted","developing","revealed","closed","abandoned",""]},"reason":{"type":"string","maxLength":500}},"required":["action"]}'::jsonb
FROM agent_tools AS t
WHERE tv.tool_id = t.id
  AND tv.id = t.current_version_id
  AND tv.mcp_server_id IS NULL
  AND t.tool_key = 'novel_outline';

-- 2) Append natural user-facing expression guard to built-in agent instructions
--    so agents never leak internal XML tags, tool keys, or field names to authors.
DO $$
DECLARE
  v_rec RECORD;
  v_def_id UUID;
  v_cur_ver_id UUID;
  v_cur_prompt TEXT;
  v_tool_ids UUID[];
  v_task_kinds TEXT[];
  v_next_ver INT;
  v_new_ver_id UUID;

  c_guard_suffix CONSTANT TEXT := E'\n\n<user_facing_language_guard>\n面向作者自然表达规范（严禁术语泄漏）：\n- 无论是在正文回复、阶段汇报还是向作者发起 `ask_user` 确认提问中，**严禁**出现内部 XML 标签、系统字段名、工具函数名或原始 UUID（例如禁止写 `<novel_meta>`、《novel_meta》、`worldview_facts`、`knowledge_docs`、`outline_and_clues`、`novel_outline`、`upsert_clue`、`node_id`、`entity_id` 等开发术语）。\n- 请统一使用面向创作者的自然中文表达，例如“作品简介/作品设定”“全书大纲与分卷”“角色设定与关系图谱”“置顶文风资料”“当前章节正文”。\n</user_facing_language_guard>';
BEGIN
  FOR v_rec IN
    SELECT DISTINCT tenant_id FROM agent_definitions
  LOOP
    FOR v_def_id, v_cur_ver_id, v_cur_prompt IN
      SELECT d.id, d.current_version_id, COALESCE(v.system_instruction, '')
        FROM agent_definitions d
        JOIN agent_definition_versions v ON v.id = d.current_version_id
       WHERE d.tenant_id = v_rec.tenant_id
         AND d.deleted_at IS NULL
         AND position('<user_facing_language_guard>' IN COALESCE(v.system_instruction, '')) = 0
    LOOP
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY[]::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;

      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;

      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, v_cur_prompt || c_guard_suffix, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY[]::text[]));

      UPDATE agent_definitions
         SET current_version_id = v_new_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE id = v_def_id;
    END LOOP;
  END LOOP;
END $$;

COMMIT;

-- +migrate Down
BEGIN;
SELECT 1;
COMMIT;
