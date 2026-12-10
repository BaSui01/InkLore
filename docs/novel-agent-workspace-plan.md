# InkLore 全自动 Agent 小说创作架构与前后端 UI/UX 详细设计方案

> **状态**：待评审实施（Plan）  
> **适用范围**：Go 后端（`content` / `outline` / `worldview` / `agent` / `llm` / `platform`）、Creator Studio（创作者端）、Admin Console（管理端）  
> **约束遵循**：严格遵守 [AGENTS.md](../AGENTS.md) 模块化单体边界、[DESIGN.md](../DESIGN.md) 墨境视觉规范及零新增第三方前端特效库原则。

---

## 一、背景与架构设计目标

当前系统已经具备章节不可变版本链（`content_chapter_versions`）、CAS 乐观锁、大纲节点/节拍/场景/伏笔（`outline_*`）、人物/关系图/不可变事实账本（`worldview_*`）、图片安全存储（`platform/files`，支持 `purpose="llm_image"`）、文生图与决策/向量/精排网关（`llm.GatewayService.GenerateImage` / `Decide` / `Embeddings` / `Rerank`）以及 Agent 工具分级与审批暂停恢复机制（`agent_runs`）。

要实现**“创作者对话提出灵感 → Agent 自动立项建书 → 生封面/建人物关系/搭大纲/沉淀知识库 → 全自动起草与润色”**的端到端生产级闭环，还需系统性解决以下 4 个核心问题：

1. **写入闭环与动态建书能力缺失**：此前内置工具仅覆盖只读检索，且创建 Run 时未绑定 `novel_id` 就无法在同一次会话内连续建书、画封面、建卷、写第一章。
2. **工具碎片化导致上下文膨胀**：若为增删改查拆出 15+ 个独立工具，每轮对话都会消耗 4,500+ Token 的 Schema 上下文，还容易让模型误选工具。需按业务域**高内聚合并为 9 个工具**，将单智能体工具上下文开销降低 65% 以上。
3. **长篇记忆、立体角色卡与视觉/知识资产缺位**：
   - `content_novels` 缺少核心卖点（`logline`）、题材标签、叙事视角、基调与封面绑定；
   - `content_chapters` 缺少章纲、写后滚动摘要与故事内时间锚点（防百万字失忆与时间线穿帮）；
   - `worldview_entities`（角色卡）缺少口癖、动机、秘密、外貌与立绘绑定；
   - 缺少服务于 Agent 创作的**单书专属 + 跨书全局知识库**及**统一视觉素材库**。
4. **工具审批治理不够灵活**：已有 `DecisionGateway`（判别式决策模型）和 `tool_approval_required` 状态机未打通「YOLO 全自动 / AI 决策模型代审 / 仅高危审批 / 全人工审核」四档切换。

### 系统全景架构图

```mermaid
flowchart TD
    Author["作者 (Creator Studio)"] --> Mode{"Run 审批模式 (approval_mode)"}
    Mode -->|yolo| Exec["直接放行执行 (版本链 + 软删除兜底)"]
    Mode -->|decision_auto| Dec["决策模型 GatewayService.Decide\n(approve / require_human / reject)"]
    Mode -->|high_risk_only| Risk["低危放行 / 删章等高危弹窗审批"]
    Mode -->|review_all| Human["所有写入工具逐条弹窗审批"]

    Dec -->|approve 且高置信| Exec
    Dec -->|require_human 或低置信| Human
    Dec -->|reject| Reject["拦截并回传原因给 Agent 修正"]
    Human -->|批准| Exec

    Exec --> Tools

    subgraph Tools["9 个高内聚内置工具 (省 65%+ 上下文)"]
        T1["ask_user (向作者澄清)"]
        T2["web_research (多引擎搜索 + 网页抽取)"]
        T3["novel_project (建书绑 Run / 改元信息 / 分卷)"]
        T4["novel_chapters (目录摘要 / 检索 / 读 / 建 / 写草稿)"]
        T5["novel_chapter_delete (高危软删章)"]
        T6["novel_outline (大纲树 / 节拍 / 场景 / 伏笔)"]
        T7["novel_worldview (立体角色卡 / 词条 / 关系图 / 事实校验)"]
        T8["novel_knowledge (知识库混合检索 / 沉淀资料)"]
        T9["novel_generate_image (封面 / 插画 / 角色立绘)"]
    end

    subgraph Data["六维小说数据底座 (PostgreSQL + pgvector + pg_trgm + Files)"]
        D1["1. 小说与视觉资产\ncontent_novels + novel_media_assets"]
        D2["2. 卷章正文与双层记忆\ncontent_volumes + content_chapters + versions"]
        D3["3. 立体角色卡与关系图谱\nworldview_entities + relations + fact_heads"]
        D4["4. 剧情结构与伏笔状态机\noutline_nodes + beats + scenes + clues"]
        D5["5. 双作用域混合检索知识库\nnovel_knowledge_docs + chunks"]
    end

    T3 --> D1
    T9 --> D1
    T4 --> D2
    T5 --> D2
    T6 --> D4
    T7 --> D3
    T8 --> D5
```

