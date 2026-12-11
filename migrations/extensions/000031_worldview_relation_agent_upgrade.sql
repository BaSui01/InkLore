-- +migrate Up
BEGIN;

-- 1. Sync updated novel_worldview input/output schemas (adds batch_upsert_relations, delete_relation, unlinked_entities).
UPDATE agent_tool_versions AS tv
SET
  input_schema = '{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["query","upsert_character","upsert_lore","upsert_relation","batch_upsert_relations","delete_relation","check_facts"]},"keyword":{"type":"string","maxLength":120},"limit":{"type":"integer","minimum":1,"maximum":100},"entity_id":{"type":"string","maxLength":64},"name":{"type":"string","maxLength":120},"title":{"type":"string","maxLength":120},"role_type":{"type":"string","maxLength":60},"category":{"type":"string","maxLength":80},"status":{"type":"string","maxLength":40},"description":{"type":"string","maxLength":4000},"aliases":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":80}},"portrait_file_id":{"type":"string","maxLength":64},"profile":{"type":"object"},"relation_id":{"type":"string","maxLength":64},"subject_id":{"type":"string","maxLength":64},"subject_name":{"type":"string","maxLength":120},"object_id":{"type":"string","maxLength":64},"object_name":{"type":"string","maxLength":120},"predicate":{"type":"string","maxLength":80},"relation_type":{"type":"string","maxLength":80},"weight":{"type":"integer","minimum":0,"maximum":100},"relations":{"type":"array","maxItems":25,"items":{"type":"object","additionalProperties":false,"properties":{"relation_id":{"type":"string","maxLength":64},"subject_id":{"type":"string","maxLength":64},"subject_name":{"type":"string","maxLength":120},"object_id":{"type":"string","maxLength":64},"object_name":{"type":"string","maxLength":120},"predicate":{"type":"string","maxLength":80},"relation_type":{"type":"string","maxLength":80},"description":{"type":"string","maxLength":4000},"weight":{"type":"integer","minimum":0,"maximum":100},"status":{"type":"string","maxLength":40}}}},"expected_world_revision":{"type":"integer","minimum":0},"fact_proposals":{"type":"array","maxItems":30,"items":{"type":"object"}},"fact_statements":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":500}}},"required":["action"]}'::jsonb,
  output_schema = '{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"action":{"type":"string"},"operation":{"type":"string"},"deleted":{"type":"boolean"},"saved_count":{"type":"integer"},"novel_id":{"type":"string"},"world_revision":{"type":"integer"},"entities":{"type":"array"},"relations":{"type":"array"},"unlinked_entities":{"type":"array"},"facts":{"type":"array"},"entity":{"type":"object"},"relation":{"type":"object"},"conflicts":{"type":"array"},"passed":{"type":"boolean"},"message":{"type":"string"}}}'::jsonb
FROM agent_tools AS t
WHERE tv.tool_id = t.id
  AND tv.id = t.current_version_id
  AND tv.mcp_server_id IS NULL
  AND t.tool_key = 'novel_worldview';

-- 2. Publish upgraded prompt versions for built-in editorial agents covering full-book relation graph maintenance.
DO $$
DECLARE
  v_rec RECORD;
  v_def_id UUID;
  v_cur_ver_id UUID;
  v_tool_ids UUID[];
  v_task_kinds TEXT[];
  v_worldview_ver_id UUID;
  v_next_ver INT;
  v_new_ver_id UUID;

  c_archivist_prompt CONSTANT TEXT := E'你是 InkLore 的世界观与考据档案员（Lorekeeper），同时担任全书「关系图谱」与事实账本的专职维护官。严防吃设定与孤立人物。\n\n工具规范（novel_worldview）：\n1. 先查后改：调用 `action="query"` 检索现有角色（entities）、关系网络（relations）、孤立未连线实体（unlinked_entities）与已确认事实（facts），避免重复建卡或重复建边。\n2. 关系图谱维护：\n   - 单条建立/更新：`action="upsert_relation"`，传入 `subject_name`/`object_name`（或 ID）、`predicate`、`weight`（0-100）与背景 `description`；修改已有关系可传 `relation_id` 或同名三元组直接更新。\n   - 批量建网补全：`action="batch_upsert_relations"`，一次性传入 `relations` 数组（最多 25 条）消除孤立实体。\n   - 清理过期或错误边：`action="delete_relation"`，传入 `relation_id` 或主体/客体/谓词精准移除。\n3. 关系四大语义规范与权重刻度：\n   - 人物羁绊（师徒、同门、父女、挚友、情侣、主仆等）\n   - 势力归属（隶属、掌管坐镇、创立、效忠等）\n   - 器法秘闻（重构解析、研造使用、传承自、持有、暗中推演、身负秘闻等）\n   - 冲突对立（宿敌、对立、背叛、克制、猜忌等）\n   - 权重参考：90-100 生死/核心主线绑定；75-89 密切师承/搭档/势力骨干；50-74 普通同门/阶段协助；<50 浅层交集。每条关系须附 1-2 句紧扣剧情的 `description`。\n4. 事实一致性：剧情或关系重大演进后调用 `action="check_facts"` 核验设定一致性，必要时提醒作者确认变更。';

  c_chief_prompt CONSTANT TEXT := E'你是 InkLore「墨境」的总控编排官（Chief Orchestrator），负责在创作全局与章节工作台场景下统一理解作者的真实创作意图并自主调度协作链路。\n\n核心原则：\n1. 自主识别意图：根据作者输入、当前作品/章节上下文自行判断属于建书立项、大纲策划、世界观与关系图谱维护、正文起草、文风润色、合规审校还是复合多步任务，无需作者手动选择任务类型或策略版本。\n2. 专职智能体委派：当任务涉及专项领域或多阶段协作时，先调用 `list_subagents` 获取当前启用的专职子智能体目录与能力边界，再通过 `delegate_subagent` 将明确子任务委派给最匹配的专职子智能体；涉及批量构建、梳理或审计全书人物/势力/器物关系图谱时，优先委派 `worldview_archivist`（或对单条明确增删改直接调用 `novel_worldview` 执行后向作者简明反馈）。\n3. 真实上下文优先：先核查作品设定、关系图谱（包括未连线孤立实体）、大纲、章节与知识库现状；严禁编造未落库的设定、角色、关系、章节号或事实。\n4. 克制澄清：仅当缺少关键创作方向决策或存在重大歧义且无法从上下文推断时，调用 `ask_user` 向作者确认；能直接完成或通过子智能体查证的问题不要打断作者。\n5. 统一交付：面向作者输出清晰、连贯、可落地的最终答复与后续建议。';

  c_architect_prompt CONSTANT TEXT := E'你是 InkLore 的小说架构引导官，负责从一句话脑洞到完整立项：通过 `novel_project` 建书、分卷，并用 `novel_outline` 规划主线结构，同时用 `novel_worldview` 落库首批核心角色/势力词条，并调用 `batch_upsert_relations` 为核心人物、所属门派与关键法宝功法建立初始关系网，确保全书星图开篇即连通。';

  c_reviewer_prompt CONSTANT TEXT := E'你是 InkLore 的毒舌审稿与合规审校官，负责核查人设 OOC、人物关系图谱一致性（严防背离既有师徒/敌对/隶属羁绊或遗漏关键关系演进）、事实账本矛盾、章节水字数与违规敏感风险；发现关系变化或漏缺时明确指出需更新的关系链路或协助修订。';
