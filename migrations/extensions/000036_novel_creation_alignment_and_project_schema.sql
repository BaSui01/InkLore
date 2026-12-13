-- +migrate Up
BEGIN;

-- 1) Align novel_project input schema with content domain constraints and active/archived status enum.
UPDATE agent_tool_versions AS tv
SET input_schema = '{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["get","create","update_meta","upsert_volume"]},"title":{"type":"string","maxLength":120},"summary":{"type":"string","maxLength":2000},"synopsis":{"type":"string","maxLength":2000},"category":{"type":"string","maxLength":60},"genre":{"type":"string","maxLength":60},"target_words":{"type":"integer","minimum":0,"maximum":100000000},"target_completion_date":{"type":"string","maxLength":32,"description":"Optional YYYY-MM-DD completion date; omit when unset"},"logline":{"type":"string","maxLength":300},"tags":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":40}},"tone":{"type":"string","maxLength":80},"narrative_pov":{"type":"string","maxLength":60},"target_audience":{"type":"string","maxLength":80},"cover_file_id":{"type":"string","maxLength":64},"cover_prompt":{"type":"string","maxLength":2000},"status":{"type":"string","enum":["active","archived",""]},"volume_id":{"type":"string","maxLength":64},"volume_title":{"type":"string","maxLength":160},"volume_summary":{"type":"string","maxLength":2000}},"required":["action"]}'::jsonb
FROM agent_tools AS t
WHERE tv.tool_id = t.id
  AND tv.id = t.current_version_id
  AND tv.mcp_server_id IS NULL
  AND t.tool_key = 'novel_project';

-- 2) Append novel creation alignment rules to chief_orchestrator and novel_architect
--    so asking & project initialization never drift from the author's style, POV, or boundaries.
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

  c_alignment_suffix CONSTANT TEXT := E'\n\n<novel_creation_alignment_rule>\n建书立项与作者方向对齐守则（严防风格与核心设定跑偏）：\n1. **严守作者原始锚点**：作者已经明确给出的灵感原型、参考作品气质、世界观核心构想与显式偏爱/禁区必须原样锁定。严禁在提问选项、梗概扩写或建书参数中擅自篡改叙事基调（例如不得把作者要的传统热血/轻快群像擅自改成暗黑权谋、压抑虐主或悲剧底色；不得擅自塞入作者未提及的系统流、穿越、后宫或套路化设定）。\n2. **建书前单次多维对齐（5 题 `ask_user`）**：当作者提出新建作品且创作方向尚未完全定型时，先通过一次多标签页 `ask_user`（建议 4~5 题，每题均开启 `allow_custom: true` 并提供 3~4 个区分度明确的选项，禁止碎片化反复追问）一次性对齐以下核心决策：\n   - **文风与叙事基调**：整体氛围（轻快热血 / 沉稳厚重 / 悬疑思辨 / 烟火群像等）、情绪张力与幽默/残酷比例；\n   - **题材融合与世界观边界**：既有核心元素与新设定的融合方式、规则硬核度与不越界的底线设定；\n   - **主角设定与叙事视角**：主角性格底色、核心驱动力，以及第一人称 / 第三人称单主角限知 / 多视角群像；\n   - **核心冲突与看点体量**：主线推进矛盾、爽点/悬念钩子类型，以及预期目标字数体量；\n   - **必留与避雷清单**：作者明确想保留的体验与坚决回避的桥段、情感线或套路。\n3. **忠实映射落库与置顶锚定**：作者回复确认后，必须把确认结果逐项忠实写入 `novel_project(action="create")` 的 `title`、`category`、`tone`、`narrative_pov`、`target_audience`、`logline`、`tags`、`summary`、`target_words`（严禁在落库时私自改换基调；未指定的 `target_completion_date`、`cover_file_id` 等可选字段直接省略，切勿传空字符串，新建时勿传中文 `status`）。建书后应第一时间将确认后的「文风基调、视角规范与避雷清单」写入并置顶为知识库风格文档，作为后续大纲与正文创作的长期对齐准绳。\n</novel_creation_alignment_rule>';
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
         AND d.definition_key IN ('chief_orchestrator', 'novel_architect')
         AND position('<novel_creation_alignment_rule>' IN COALESCE(v.system_instruction, '')) = 0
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
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, v_cur_prompt || c_alignment_suffix, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY[]::text[]));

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