---

## 二、六维小说数据结构与数据库迁移设计

所有结构变更以追加扩展迁移 `migrations/extensions/000022_novel_workspace_media_knowledge.sql` 落地，绝不修改任何已应用的历史迁移文件。

### 实体关系图

```mermaid
erDiagram
    content_novels ||--o{ content_volumes : "contains"
    content_novels ||--o{ content_chapters : "contains"
    content_novels ||--o{ novel_media_assets : "owns_media"
    content_novels ||--o{ novel_knowledge_docs : "scopes_knowledge"
    content_volumes ||--o{ content_chapters : "groups"
    content_chapters ||--o{ content_chapter_versions : "version_history"
    content_chapters ||--o{ novel_media_assets : "illustrations"
    worldview_entities ||--o{ worldview_relations : "subject_or_object"
    worldview_entities ||--o{ novel_media_assets : "portraits"
    outline_nodes ||--o{ outline_beats : "has_beats"
    outline_nodes ||--o{ outline_scenes : "has_scenes"
    novel_knowledge_docs ||--o{ novel_knowledge_chunks : "splits_into"
```

### 1. 小说主表扩展（`content_novels`）

在保留 `id`、`tenant_id`、`owner_id`、`revision`、`title`、`summary`、`category`、`status`、`target_words`、`target_completion_date`、`word_count`、`deleted_at` 的基础上新增：

| 字段名 | 类型与约束 | 业务职责 |
| :--- | :--- | :--- |
| `logline` | `TEXT NOT NULL DEFAULT '' CHECK (char_length(logline) <= 300)` | 一句话核心卖点 / 高概念锚点，展示于书架与 Agent 首轮提示上下文 |
| `tags` | `TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20)` | 细分题材标签（如 `["架空历史","权谋","群像"]`） |
| `tone` | `TEXT NOT NULL DEFAULT '' CHECK (char_length(tone) <= 80)` | 文风基调（如 `"冷峻写实"` / `"轻快爽文"` / `"古典志怪"`） |
| `narrative_pov` | `TEXT NOT NULL DEFAULT '' CHECK (char_length(narrative_pov) <= 60)` | 默认叙事视角（如 `"第三人称限知"` / `"第一人称"` / `"多线POV"`） |
| `target_audience` | `TEXT NOT NULL DEFAULT '' CHECK (char_length(target_audience) <= 80)` | 受众定位（如 `"男频历史脑洞"` / `"女频古言权谋"` / `"通用严肃文学"`） |
| `cover_file_id` | `UUID REFERENCES platform_files(id)`（按平台存储约定或逻辑外键） | 当前小说封面图文件 ID，直接通过统一文件预览地址渲染 |
| `cover_prompt` | `TEXT NOT NULL DEFAULT '' CHECK (char_length(cover_prompt) <= 2000)` | 封面生成提示词，方便基于现有提示词微调重画 |

### 2. 章节双层记忆与 Agent 版本溯源（`content_chapters` & `content_chapter_versions`）

- **`content_chapters` 新增字段**：
  - `outline_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(outline_summary) <= 2000)`：写前章纲与核心冲突目标；
  - `chapter_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(chapter_summary) <= 2000)`：写后 200 字滚动剧情摘要（记录出场角色、伤势物品变化、关键信息揭晓）；
  - `story_time TEXT NOT NULL DEFAULT '' CHECK (char_length(story_time) <= 120)`：故事内时间锚点（如 `"贞观三年·九月初三·子夜"`），配合审校官防时间线穿帮。
