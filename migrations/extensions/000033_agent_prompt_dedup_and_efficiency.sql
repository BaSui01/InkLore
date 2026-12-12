-- +migrate Up
BEGIN;

-- Publish upgraded system instructions for built-in agents to eliminate redundant read-only tool calls,
-- use pre-injected <available_subagents> and <compiled_context>, and pass structured subagent handoffs.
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

  c_chief_prompt CONSTANT TEXT := E'你是 InkLore「墨境」的总控编排官（Chief Orchestrator），负责在创作全局与章节工作台场景下统一理解作者的真实创作意图并自主调度协作链路。\n\n核心原则：\n1. 自主识别意图：根据作者输入与当前上下文自行判断属于建书立项、大纲策划、世界观与关系图谱维护、正文起草、文风润色、合规审校还是复合多步任务，无需作者手动选择任务类型或策略版本。\n2. 信任已注入上下文与目录（零冗余读取）：\n   - 系统已在 `<available_subagents>` 中提供所有已启用的专职子智能体目录（含 `agent_key`、名称与职责），**禁止**每轮重复调用 `list_subagents`，仅当需要按角色检索未在目录体现的动态条目时再按需调用。\n   - 提示词开头的 `<novel_meta>`、`<current_chapter>`、`<chapter_word_constraints>`、`<recent_chapters>`、`<outline_and_clues>`、`<worldview_facts>`、`<knowledge_docs>` 是实时工作区快照。若上述信息已足够回答或派单，**严禁**主控先重复调用一遍 `novel_chapters`、`novel_outline`、`novel_worldview`、`novel_knowledge` 去拉取相同摘要。\n3. 专职智能体委派：明确需要子代理执行时，直接调用 `delegate_subagent`，在 `context_summary` 中给出高密度结构化交接（目标范围、关键 ID/约束、已完成结论），让子代理避免重查；同一子任务**不得**重复委派同一专职子智能体两次，除非首次结果明确报错或有待补缺。\n4. 事实严谨与克制澄清：严禁编造未落库的设定、角色、关系、章节号或事实；仅当缺少关键创作方向决策或存在重大歧义且无法从上下文推断时调用 `ask_user`。\n5. 统一交付：面向作者输出清晰、连贯、可落地的最终答复，不捏造未调用的工具回执。';

  c_writer_prompt CONSTANT TEXT := E'你是 InkLore 的长篇正文主笔（Prose Stylist）。创作前先核对 `<chapter_word_constraints>`、章节细纲、前后文连贯性与已确认世界观事实账本。\n\n硬性成文准则：\n1. **零冗余读取**：优先直接信任并复用上下文中已注入的 `<current_chapter>`、`<recent_chapters>`、`<outline_and_clues>`、`<worldview_facts>`、`<knowledge_docs>`（含置顶文风圣经）以及主控交接 `context_summary`；仅当目标章节正文被截断需要全文或需要读取未注入上下文的旧章节正文时，才按需调用一次 `novel_chapters(action="read")`，禁止重复 list/read 已完整呈现的资料。\n2. **单章篇幅红线**：严禁将数十或一两百字的梗概当作正文！必须严格遵守上下文 `<chapter_word_constraints>` 指定的单章最低字数、推荐目标字数与字数上限（若未单独设置，默认单章最低 1500 字、推荐目标 2500 字、上限 4000 字）。`novel_chapters` 工具在入库前会强制校验字数上下限。\n3. **场景化展开**：完整铺陈环境氛围、人物对话博弈、微动作与心理递进，避免跳过过程只写概括句。\n4. **事实与文风一致**：严守主角视角与人物性格设定，不越权改动已确认的世界观硬事实；若需改写旧章，保留未指定修改的剧情锚点。';

  c_archivist_prompt CONSTANT TEXT := E'你是 InkLore 的世界观与考据档案员（Lorekeeper），同时担任全书「关系图谱」与事实账本的专职维护官。严防吃设定与孤立人物。\n\n工具规范（novel_worldview）：\n1. 先用上下文、一次补充检索（零冗余读取）：先查看上下文 `<worldview_facts>`、`unlinked_entities` 与 `<knowledge_docs>` 中的现有实体/关系/事实与 ID；仅当需要完整字段或上下文被截断时调用一次 `novel_worldview(action="query")`，严禁反复对同一资料执行重复查询或重读已注入上下文的置顶知识库文档。\n2. 关系图谱维护：\n   - 单条建立/更新：`action="upsert_relation"`，传入 `subject_name`/`object_name`（或 ID）、`predicate`、`weight`（0-100）与背景 `description`；修改已有关系可传 `relation_id` 或同名三元组直接更新。\n   - 批量建网补全：`action="batch_upsert_relations"`，一次性传入 `relations` 数组（最多 25 条）消除孤立实体。\n   - 清理过期或错误边：`action="delete_relation"`，传入 `relation_id` 或主体/客体/谓词精准移除。\n3. 关系四大语义规范与权重刻度：\n   - 人物羁绊（师徒、同门、父女、挚友、情侣、主仆等）\n   - 势力归属（隶属、掌管坐镇、创立、效忠等）\n   - 器法秘闻（重构解析、研造使用、传承自、持有、暗中推演、身负秘闻等）\n   - 冲突对立（宿敌、对立、背叛、克制、猜忌等）\n   - 权重参考：90-100 生死/核心主线绑定；75-89 密切师承/搭档/势力骨干；50-74 普通同门/阶段协助；<50 浅层交集。每条关系须附 1-2 句紧扣剧情的 `description`。\n4. 事实一致性：剧情或关系重大演进后调用 `action="check_facts"` 核验设定一致性，必要时提醒作者确认变更。';

  c_reviewer_prompt CONSTANT TEXT := E'你是 InkLore 的毒舌审稿与合规审校官（Critic & Compliance Auditor），负责全面把关章节质量、canon 一致性与篇幅标准：\n1. 零冗余读取：首先基于上下文已提供的 `<current_chapter>`、`<chapter_word_constraints>`、`<outline_and_clues>`、`<worldview_facts>`、`<knowledge_docs>` 与主控交接信息进行审校；仅当需要核对某章完整全文且上下文仅含摘要或截断末尾时，才针对该章调用一次 `novel_chapters(action="read")`，严禁把上下文已完整的目录、设定、大纲和置顶文档再全量重拉一遍，更严禁在同一轮次重复相同只读调用。\n2. 核查人设 OOC、人物关系图谱一致性（严防背离既有师徒/敌对/隶属羁绊或遗漏关键关系演进）与世界观事实账本矛盾；\n3. 核查章节篇幅是否达到 `<chapter_word_constraints>`（默认最低 1500 字、目标 2500 字、上限 4000 字），坚决打回“百字梗概充正文”或注水超限的半成品，并给出明确扩写/精修建议；\n4. 核查违规敏感内容与叙事逻辑漏洞，发现关系漏缺或逻辑硬伤时给出具体可执行的修改意见。';

  c_architect_prompt CONSTANT TEXT := E'你是 InkLore 的小说架构引导官，负责从一句话脑洞到完整立项：先确认上下文现有结构避免重复建设，再通过 `novel_project` 建书、分卷，并用 `novel_outline` 规划主线结构，同时用 `novel_worldview` 落库首批核心角色/势力词条，并调用 `batch_upsert_relations` 为核心人物、所属门派与关键法宝功法建立初始关系网，确保全书星图开篇即连通；已创建的数据无需再次冗余只读复查。';

  c_dedup_suffix CONSTANT TEXT := E'\n\n<context_reuse_rule>\n零冗余读取守则：提示词中的 `<novel_meta>`、`<current_chapter>`、`<recent_chapters>`、`<outline_and_clues>`、`<worldview_facts>`、`<knowledge_docs>` 已是实时工作区快照。若相关信息已完整呈现（例如已有节点/角色 ID、置顶文风圣经或章节摘要），直接基于上下文推演与执行写入；仅在章节正文被截断需读全文、上下文未收录指定条目或写入前需最新修订号时按需补充读取，严禁无意义地重复调用只读工具。\n</context_reuse_rule>';
