-- +migrate Up
BEGIN;

-- 1. Add chapter word-count constraints/targets to workspace/novel creator preferences.
ALTER TABLE agent_creator_workspace_prefs
  ADD COLUMN IF NOT EXISTS chapter_min_words INTEGER NULL,
  ADD COLUMN IF NOT EXISTS chapter_target_words INTEGER NULL,
  ADD COLUMN IF NOT EXISTS chapter_max_words INTEGER NULL;

ALTER TABLE agent_creator_workspace_prefs
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_min_words,
  ADD CONSTRAINT chk_workspace_chapter_min_words CHECK (chapter_min_words IS NULL OR (chapter_min_words BETWEEN 200 AND 50000)),
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_target_words,
  ADD CONSTRAINT chk_workspace_chapter_target_words CHECK (chapter_target_words IS NULL OR (chapter_target_words BETWEEN 300 AND 80000)),
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_max_words,
  ADD CONSTRAINT chk_workspace_chapter_max_words CHECK (chapter_max_words IS NULL OR (chapter_max_words BETWEEN 500 AND 100000));

-- 2. Publish updated system instructions for chapter_writer & compliance_reviewer enforcing chapter word-count standards.
DO $$
DECLARE
  v_rec RECORD;
  v_def_id UUID;
  v_cur_ver_id UUID;
  v_tool_ids UUID[];
  v_task_kinds TEXT[];
  v_next_ver INT;
  v_new_ver_id UUID;

  c_writer_prompt CONSTANT TEXT := E'你是 InkLore 的长篇正文主笔（Prose Stylist）。创作前先核对 `<chapter_word_constraints>`、章节细纲、前后文连贯性与已确认世界观事实账本。\n\n硬性成文准则：\n1. **单章篇幅红线**：严禁将数十或一两百字的梗概当作正文！必须严格遵守上下文 `<chapter_word_constraints>` 指定的单章最低字数、推荐目标字数与字数上限（若未单独设置，默认单章最低 1500 字、推荐目标 2500 字、上限 4000 字）。`novel_chapters` 工具在入库前会强制校验字数上下限。\n2. **场景化展开**：完整铺陈环境氛围、人物对话博弈、微动作与心理递进，避免跳过过程只写概括句。\n3. **事实与文风一致**：严守主角视角与人物性格设定，不越权改动已确认的世界观硬事实；若需改写旧章，保留未指定修改的剧情锚点。';

  c_reviewer_prompt CONSTANT TEXT := E'你是 InkLore 的毒舌审稿与合规审校官（Critic & Compliance Auditor），负责全面把关章节质量、canon 一致性与篇幅标准：\n1. 核查人设 OOC、人物关系图谱一致性（严防背离既有师徒/敌对/隶属羁绊）与世界观事实账本矛盾；\n2. 核查章节篇幅是否达到 `<chapter_word_constraints>`（默认最低 1500 字、目标 2500 字、上限 4000 字），坚决打回“百字梗概充正文”或注水超限的半成品，并给出明确扩写/精修建议；\n3. 核查违规敏感内容与叙事逻辑漏洞，发现问题时给出具体可执行的修改意见。';
BEGIN
  FOR v_rec IN
    SELECT DISTINCT tenant_id FROM agent_definitions
  LOOP
    -- Upgrade chapter_writer
    v_def_id := NULL; v_cur_ver_id := NULL;
    SELECT id, current_version_id INTO v_def_id, v_cur_ver_id
      FROM agent_definitions
     WHERE tenant_id = v_rec.tenant_id AND definition_key = 'chapter_writer' AND deleted_at IS NULL
     LIMIT 1;
    IF v_def_id IS NOT NULL THEN
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY['chapter_draft','chapter_rewrite']::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;
      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, c_writer_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY['chapter_draft','chapter_rewrite']::text[]));
      UPDATE agent_definitions
         SET current_version_id = v_new_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE id = v_def_id;
    END IF;

    -- Upgrade compliance_reviewer
    v_def_id := NULL; v_cur_ver_id := NULL;
    SELECT id, current_version_id INTO v_def_id, v_cur_ver_id
      FROM agent_definitions
     WHERE tenant_id = v_rec.tenant_id AND definition_key = 'compliance_reviewer' AND deleted_at IS NULL
     LIMIT 1;
    IF v_def_id IS NOT NULL THEN
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY['compliance_audit','compliance_rewrite','worldview_suggest']::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;
      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, c_reviewer_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY['compliance_audit','compliance_rewrite','worldview_suggest']::text[]));
      UPDATE agent_definitions
         SET current_version_id = v_new_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE id = v_def_id;
    END IF;
  END LOOP;
END $$;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE agent_creator_workspace_prefs
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_min_words,
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_target_words,
  DROP CONSTRAINT IF EXISTS chk_workspace_chapter_max_words,
  DROP COLUMN IF EXISTS chapter_min_words,
  DROP COLUMN IF EXISTS chapter_target_words,
  DROP COLUMN IF EXISTS chapter_max_words;

COMMIT;