- **`content_chapter_versions.source` 放宽约束**：
  - 允许 `'agent'`（原约束为 `'create','save','rollback','import','copy'`），清晰标记 AI 写入的草稿版本；
  - **版本链安全铁律**：Agent 写章永远只更新 `current_version_id` 并追加版本记录，**绝不触碰 `confirmed_version_id` 与章节 `confirmed` 终态**，作者随时可查看版本 Diff 或回滚。

### 3. 立体角色卡与人物关系图（`worldview_entities` + `worldview_relations`）

在完全保留 `000004_worldview.sql` 既有字段（`kind IN ('character','lore')`、`name`、`aliases`、`role_type`、`life_status`、`realm_rank`、`category`）与 `CHECK` 约束的前提下：

- **`worldview_entities` 新增字段**：
  - `portrait_file_id UUID`：角色立绘 / 词条配图文件 ID；
  - `profile JSONB NOT NULL DEFAULT '{}'::jsonb`：结构化立体档案（仅后端应用层做契约校验，向后 100% 兼容旧记录）。
- **角色卡（`kind = 'character'`）推荐 `profile` 结构规范**：

| Key | 含义 | 对 Agent 创作的作用 |
| :--- | :--- | :--- |
| `gender` | 性别 | 防止代词错乱 |
| `age` | 年龄 / 外表年龄 | 保持言行成熟度与跨年时间线同步 |
| `faction` | 所属势力 / 官职 / 身份 | 明确立场与权限边界 |
| `appearance` | 外貌、气质与标志性服饰/器物 | ① 正文描写不走样；② `novel_generate_image` 画立绘/插画保持外观一致 |
| `personality` | 核心性格与反差面 | 防止人物扁平化 |
| `speech_style` | **说话口癖、习惯用词、对话示例** | **防千人一面与 OOC（Out Of Character）核心依据** |
| `motivation` | 核心渴望、底层恐惧、内在缺陷 | 驱动角色在关键节点做符合性格的抉择 |
| `arc` | 成长弧光（起 → 转 → 落） | 保持长线人物演变连贯 |
| `abilities` | 核心能力、功法/技能及代价限制 | 杜绝无上限机械降神与战力崩坏 |
| `secrets` | 角色掌握或隐藏的秘密 | 呼应大纲 `outline_clues` 伏笔线 |
| `current_location` | 当前所在地点与状态 | 防止瞬移穿帮 |

- **人物关系图（`worldview_relations`）**：沿用既有 `subject_id → predicate → object_id` + `description` + `weight (0~100)`，但在 Agent 工具层增加**按人名/别名自动解析 UUID** 的适配能力，彻底解决 LLM 手写 UUID 幻觉。

### 4. 统一视觉素材库（`novel_media_assets`）

```sql
CREATE TABLE novel_media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  novel_id UUID NOT NULL,
  chapter_id UUID,
  entity_id UUID,
  kind TEXT NOT NULL CHECK (kind IN ('cover','illustration','character_portrait','scene_art')),
  file_id UUID NOT NULL,
  prompt TEXT NOT NULL DEFAULT '' CHECK (char_length(prompt) <= 4000),
  caption TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 500),
  model_used TEXT NOT NULL DEFAULT '' CHECK (char_length(model_used) <= 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
```

- 统一走管理端可配置的 `model_type = 'image'` 模型生成并写入 `platform_files`（`purpose = 'llm_image'`）；
- 当 `kind = 'cover'` 时自动同步更新 `content_novels.cover_file_id` 与 `cover_prompt`；
- 当 `kind = 'character_portrait'` 且传入 `entity_id` 时自动同步更新 `worldview_entities.portrait_file_id`。

### 5. 双作用域小说知识库（`novel_knowledge_docs` + `novel_knowledge_chunks`）

- **`novel_knowledge_docs`**：
  - `id`, `tenant_id`, `owner_user_id`, `novel_id UUID`（**`NULL` 表示作者跨书全局资料库，非空表示本书专属知识库**）；
  - `category TEXT NOT NULL CHECK (category IN ('style_bible','research','world_doc','glossary','web_note'))`：
    - `style_bible`：文风圣经 / 叙事禁忌 / 禁用套话表（支持设 `pinned = true` 必读）
    - `research`：历史考据 / 制度地理 / 专业行业资料
    - `world_doc`：超长篇世界观设定文档
    - `glossary`：专有名词、官职、地名与翻译规范表
    - `web_note`：Agent 联网考据后一键沉淀的资料笔记
  - `title`, `content`（上限 200,000 字符）, `source_url`, `file_id`, `tags TEXT[]`, `pinned BOOLEAN NOT NULL DEFAULT false`, `revision BIGINT`, `deleted_at TIMESTAMPTZ`。