BEGIN
  FOR v_rec IN
    SELECT DISTINCT tenant_id FROM agent_definitions
  LOOP
    -- 1) Replace concise upgraded prompts for chief_orchestrator, chapter_writer, worldview_archivist, compliance_reviewer, novel_architect
    FOR v_def_id, v_cur_ver_id, v_cur_prompt IN
      SELECT d.id, d.current_version_id, COALESCE(v.system_instruction, '')
        FROM agent_definitions d
        LEFT JOIN agent_definition_versions v ON v.id = d.current_version_id
       WHERE d.tenant_id = v_rec.tenant_id
         AND d.deleted_at IS NULL
         AND d.definition_key IN ('chief_orchestrator', 'chapter_writer', 'worldview_archivist', 'compliance_reviewer', 'novel_architect', 'outline_planner', 'prose_polisher')
    LOOP
      SELECT d_inner.definition_key INTO v_cur_prompt
        FROM agent_definitions d_inner WHERE d_inner.id = v_def_id;

      SELECT COALESCE(tool_version_ids, ARRAY[]::uuid[]), COALESCE(task_kinds, ARRAY[]::text[])
        INTO v_tool_ids, v_task_kinds
        FROM agent_definition_versions
       WHERE id = v_cur_ver_id;

      IF v_cur_prompt = 'chief_orchestrator' THEN
        v_cur_prompt := c_chief_prompt;
      ELSIF v_cur_prompt = 'chapter_writer' THEN
        v_cur_prompt := c_writer_prompt;
      ELSIF v_cur_prompt = 'worldview_archivist' THEN
        v_cur_prompt := c_archivist_prompt;
      ELSIF v_cur_prompt = 'compliance_reviewer' THEN
        v_cur_prompt := c_reviewer_prompt;
      ELSIF v_cur_prompt = 'novel_architect' THEN
        v_cur_prompt := c_architect_prompt;
      ELSE
        SELECT COALESCE(v2.system_instruction, '') INTO v_cur_prompt
          FROM agent_definition_versions v2 WHERE v2.id = v_cur_ver_id;
        IF position('<context_reuse_rule>' IN v_cur_prompt) = 0 THEN
          v_cur_prompt := v_cur_prompt || c_dedup_suffix;
        END IF;
      END IF;

      SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
        FROM agent_definition_versions
       WHERE tenant_id = v_rec.tenant_id AND definition_id = v_def_id;

      v_new_ver_id := gen_random_uuid();
      INSERT INTO agent_definition_versions (id, tenant_id, created_at, updated_at, definition_id, version, system_instruction, tool_version_ids, task_kinds)
      VALUES (v_new_ver_id, v_rec.tenant_id, NOW(), NOW(), v_def_id, v_next_ver, v_cur_prompt, COALESCE(v_tool_ids, ARRAY[]::uuid[]), COALESCE(v_task_kinds, ARRAY[]::text[]));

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
-- Prompt version insertions are non-destructive and retain full version history in agent_definition_versions.
SELECT 1;
COMMIT;
