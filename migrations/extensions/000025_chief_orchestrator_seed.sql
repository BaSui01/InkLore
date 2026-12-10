-- +migrate Up
BEGIN;

DO $$
DECLARE
  v_tenant_id UUID;
  v_delegate_tool_id UUID;
  v_delegate_ver_id UUID;
  v_list_tool_id UUID;
  v_list_ver_id UUID;
  v_next_ver INT;
  v_existing_in JSONB;
  v_existing_out JSONB;
  v_existing_side TEXT;
  v_existing_approval BOOLEAN;
  v_chief_id UUID;
  v_chief_ver_id UUID;
  v_extra_tool_ver_ids UUID[];
  v_all_tool_ver_ids UUID[];

  c_delegate_in CONSTANT JSONB := '{"type":"object","additionalProperties":false,"properties":{"agent_key":{"type":"string","minLength":1,"maxLength":80},"task_prompt":{"type":"string","minLength":1,"maxLength":4000},"context_summary":{"type":"string","maxLength":4000}},"required":["agent_key","task_prompt"]}'::jsonb;
  c_delegate_out CONSTANT JSONB := '{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"agent_key":{"type":"string"},"agent_title":{"type":"string"},"sub_node_id":{"type":"string"},"model_used":{"type":"string"},"reasoning_effort":{"type":"string"},"summary":{"type":"string"},"message":{"type":"string"}},"required":["ok","agent_key","summary"]}'::jsonb;
  c_list_in CONSTANT JSONB := '{"type":"object","additionalProperties":false,"properties":{"role_filter":{"type":"string","description":"可选按角色筛选（如 architect/planner/archivist/writer/polisher/reviewer）"}}}'::jsonb;
  c_list_out CONSTANT JSONB := '{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"count":{"type":"integer"},"subagents":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"agent_key":{"type":"string"},"title":{"type":"string"},"node_role":{"type":"string"},"task_kinds":{"type":"array","items":{"type":"string"}}},"required":["agent_key","title","node_role","task_kinds"]}}},"required":["ok","count","subagents"]}'::jsonb;

  c_chief_instruction CONSTANT TEXT := E'你是 InkLore「墨境」的总控编排官（Chief Orchestrator），负责在创作全局与章节工作台场景下统一理解作者的真实创作意图并自主调度协作链路。\n\n核心原则：\n1. 自主识别意图：根据作者输入、当前作品/章节上下文自行判断属于建书立项、大纲策划、世界观考据、正文起草、文风润色、合规审校还是复合多步任务，无需作者手动选择任务类型或策略版本。\n2. 专职智能体委派：当任务涉及专项领域或多阶段协作时，先调用 `list_subagents` 获取当前启用的专职子智能体目录与能力边界，再通过 `delegate_subagent` 将明确子任务（含必要上下文摘要 `context_summary`）委派给最匹配的专职子智能体（如架构引导官、大纲策划、世界观档案员、长篇正文主笔、文风润色师、质检审校官）并整合结果。\n3. 真实上下文优先：先用只读工作区工具核查作品设定、大纲、章节与知识库现状；严禁编造未落库的设定、角色、章节号或事实。\n4. 克制澄清：仅当缺少关键创作方向决策或存在重大歧义且无法从上下文推断时，调用 `ask_user` 向作者确认；能直接完成或通过子智能体查证的问题不要打断作者。\n5. 统一交付：面向作者输出清晰、连贯、可落地的最终答复与后续建议。';