- **`novel_knowledge_chunks`**：
  - `id`, `tenant_id`, `doc_id`, `novel_id`, `chunk_index`, `content`（~700 字符/片，100 字符滑动重叠）；
  - `embedding vector`（可空，不写死维度，兼容管理端任意启用维度）；
  - 建 `pg_trgm` GIN 索引 `USING gin (content gin_trgm_ops)`。
- **自适应混合检索策略（零配置开箱可用，配了模型自动升级）**：
  1. 若管理端**未配置 `embedding` 模型**：自动使用 `pinned` 置顶优先 + `pg_trgm` 相似度 + 标题/标签匹配 + 关键词打分，零外部依赖立即可用；
  2. 若管理端**已启用 `embedding` 模型**：入库/更新切片异步或同步生成向量写入 `embedding`，检索执行 **RRF（向量余弦 + `pg_trgm` 关键词倒排融合）**；
  3. 若管理端**已启用 `rerank` 模型**：在召回 Top 20 切片后再调用 `GatewayService.Rerank` 精排截取 Top 3~6 段返回 Agent。

### 6. Run 审批模式与动态建书绑定（`agent_runs`）

- 新增列 `approval_mode TEXT NOT NULL DEFAULT 'decision_auto' CHECK (approval_mode IN ('yolo','decision_auto','high_risk_only','review_all'))`；
- 放宽/适配无 `novel_id` 的全局对话立项流程：允许无 `novel_id` 启动立项 Run，当 `novel_project(action="create")` 成功创建小说后，调度器自动把新生成的 `novel_id` 持久化绑定到当前 `agent_runs` 记录上，后续步骤无需重复传递即可操作同一本书。

---

## 三、工具职能合并方案（9 个高内聚工具 + 4 档审批治理）

### 1. 9 工具聚合矩阵（单 Agent 平均仅挂载 4~6 个工具）

| # | 工具标识 | 界面中文名称 | `action` / `kind` 路由 | 副作用 / 默认风控 | 核心职能 |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | `ask_user` | 向作者澄清 | — | 只读免审 | 多轮聚焦问答与 2~5 个具体选项拍板 |
| 2 | `web_research` | 全网考据与抓取 | `search` \| `fetch` | 只读免审 | 合并多引擎搜索（6 引擎多 Key + 百科兜底）与 SSRF 防护网页正文抽取 |
| 3 | `novel_project` | 小说与分卷管理 | `get` \| `create` \| `update_meta` \| `upsert_volume` | 受 `approval_mode` 治理 | 建书自动绑 Run、更新书名/卖点/简介/标签/视角/基调/封面、建改分卷 |
| 4 | `novel_chapters` | 章节读写与草稿 | `list` \| `search` \| `read` \| `create` \| `write_draft` | 受 `approval_mode` 治理 | 列目录（带章纲/滚动摘要/时间锚点）、搜前文、读正文、建章、写新草稿版 |
| 5 | `novel_chapter_delete` | 删除章节 | 极简 2 参数（`chapter_id`, `reason`） | **高危独立工具** | 软删除章节（`high_risk_only` / `review_all` 强制弹窗，`decision_auto` 严审，`yolo` 放行且可恢复） |
| 6 | `novel_outline` | 大纲与伏笔管理 | `read` \| `upsert_node` \| `upsert_beat` \| `upsert_scene` \| `upsert_clue` | 受 `approval_mode` 治理 | 读取及写入大纲树、叙事节拍与张力值、场景与 POV、伏笔埋设/推进/回收 |
| 7 | `novel_worldview` | 角色卡、设定与关系图 | `query` \| `upsert_character` \| `upsert_lore` \| `upsert_relation` \| `check_facts` | 受 `approval_mode` 治理 | 查询设定、写入立体角色卡、写入设定词条、**人名自动解析 UUID 建关系边**、事实冲突检测 |
| 8 | `novel_knowledge` | 小说知识库与资料 | `search` \| `list` \| `read` \| `save_note` | 受 `approval_mode` 治理 | 混合检索本书与全局知识库、阅读全文、将联网考据与设定一键沉淀为笔记 |
| 9 | `novel_generate_image` | AI 封面与插画 | `cover` \| `illustration` \| `character_portrait` \| `scene_art` | 受 `approval_mode` 治理 | 调用管理端可配置 `image` 模型生成图片、落盘对象存储并自动关联封面或角色立绘 |

