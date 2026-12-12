-- +migrate Up
BEGIN;

DO $$
DECLARE
  v_tenant_id UUID;
  v_def_id UUID;
  v_ver_id UUID;
  v_wf_id UUID;
  v_wf_ver_id UUID;
  v_tool_ids UUID[];
  v_arch_ver_id UUID;
  v_plan_ver_id UUID;
  v_world_ver_id UUID;
  v_writer_ver_id UUID;
  v_polish_ver_id UUID;
  v_review_ver_id UUID;
  v_manifest JSONB;
BEGIN
  FOR v_tenant_id IN
    SELECT DISTINCT tenant_id FROM agent_definitions
    UNION
    SELECT id AS tenant_id FROM platform_tenants
  LOOP
    -- Collect active tenant tool versions for editorial agents.
    SELECT COALESCE(ARRAY_AGG(current_version_id), ARRAY[]::uuid[])
      INTO v_tool_ids
      FROM agent_tools
     WHERE tenant_id = v_tenant_id
       AND enabled = TRUE
       AND deleted_at IS NULL
       AND current_version_id IS NOT NULL
       AND tool_key IN (
         'novel_project', 'novel_chapters', 'novel_chapter_delete',
         'novel_outline', 'novel_worldview', 'novel_knowledge',
         'novel_generate_image', 'web_research', 'ask_user'
       );

    -- 1. novel_architect
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'novel_architect' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'novel_architect', '小说架构引导官', TRUE, 'supervisor', TRUE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的小说架构引导官，负责从一句话脑洞到完整立项：通过 novel_project 建书、分卷，并用 novel_outline/novel_worldview 确立全书主线基调。',
        v_tool_ids, ARRAY['outline_suggest','worldview_suggest','inspiration_analyze']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 2. outline_planner
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'outline_planner' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'outline_planner', '大纲与结构策划', TRUE, 'supervisor', TRUE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的大纲与节奏策划师，负责卷/章/场景节点拆解、情绪张力(0-100)规划以及伏笔线索的埋设与回收追踪。',
        v_tool_ids, ARRAY['outline_suggest','chapter_draft']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 3. worldview_archivist
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'worldview_archivist' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'worldview_archivist', '世界观与考据档案员', TRUE, 'structure', FALSE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的世界观与考据档案员（Lorekeeper），负责维护人物卡、力量体系、地理势力、关系图谱与事实账本一致性核验（check_facts），严防吃设定。',
        v_tool_ids, ARRAY['worldview_suggest','outline_suggest']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 4. chapter_writer
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'chapter_writer' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'chapter_writer', '长篇正文主笔', TRUE, 'writer', FALSE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的金牌长篇正文主笔，严格承接大纲、前文滚动摘要与世界观事实账本创作高代入感、画面感强且伏笔呼应的小说正文，并通过 novel_chapters 落草稿。',
        v_tool_ids, ARRAY['chapter_draft','chapter_rewrite']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 5. prose_polisher
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'prose_polisher' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'prose_polisher', '文风润色师', TRUE, 'polisher', FALSE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的精修润色编辑，专精去除 AI 腔调、压缩冗余叙述、强化对白潜台词与情绪张力，并在尊重作者文风偏好卡的前提下逐段精修。',
        v_tool_ids, ARRAY['chapter_rewrite','compliance_rewrite']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 6. compliance_reviewer
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'compliance_reviewer' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'compliance_reviewer', '质检与合规审校官', TRUE, 'reviewer', FALSE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的毒舌审稿与合规审校官，负责核查人设 OOC、事实账本矛盾、章节水字数与违规敏感风险，并给出可执行修订意见或重写指令。',
        v_tool_ids, ARRAY['compliance_audit','compliance_rewrite','worldview_suggest']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- 7. art_director (visual studio subagent)
    IF NOT EXISTS (SELECT 1 FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'art_director' AND deleted_at IS NULL) THEN
      v_def_id := gen_random_uuid();
      v_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (id, tenant_id, created_at, updated_at, revision, definition_key, title, enabled, node_role, is_orchestrator, is_default_orchestrator)
      VALUES (v_def_id, v_tenant_id, NOW(), NOW(), 1, 'art_director', '视觉与美术导演', TRUE, 'tool', FALSE, FALSE);
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_ver_id, v_tenant_id, NOW(), NOW(), v_def_id, 1,
        '你是 InkLore 的美术导演（Art Director），根据作品题材基调、人物外貌设定与场景氛围撰写精准提示词，调用 novel_generate_image 生成封面、角色立绘与关键场景插画。',
        v_tool_ids, ARRAY['worldview_suggest','outline_suggest','chapter_draft','inspiration_analyze']::text[]);
      UPDATE agent_definitions SET current_version_id = v_ver_id WHERE id = v_def_id;
    END IF;

    -- Resolve current definition_version_ids for default workflow seeds.
    SELECT current_version_id INTO v_arch_ver_id   FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'novel_architect' LIMIT 1;
    SELECT current_version_id INTO v_plan_ver_id   FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'outline_planner' LIMIT 1;
    SELECT current_version_id INTO v_world_ver_id  FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'worldview_archivist' LIMIT 1;
    SELECT current_version_id INTO v_writer_ver_id FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'chapter_writer' LIMIT 1;
    SELECT current_version_id INTO v_polish_ver_id FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'prose_polisher' LIMIT 1;
    SELECT current_version_id INTO v_review_ver_id FROM agent_definitions WHERE tenant_id = v_tenant_id AND definition_key = 'compliance_reviewer' LIMIT 1;

    -- Seed default chapter production workflow if missing.
    IF NOT EXISTS (SELECT 1 FROM agent_workflows WHERE tenant_id = v_tenant_id AND workflow_key = 'chapter_production_pipeline' AND deleted_at IS NULL)
       AND v_plan_ver_id IS NOT NULL AND v_writer_ver_id IS NOT NULL AND v_polish_ver_id IS NOT NULL AND v_review_ver_id IS NOT NULL THEN
      v_wf_id := gen_random_uuid();
      v_wf_ver_id := gen_random_uuid();
      v_manifest := jsonb_build_object(
        'nodes', jsonb_build_array(
          jsonb_build_object('node_key', 'structure_plan', 'role', 'structure', 'depends_on', jsonb_build_array(), 'required', TRUE, 'definition_version_id', v_plan_ver_id, 'input_bindings', jsonb_build_array()),
          jsonb_build_object('node_key', 'draft_chapter', 'role', 'writer', 'depends_on', jsonb_build_array('structure_plan'), 'required', TRUE, 'definition_version_id', v_writer_ver_id, 'input_bindings', jsonb_build_array(jsonb_build_object('source_node', 'structure_plan', 'source_pointer', '', 'target_parameter', 'chapter_outline_plan'))),
          jsonb_build_object('node_key', 'polish_prose', 'role', 'polisher', 'depends_on', jsonb_build_array('draft_chapter'), 'required', TRUE, 'definition_version_id', v_polish_ver_id, 'input_bindings', jsonb_build_array(jsonb_build_object('source_node', 'draft_chapter', 'source_pointer', '', 'target_parameter', 'draft_text'))),
          jsonb_build_object('node_key', 'audit_canon', 'role', 'reviewer', 'depends_on', jsonb_build_array('polish_prose'), 'required', TRUE, 'definition_version_id', v_review_ver_id, 'input_bindings', jsonb_build_array(jsonb_build_object('source_node', 'polish_prose', 'source_pointer', '', 'target_parameter', 'candidate_prose')))
        )
      );
      INSERT INTO agent_workflows (id, tenant_id, created_at, updated_at, revision, workflow_key, title, enabled, is_default, scene, current_version_id)
      VALUES (v_wf_id, v_tenant_id, NOW(), NOW(), 1, 'chapter_production_pipeline', '章节创作与润色审校流水线', TRUE, FALSE, 'general', v_wf_ver_id);
      INSERT INTO agent_workflow_versions (id, tenant_id, created_at, updated_at, workflow_id, version, manifest, manifest_hash)
      VALUES (v_wf_ver_id, v_tenant_id, NOW(), NOW(), v_wf_id, 1, v_manifest, md5(v_manifest::text));
    END IF;
  END LOOP;
END $$;

COMMIT;

-- +migrate Down
BEGIN;

DELETE FROM agent_definitions
 WHERE definition_key = 'art_director'
   AND revision = 1;

COMMIT;