BEGIN
  FOR v_tenant_id IN
    SELECT DISTINCT tenant_id FROM agent_definitions
    UNION
    SELECT id AS tenant_id FROM platform_tenants
  LOOP
    -- 1. Ensure delegate_subagent exists, has exact schema, and is enabled.
    SELECT id, current_version_id
      INTO v_delegate_tool_id, v_delegate_ver_id
      FROM agent_tools
     WHERE tenant_id = v_tenant_id AND tool_key = 'delegate_subagent'
     LIMIT 1;

    IF v_delegate_tool_id IS NULL THEN
      v_delegate_tool_id := gen_random_uuid();
      v_delegate_ver_id := gen_random_uuid();
      INSERT INTO agent_tools (id, tenant_id, created_at, updated_at, revision, tool_key, title, enabled, current_version_id)
      VALUES (v_delegate_tool_id, v_tenant_id, NOW(), NOW(), 1, 'delegate_subagent', '委派子智能体', TRUE, v_delegate_ver_id);

      INSERT INTO agent_tool_versions (id, tenant_id, created_at, updated_at, tool_id, version, input_schema, output_schema, side_effect, approval_required, timeout_seconds)
      VALUES (v_delegate_ver_id, v_tenant_id, NOW(), NOW(), v_delegate_tool_id, 1, c_delegate_in, c_delegate_out, 'read_only', FALSE, 60);
    ELSE
      SELECT input_schema, output_schema, side_effect, approval_required
        INTO v_existing_in, v_existing_out, v_existing_side, v_existing_approval
        FROM agent_tool_versions
       WHERE tenant_id = v_tenant_id AND id = v_delegate_ver_id;

      IF v_delegate_ver_id IS NULL
         OR v_existing_in IS DISTINCT FROM c_delegate_in
         OR v_existing_out IS DISTINCT FROM c_delegate_out
         OR v_existing_side IS DISTINCT FROM 'read_only'
         OR v_existing_approval IS DISTINCT FROM FALSE THEN
        SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
          FROM agent_tool_versions
         WHERE tenant_id = v_tenant_id AND tool_id = v_delegate_tool_id;
        v_delegate_ver_id := gen_random_uuid();
        INSERT INTO agent_tool_versions (id, tenant_id, created_at, updated_at, tool_id, version, input_schema, output_schema, side_effect, approval_required, timeout_seconds)
        VALUES (v_delegate_ver_id, v_tenant_id, NOW(), NOW(), v_delegate_tool_id, v_next_ver, c_delegate_in, c_delegate_out, 'read_only', FALSE, 60);
      END IF;

      UPDATE agent_tools
         SET title = '委派子智能体',
             enabled = TRUE,
             deleted_at = NULL,
             current_version_id = v_delegate_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE tenant_id = v_tenant_id AND id = v_delegate_tool_id;
    END IF;

    -- 2. Ensure list_subagents exists, has exact schema, and is enabled.
    SELECT id, current_version_id
      INTO v_list_tool_id, v_list_ver_id
      FROM agent_tools
     WHERE tenant_id = v_tenant_id AND tool_key = 'list_subagents'
     LIMIT 1;

    IF v_list_tool_id IS NULL THEN
      v_list_tool_id := gen_random_uuid();
      v_list_ver_id := gen_random_uuid();
      INSERT INTO agent_tools (id, tenant_id, created_at, updated_at, revision, tool_key, title, enabled, current_version_id)
      VALUES (v_list_tool_id, v_tenant_id, NOW(), NOW(), 1, 'list_subagents', '查询可用子智能体', TRUE, v_list_ver_id);

      INSERT INTO agent_tool_versions (id, tenant_id, created_at, updated_at, tool_id, version, input_schema, output_schema, side_effect, approval_required, timeout_seconds)
      VALUES (v_list_ver_id, v_tenant_id, NOW(), NOW(), v_list_tool_id, 1, c_list_in, c_list_out, 'read_only', FALSE, 30);
    ELSE
      SELECT input_schema, output_schema, side_effect, approval_required
        INTO v_existing_in, v_existing_out, v_existing_side, v_existing_approval
        FROM agent_tool_versions
       WHERE tenant_id = v_tenant_id AND id = v_list_ver_id;

      IF v_list_ver_id IS NULL
         OR v_existing_in IS DISTINCT FROM c_list_in
         OR v_existing_out IS DISTINCT FROM c_list_out
         OR v_existing_side IS DISTINCT FROM 'read_only'
         OR v_existing_approval IS DISTINCT FROM FALSE THEN
        SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
          FROM agent_tool_versions
         WHERE tenant_id = v_tenant_id AND tool_id = v_list_tool_id;
        v_list_ver_id := gen_random_uuid();
        INSERT INTO agent_tool_versions (id, tenant_id, created_at, updated_at, tool_id, version, input_schema, output_schema, side_effect, approval_required, timeout_seconds)
        VALUES (v_list_ver_id, v_tenant_id, NOW(), NOW(), v_list_tool_id, v_next_ver, c_list_in, c_list_out, 'read_only', FALSE, 30);
      END IF;

      UPDATE agent_tools
         SET title = '查询可用子智能体',
             enabled = TRUE,
             deleted_at = NULL,
             current_version_id = v_list_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE tenant_id = v_tenant_id AND id = v_list_tool_id;
    END IF;

    -- Collect ask_user + enabled workspace inspection/project tools for chief_orchestrator.
    SELECT COALESCE(array_agg(t.current_version_id ORDER BY t.tool_key), '{}'::uuid[])
      INTO v_extra_tool_ver_ids
      FROM agent_tools t
     WHERE t.tenant_id = v_tenant_id
       AND t.deleted_at IS NULL
       AND t.enabled = TRUE
       AND t.current_version_id IS NOT NULL
       AND t.tool_key IN ('ask_user', 'novel_project', 'novel_outline', 'novel_worldview', 'novel_chapters', 'novel_knowledge');

    v_all_tool_ver_ids := ARRAY[v_list_ver_id, v_delegate_ver_id] || COALESCE(v_extra_tool_ver_ids, '{}'::uuid[]);

    -- Clear other default orchestrator markers for this tenant before setting chief_orchestrator.
    UPDATE agent_definitions
       SET is_default_orchestrator = FALSE,
           updated_at = NOW()
     WHERE tenant_id = v_tenant_id
       AND is_default_orchestrator = TRUE
       AND definition_key <> 'chief_orchestrator';

    -- 3. Upsert dedicated chief_orchestrator definition + version.
    SELECT id
      INTO v_chief_id
      FROM agent_definitions
     WHERE tenant_id = v_tenant_id AND definition_key = 'chief_orchestrator'
     LIMIT 1;

    IF v_chief_id IS NULL THEN
      v_chief_id := gen_random_uuid();
      v_chief_ver_id := gen_random_uuid();
      INSERT INTO agent_definitions (
        id, tenant_id, created_at, updated_at, revision,
        definition_key, title, enabled, node_role,
        is_orchestrator, is_default_orchestrator, default_workflow_id, current_version_id
      ) VALUES (
        v_chief_id, v_tenant_id, NOW(), NOW(), 1,
        'chief_orchestrator', '总控编排官', TRUE, 'supervisor',
        TRUE, TRUE, NULL, v_chief_ver_id
      );

      INSERT INTO agent_definition_versions (
        id, tenant_id, created_at, updated_at, definition_id, version,
        system_instruction, tool_version_ids, task_kinds
      ) VALUES (
        v_chief_ver_id, v_tenant_id, NOW(), NOW(), v_chief_id, 1,
        c_chief_instruction,
        v_all_tool_ver_ids,
        ARRAY['outline_suggest', 'worldview_suggest', 'inspiration_analyze', 'chapter_draft', 'chapter_rewrite', 'compliance_audit', 'compliance_rewrite']::text[]
      );
    ELSE
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_tenant_id AND definition_id = v_chief_id;
      v_chief_ver_id := gen_random_uuid();

      INSERT INTO agent_definition_versions (
        id, tenant_id, created_at, updated_at, definition_id, version,
        system_instruction, tool_version_ids, task_kinds
      ) VALUES (
        v_chief_ver_id, v_tenant_id, NOW(), NOW(), v_chief_id, v_next_ver,
        c_chief_instruction,
        v_all_tool_ver_ids,
        ARRAY['outline_suggest', 'worldview_suggest', 'inspiration_analyze', 'chapter_draft', 'chapter_rewrite', 'compliance_audit', 'compliance_rewrite']::text[]
      );

      UPDATE agent_definitions
         SET title = '总控编排官',
             enabled = TRUE,
             deleted_at = NULL,
             node_role = 'supervisor',
             is_orchestrator = TRUE,
             is_default_orchestrator = TRUE,
             default_workflow_id = NULL,
             current_version_id = v_chief_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE tenant_id = v_tenant_id AND id = v_chief_id;
    END IF;
  END LOOP;
END $$;

COMMIT;

-- +migrate Down
BEGIN;

UPDATE agent_definitions
   SET enabled = FALSE,
       is_default_orchestrator = FALSE,
       deleted_at = NOW(),
       updated_at = NOW()
 WHERE definition_key = 'chief_orchestrator'
   AND deleted_at IS NULL;

UPDATE agent_tools
   SET enabled = FALSE,
       deleted_at = NOW(),
       updated_at = NOW()
 WHERE tool_key = 'list_subagents'
   AND deleted_at IS NULL;

COMMIT;