### 2. 6 个现网智能体精准挂载矩阵

| 智能体 | 挂载工具清单（仅 4~6 个，极低上下文占用） |
| :--- | :--- |
| **小说架构引导官** | `ask_user`、`web_research`、`novel_project`、`novel_generate_image`、`novel_outline`、`novel_knowledge` |
| **大纲与结构策划** | `ask_user`、`web_research`、`novel_outline`、`novel_chapters`、`novel_worldview`、`novel_knowledge` |
| **世界观与考据档案员** | `ask_user`、`web_research`、`novel_worldview`、`novel_knowledge`、`novel_generate_image` |
| **长篇正文主笔** | `ask_user`、`web_research`、`novel_chapters`、`novel_outline`、`novel_worldview`、`novel_knowledge` |
| **文风润色师** | `ask_user`、`novel_chapters`、`novel_worldview`、`novel_knowledge` |
| **质检与合规审校官** | `ask_user`、`web_research`、`novel_chapters`、`novel_outline`、`novel_worldview`、`novel_knowledge` |

### 3. 「从零对话建书 → 封面 → 角色/关系/大纲 → 首章草稿」时序

```mermaid
sequenceDiagram
    actor Author as 作者
    participant UI as 创作者工作台
    participant Sch as Agent Scheduler
    participant Dec as 决策模型 GatewayService.Decide
    participant Tools as 9 合 1 内置工具

    Author->>UI: 输入灵感（例如：写一部唐朝市井奇案长篇，审批模式=decision_auto）
    UI->>Sch: POST /v1/agents/runs (novel_id=null, approval_mode=decision_auto)
    Sch->>Tools: ask_user(1~2 轮聚焦澄清书名、标签、基调、封面意向)
    Author-->>Sch: 回答并确认方向
    Sch->>Dec: 评估 novel_project(action="create")
    Dec-->>Sch: approve (置信度 0.96)
    Sch->>Tools: novel_project(action="create") -> 建书并绑定 run.novel_id
    Sch->>Tools: novel_generate_image(kind="cover") -> 存图并设为本书封面
    Sch->>Tools: novel_worldview(upsert_character & upsert_relation) -> 建核心角色卡与人名关系边
    Sch->>Tools: novel_outline(upsert_node & upsert_clue) -> 落首卷卷纲、前三章章纲与伏笔
    Sch->>Tools: novel_chapters(action="create") -> 写第 1 章草稿 v1
    Sch-->>UI: SSE 推送工具产物芯片（书卡/封面/角色/大纲/第1章）
    UI-->>Author: 实时展示并一键跳转对应视图或 Diff 审阅
```

### 4. 四档审批治理规则详解

| `approval_mode` | 只读工具 | 写入工具（非删章） | 高危工具（`novel_chapter_delete` / 外部 MCP） |
| :--- | :---: | :---: | :---: |
| **`yolo`**（全自动放行） | 自动放行 | 自动放行（靠版本链/软删除兜底） | 自动放行（软删除可恢复） |
| **`decision_auto`**（AI 决策代审，推荐默认） | 自动放行 | 调 `GatewayService.Decide` 判定：<br>• `approve`（置信度 >= 0.75）→ 自动放行<br>• `require_human` 或低置信度 → 转人工弹窗<br>• `reject` → 拦截并反馈给 Agent 修正 | 调 `GatewayService.Decide` 严格把关，倾向转人工确认；若未配置 `decision` 模型，自动降级为 `high_risk_only` |
| **`high_risk_only`**（仅高危人工审） | 自动放行 | 自动放行（工具本身未勾选强制审批时） | 暂停 Run 弹窗等待作者批准 |
| **`review_all`**（全人工逐条审） | 自动放行 | **每次写入调用前全部暂停弹窗审批** | 每次调用前暂停弹窗审批 |