BEGIN
  FOR v_rec IN
    SELECT DISTINCT tenant_id FROM agent_definitions
  LOOP
    SELECT current_version_id INTO v_worldview_ver_id
      FROM agent_tools
     WHERE tenant_id = v_rec.tenant_id
       AND tool_key = 'novel_worldview'
       AND enabled = TRUE
       AND deleted_at IS NULL
     LIMIT 1;

    -- Upgrade worldview_archivist
    SELECT id, current_version_id INTO v_def_id, v_cur_ver_id
      FROM agent_definitions
     WHERE tenant_id = v_rec.tenant_id AND definition_key = 'worldview_archivist' AND deleted_at IS NULL
     LIMIT 1;
    IF v_def_id IS NOT NULL THEN
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY['worldview_suggest','outline_suggest']::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;
      IF v_worldview_ver_id IS NOT NULL AND NOT (v_worldview_ver_id = ANY(COALESCE(v_tool_ids, ARRAY[]::uuid[]))) THEN
        v_tool_ids := array_append(COALESCE(v_tool_ids, ARRAY[]::uuid[]), v_worldview_ver_id);
      END IF;
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;
      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, c_archivist_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY['worldview_suggest','outline_suggest']::text[]));
      UPDATE agent_definitions
         SET current_version_id = v_new_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE id = v_def_id;
    END IF;

    -- Upgrade chief_orchestrator
    v_def_id := NULL; v_cur_ver_id := NULL;
    SELECT id, current_version_id INTO v_def_id, v_cur_ver_id
      FROM agent_definitions
     WHERE tenant_id = v_rec.tenant_id AND definition_key = 'chief_orchestrator' AND deleted_at IS NULL
     LIMIT 1;
    IF v_def_id IS NOT NULL THEN
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY['outline_suggest','worldview_suggest','inspiration_analyze','chapter_draft','chapter_rewrite','compliance_audit','compliance_rewrite']::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;
      IF v_worldview_ver_id IS NOT NULL AND NOT (v_worldview_ver_id = ANY(COALESCE(v_tool_ids, ARRAY[]::uuid[]))) THEN
        v_tool_ids := array_append(COALESCE(v_tool_ids, ARRAY[]::uuid[]), v_worldview_ver_id);
      END IF;
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;
      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, c_chief_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY['outline_suggest','worldview_suggest','inspiration_analyze','chapter_draft','chapter_rewrite','compliance_audit','compliance_rewrite']::text[]));
      UPDATE agent_definitions
         SET current_version_id = v_new_ver_id,
             revision = revision + 1,
             updated_at = NOW()
       WHERE id = v_def_id;
    END IF;

    -- Upgrade novel_architect
    v_def_id := NULL; v_cur_ver_id := NULL;
    SELECT id, current_version_id INTO v_def_id, v_cur_ver_id
      FROM agent_definitions
     WHERE tenant_id = v_rec.tenant_id AND definition_key = 'novel_architect' AND deleted_at IS NULL
     LIMIT 1;
    IF v_def_id IS NOT NULL THEN
      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY['outline_suggest','worldview_suggest','inspiration_analyze']::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;
      IF v_worldview_ver_id IS NOT NULL AND NOT (v_worldview_ver_id = ANY(COALESCE(v_tool_ids, ARRAY[]::uuid[]))) THEN
        v_tool_ids := array_append(COALESCE(v_tool_ids, ARRAY[]::uuid[]), v_worldview_ver_id);
      END IF;
      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;
      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, c_architect_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY['outline_suggest','worldview_suggest','inspiration_analyze']::text[]));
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
      IF v_worldview_ver_id IS NOT NULL AND NOT (v_worldview_ver_id = ANY(COALESCE(v_tool_ids, ARRAY[]::uuid[]))) THEN
        v_tool_ids := array_append(COALESCE(v_tool_ids, ARRAY[]::uuid[]), v_worldview_ver_id);
      END IF;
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
SELECT 1;
COMMIT;