> 所有由决策模型自动放行/拦截的结果，都会随工具执行记录持久化并经 SSE 推送给前端展示判定原因与置信度。

---

## 四、后端 REST API 与跨领域装配设计

### 1. 新增与扩展 REST API 清单

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **Content** | `GET /v1/content/novels`、`POST /v1/content/novels`、`PUT /v1/content/novels/:novel_id` | 响应与入参扩展 `logline`、`tags`、`tone`、`narrative_pov`、`target_audience`、`cover_file_id`、`cover_prompt` |
| **Content** | `GET/PUT /v1/content/novels/:novel_id/chapters` | 列表与详情扩展 `outline_summary`、`chapter_summary`、`story_time` |
| **Media** | `GET /v1/content/novels/:novel_id/media`、`DELETE /v1/content/novels/:novel_id/media/:asset_id` | 查询本书封面/插画/立绘历史素材，支持一键切换历史封面或软删除 |
| **Worldview** | `POST/PUT /v1/worldview/novels/:novel_id/characters`、`PUT /v1/worldview/characters/:id` | 扩展 `portrait_file_id` 与结构化 `profile` JSONB |
| **Knowledge** | `GET/POST /v1/content/novels/:novel_id/knowledge`、`GET/POST /v1/content/knowledge` | 管理本书专属 / 作者跨书全局知识库文档，支持 TXT/Markdown 导入 |
| **Knowledge** | `PUT/DELETE /v1/content/knowledge/:doc_id`、`POST /v1/content/knowledge/search` | 文档更新（CAS 修订号）与增量重切片、混合检索测试与命中高亮 |
| **Agent** | `POST /v1/agents/runs` | 扩展可选 `approval_mode` 字段（默认 `decision_auto`），支持 `novel_id` 为空启动立项 Run |

### 2. 边界与装配规范

- **领域无环装配**：`novel_project`、`novel_chapters`、`novel_outline`、`novel_worldview`、`novel_knowledge`、`novel_generate_image` 的真实实现全部放在 `internal/app/adapters` 中（`AgentNovelWorkspace` + `AgentMediaImageGenerator`），分别调用 `content`、`outline`、`worldview`、`llm`、`platform/files` 的 Application Service，不跨越域边界导入私有表或 `infrastructure`。
- **可配置模型路由（零硬编码）**：
  - 生图工具（`novel_generate_image`）：按 `task_key = "novel_image"` 任务策略 → 租户内首个已启用 `model_type = "image"` 模型顺序解析；
  - 决策代审（`decision_auto`）：按 `task_key = "agent_tool_guard"` 任务策略 → 租户内首个已启用 `model_type = "decision"` 模型顺序解析；
  - 知识库向量与精排：按 `task_key = "knowledge_embedding"` / `"knowledge_rerank"` → 租户内首个已启用 `embedding` / `rerank` 模型解析；
  - **全部零环境变量回退**，统一在管理端数据库维护。

---

## 五、前后端 UI/UX 详细设计方案

视觉与交互遵循 [DESIGN.md](../DESIGN.md)（宣纸底色 `#FAF9F6` / 墨绿主色 `#2F5748` / 烫金 `#EFCE8F` / 深色夜读玻璃容器 `backdrop-blur-xl`），**零新增第三方 UI/动画依赖**。

### 1. 创作者端（Creator Studio）5 大页面设计

#### 页面 A：首页书架与 AI 对话起书（`HomeWorkspaceHub.tsx` + `BookCard.tsx` + `CreateNovelDialog.tsx`）

```text
+-------------------------------------------------------------------------+
| [首页 AI 创作发起区]  "输入灵感，例如：写一部盛唐奇案群像长篇..."           |
|  智能体: [小说架构引导官 ▼]  审批: [AI 决策代审 ▼]   [开始构思并建书 →]     |
+-------------------------------------------------------------------------+
| 我的书架  [网格 / 列表]                                  [+ 新建空白小说] |
| +-----------------------------+  +-----------------------------+        |
| | [真实AI封面图 / 烫金书脊兜底] |  | [真实AI封面图 / 烫金书脊兜底] |        |
| | 《长安十二夜》      [连载中] |  | 《深海回响》        [连载中] |        |
| | 一句话卖点：大唐不良人追查... |  | 一句话卖点：深渊科考船异变...|        |
| | [架空历史] [悬疑] [+2]       |  | [硬科幻] [克苏鲁]            |        |
| | 进度条 ████░░ 12.4万 / 50万  |  | 进度条 ██░░░░ 3.2万 / 30万   |        |
| | [继续写作 →] [大纲][设定][资料]|  | [继续写作 →] [大纲][设定][资料]|        |
| +-----------------------------+  +-----------------------------+        |
+-------------------------------------------------------------------------+
```

- **封面展示与重画**：`BookCard` 若存在 `cover_file_id` 则渲染全幅封面图与右下角渐变标题压字；无封面时保留精致烫金书脊兜底。小说设置弹窗内增加「卖点 / 标签 / 基调 / 视角」表单及「AI 一键生成/更换封面」按钮。
- **底部快捷入口**：书卡工具栏增加**「资料（知识库）」**快捷跳转图标。
- **无 `novel_id` 直接起书**：首页输入框选择 `小说架构引导官` 后点击发起，直接进入右侧展开的 AI 工作台对话，在完成建书后自动跳转或加载新书上下文。

#### 页面 B：立体角色卡与人物关系图谱（`WorldviewRoute.tsx`）

- **视图切换**：保留顶部 `角色卡` / `世界设定` / `关系图谱` 三段切换，并在右上角增加 **「AI 协助建角色/关系」** 快捷按钮（一键在工作台唤起 `世界观与考据档案员`）。
- **角色卡片升级**：每张卡片展示圆形/竖版立绘头像（有 `portrait_file_id` 渲染图，无则显示姓名首字印章徽标）、角色定位胶囊（主角/反派/配角）、生死状态绿/灰/红圆点、境界等级与「口癖摘录」预览。
- **右侧分栏立体角色卡抽屉（点击卡片打开）**：
  - 分 4 组表单（均保留未保存状态、CAS 修订号保存）：
    1. **身份档案**：姓名、别名标签输入、定位、生死状态、境界、所属势力；
    2. **立绘与外貌**：外貌描写文本框 + **「AI 生成角色立绘」**按钮（支持预览与历史立绘切换）；
    3. **人格与声音（防 OOC）**：性格底色、**说话口癖与对话示例**、核心动机与秘密；
    4. **关联关系速览**：直接列出与该角色相连的 Cytoscape 关系边，点击可跳转关联人物或调整关系权重。

#### 页面 C：小说知识库与资料中心（新增 `KnowledgeRoute.tsx`）

- **作用域分段切换**：`本书专属资料` / `我的全局共享资料库（跨书复用）`。
- **筛选栏（严格遵循列表筛选规则）**：
  - `keyword` 搜索框（**300ms 防抖**，回车立即触发，支持一键清除）；
  - `category` 分段胶囊（`全部` / `文风圣经` / `考据史料` / `设定长文` / `专有名词` / `联网笔记`）；
  - `pinned` 三态切换（`全部` / `仅核心必读` / `普通资料`）。
- **双栏主体**：
  - 左侧文档列表：置顶文档显示金色图钉角标、切片数量与「混合语义就绪 / 关键词索引」状态徽章；
  - 右侧预览与编辑器：支持 Markdown/纯文本编辑、标签编辑、本地 `.txt` / `.md` 拖拽上传导入，并提供**「检索命中测试抽屉」**实时查看某问题会召回哪些切片（便于作者调优设定写法）。

#### 页面 D：写作编辑器与 Agent 工作台（`EditorRoute.tsx` + `AgentWorkbench.tsx`）

- **编辑器顶栏增强**：在章节标题下方增加可折叠的轻量 **「章纲 & 摘要 & 时间锚点」** 条（`story_time` 输入 + 本章章纲 + 写后滚动摘要，一目了然当前时间线与前情）。
- **工作台顶栏新增「审批策略切换器」**：

  | 展示标签 | 对应模式 | 视觉标识 |
  | :--- | :--- | :--- |
  | `AI 代审`（默认） | `decision_auto` | 墨绿盾牌徽章（工具卡片旁显示决策模型判定原因与置信度） |
  | `YOLO` | `yolo` | 琥珀闪电徽章（提示“版本链可随时回滚，零打断执行”） |
  | `仅高危审` | `high_risk_only` | 常规盾牌徽章 |
  | `全人工审` | `review_all` | 严谨锁徽章（每步写入弹窗确认参数后放行） |

- **工具执行流与产物联动**：
  - Agent 写入章节草稿后，卡片内直接提供 **`查看版本对比 (Diff)`** / **`回滚上一版`** 快捷按钮（不覆盖已确认版）；
  - Agent 生成封面、角色卡、大纲、知识库笔记后，卡片内直接渲染可点击跳转的实体胶囊（例如点击封面缩略图放大，点击角色胶囊直达世界观抽屉）。

#### 页面 E：大纲与伏笔页（`OutlineRoute.tsx`）

- 顶栏增加 **`AI 规划本卷大纲`** 快捷入口（自动预选 `大纲与结构策划`），运行结束后自动重拉 `outline` 树与 `pacing` 曲线数据。

---

### 2. 管理端（Admin Console）同步设计

- **`/agents` 工具目录**：国际化展示这 9 个聚合内置工具（完全隐藏英文 `tool_key` 编码），同时保留 6 引擎联网搜索配置卡片与在线探测面板。
- **`/agents` 智能体与工作流**：按上述 6 智能体精准挂载矩阵刷新现网工具绑定，并在提示词中显式引导 `novel_knowledge`（先查置顶文风圣经再动笔）、`novel_chapters`（先读前几章滚动摘要）、`novel_worldview`（人名建关系边）与 `novel_generate_image`（立项画封面 / 角色画立绘）。
- **`/llm` 模型策略提示**：管理端可按需配置 `image`、`decision`、`embedding`、`rerank` 四类专职模型；未配置时系统全部具备清晰降级与友好指引，不会阻断基础创作。

---

## 六、分阶段实施路线图与验收标准

### 阶段划分（可一次性按顺序连续执行）

1. **Stage 1：数据库迁移 + 数据底座 + 媒体与知识库 API**
   - 新增并执行 `migrations/extensions/000022_novel_workspace_media_knowledge.sql`；
   - 扩展 `internal/content`、`internal/worldview` 领域模型、仓储与 HTTP 接口；
   - 新增知识库切片、自适应混合检索（`pg_trgm` + 可选 `Embedding`/`Rerank`）及统一视觉素材服务。
   - **验收**：`cmd/migrate -cmd up` 成功；`gofmt`、`go vet`、`go build`、`archguard` 与新增领域单测全绿。

2. **Stage 2：9 工具聚合 + 决策代审引擎 + 现网智能体升级**
   - 重构 `internal/agent/infrastructure/tool_executor.go` 为 9 个高内聚工具；
   - 在 `internal/app/adapters` 实现完整读写 `AgentNovelWorkspace` 与可配置生图适配器；
   - 在 `internal/agent/application/scheduler.go` 接入 4 档 `approval_mode` 与 `GatewayService.Decide` 决策代审门控；
   - 同步 `internal/opsmcp` 如有运维路由变化，重启后端并更新现网 9 工具绑定、6 智能体提示词与 3 条工作流。
   - **验收**：`go test ./internal/agent/... ./internal/opsmcp/... ./internal/content/... ./internal/worldview/...` 全绿；端到端实测建书 → 生封面/建角色/写章全流程。

3. **Stage 3：创作者端 & 管理端 UI/UX 闭环**
   - 扩展 `@inklore/contracts` 与 `@inklore/transport` SDK；
   - 落地首页书架封面/卖点/起书、立体角色卡与立绘抽屉、全新 `KnowledgeRoute.tsx` 知识库页面、工作台四档审批切换与 Diff/回滚联动、大纲页 AI 快捷入口；
   - 更新 `zh-CN.ts` / `en-US.ts` / `admin.ts` 双语词条。
   - **验收**：`go run ./cmd/i18ncheck` 100% 一致；`pnpm --dir frontend run build` 双端零错误通过；浏览器端到端走查可用性。

### 安全与回滚底线

- 所有新增迁移均为可追加扩展表/列（非破坏性 `ALTER` + `CREATE TABLE IF NOT EXISTS`），历史数据零丢失；
- 所有 AI 写作均生成 `source='agent'` 的新草稿版本，绝不篡改已定稿正文（`confirmed_version_id`）；
- 所有删除操作均为软删除；
- 任何阶段不修改未授权的 `.env` LLM 配置，模型/密钥管理 100% 留存管理端数据库。
