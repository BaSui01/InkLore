# InkLore LLM 网关单标准架构、全模态专有模型与 New API 表达式计费五步重构计划

状态：待确认实施（计划落库基线，未改动生产业务代码）
适用范围：`migrations/extensions/`、`docs/system-design/api/llm*.json`、`internal/llm/`、`internal/app/`、`internal/agent/`、`internal/opsmcp/`、`frontend/apps/admin/`、`frontend/apps/creator/`
生成日期：2026-12-07

## 0. 官方文档与上游架构参考基线

本计划涉及的所有协议载荷、多模态分词规则、专有模型端点及表达式计费引擎均严格对齐 2026 最新官方规范与上游权威源码，彻底摒弃猜测式字段拼装与启发式降级：

1. **New API 表达式计费引擎与双阶段结算规范**
   - 表达式语法、AST 归一化、变量表与双阶段预扣结算：[QuantumNous/new-api `pkg/billingexpr/expr.md`](https://github.com/QuantumNous/new-api/blob/main/pkg/billingexpr/expr.md)
   - 传统倍率基线（仅用于存量静态价格向 `billingexpr` v1 迁移对照）：[QuantumNous/new-api `setting/ratio_setting/model_ratio.go`](https://github.com/QuantumNous/new-api/blob/main/setting/ratio_setting/model_ratio.go)
2. **OpenAI 官方 2026 协议规范**
   - 视觉输入（`detail: low | high | original | auto`、`32x32` Patch 分词上限 `30,000` Patches）与图像生成（`gpt-image-2` / `gpt-image-2.5-*` / `gpt-image-2.6-*`，注：`gpt-image-1` 已于 2026-10-23 停服）：[OpenAI Images and Vision Guide](https://developers.openai.com/api/docs/guides/images-vision)
   - Responses API（`POST /v1/responses`、`input_text` / `input_image`、`reasoning.effort`、`max_output_tokens >= 16`、`text.format`、`service_tier`）：[OpenAI Responses Create Reference](https://developers.openai.com/api/reference/python/resources/responses/methods/create)
   - Images API（`POST /v1/images/generations` JSON 与 `POST /v1/images/edits` Multipart `image[]`、`usage.input_tokens_details.{text_tokens,image_tokens}`）：[OpenAI Images Generate Reference](https://developers.openai.com/api/reference/python/resources/images/methods/generate)
   - Decisions 判别式决策端点（`POST /v1/decisions`、`gpt-6-luna`、`questions[]` 含 `predicate` / `choice` / `score`、`output_tokens = 0`）：[OpenAI & Google Decisions Wire Mapping](https://github.com/yetone/magpie/issues/6969)、[AG2 2026 Model Configuration](https://docs.ag2.ai/docs/user-guide/model_configuration/)
3. **Anthropic Claude 官方 2026 协议规范**
   - Prompt Caching（`5m` 默认 `1.25x` 写入、`1h` 扩展 `2.0x` 写入、`cache_read_input_tokens` 读取 `0.1x` / `0.05x` / `0.025x`，总输入上下文 `len = input_tokens + cache_read_input_tokens + cache_creation_input_tokens`）：[Claude Prompt Caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
   - Vision 视觉规范（`messages[].content` 图像块、`ceil(w/28)*ceil(h/28)` 视觉 Token 计算、`transformations.oversized_image = "error"` 显式拒绝超限图片）：[Claude Vision](https://platform.claude.com/docs/en/build-with-claude/vision)、[Claude Vision Coordinates](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates)
4. **Google Gemini 官方 2026 协议规范**
   - Interactions API 正式版（`POST /{api_version}/interactions`、`steps[]` 权威输出结构、旧 `outputs[]` 已于 2026-06-08 下线、`function_result` 携带 `call_id`、无状态 `store: false` 与有状态 `previous_interaction_id`）：[Gemini Interactions Overview](https://ai.google.dev/gemini-api/docs/interactions-overview)、[Gemini Function Calling](https://ai.google.dev/gemini-api/docs/function-calling)、[Migrate to Interactions](https://ai.google.dev/gemini-api/docs/migrate-to-interactions)
   - Embeddings 嵌入规范（`POST /v1beta/models/{model}:embedContent` 与 `:batchEmbedContents`；`gemini-embedding-2` 支持多模态、输入上限 `8,192` Tokens、`128..3072` 维度自动归一化且禁止传 `task_type`；`gemini-embedding-001` 仅文本、输入上限 `2,048` Tokens、非 `3072` 维需客户端 L2 归一化）：[Gemini Embeddings Guide](https://ai.google.dev/gemini-api/docs/embeddings)
   - Discriminative ("System One") 判别式决策模型（`POST /v1beta/decisions`、`gemini-decision-1`、`262,144` 上下文窗口、单次最多 `1,000` 问、`choice` 传键值对象、`score` 必须传有序字符串数组、`noul` 二元概率、`output_tokens = 0`）：[Google Discriminative Models Codelab](https://codelabs.developers.google.com/codelabs/discriminative-models)
5. **Rerank 重排模型官方协议规范**
   - Cohere Rerank v2（`POST /v2/rerank`、`top_n`、`results: [{index, relevance_score}]`）：[Cohere Rerank Reference](https://docs.cohere.com/reference/rerank)
   - Voyage AI Reranker（`POST /v1/rerank`、`top_k`、`data: [{index, relevance_score}]`、`usage.total_tokens` 按全量候选文档计费）：[Voyage Reranker Reference](https://docs.voyageai.com/reference/reranker-api)
   - vLLM Pooling / Scoring Rerank（`POST /v1/rerank`、兼容 `results[]` 与 `usage.{prompt_tokens,total_tokens}`）：[vLLM Scoring & Rerank](https://docs.vllm.ai/en/v0.18.2/models/pooling_models/scoring/)

## 1. 架构铁律、核心不变量与现存病灶总表

### 1.1 全局架构铁律（Fail-Closed 单标准原则）

1. **零隐式回退（Zero Implicit Fallback）**：任何配置缺失、协议不支持、能力不匹配、Token 越界、价格未配置、上游返回缺失 `usage` 或解析失败，必须立即返回结构化领域错误（HTTP `400` / `403` / `422` / `502`），严禁静默改写参数、严禁降级到默认模型或 Prompt 拼接模式、严禁吞掉错误返回空数组或原文字符串。
2. **零双轨并存（Single Source of Truth）**：前后端共享同一套 OpenAPI 3.x 生成契约（`docs/system-design/api/llm*.json` -> `node scripts/codegen.mjs`）。删除一切平行的遗留结构体、未接线校验器与旧路由池。
3. **零名称猜测（Zero Substring Heuristics）**：严禁通过模型名称子串（如 `strings.Contains(name, "gpt-5")`、`vision|vl|gemini|claude`、`o1|o3|deepseek-r1`）推断模型类型、视觉能力、思考档位、供应商或协议。一切行为100%由数据库显式持久化的 `model_type`、`capabilities`、`supported_thinking_efforts`、`metadata` 与渠道 `protocol` 决定。
4. **零环境变量模型配置**：严格遵守 [AGENTS.md](../AGENTS.md) 红线，`.env`、`.env.example`、前端 `VITE_DEFAULT_*` 与后端 `os.Getenv` 严禁承载任何 LLM 供应商、端点、模型、密钥、嵌入维度或回退参数。
5. **Token 三元硬约束与视觉硬门禁**：
   - 任意模型必须满足：`context_window >= 2`、`1 <= max_output_tokens < context_window`（对于 `decision` / `embedding` / `rerank` 等无生成式 Token 输出的模型，协议层定义 `max_output_tokens = 0` 或专有规格，`chat` 模型严格 `max_output_tokens >= 1` 且 `max_input_tokens = context_window - max_output_tokens > 0`；统一存储生成列 `max_input_tokens = context_window - max_output_tokens`，要求 `max_input_tokens >= 1`）。
   - 任意携带图像/视觉块的请求（含对话多模态、图像编辑参考图、多模态决策输入、多模态嵌入输入），必须校验 `'vision' = ANY(model.capabilities)`；未开启视觉能力时前后端双重拦截。
6. **路由与运维工具强同步**：所有 `/v1/llm/*` 新增或变更接口必须同步更新 `internal/opsmcp/server.go` 与 `cmd/inklore-ops-mcp`。

### 1.2 供应商协议矩阵与唯一待决策点

依据已确认更新的 [AGENTS.md](../AGENTS.md) 约束，系统仅允许四类供应商主协议（`openai`、`anthropic`、`gemini`、`typesafe`）与两类渠道内部传输模式（`responses`、`interactions`），通过 `(channel.protocol, model.model_type)` 二维正交分派上游端点，拒绝发明 `openai_responses`、`openai_decisions`、`openai_image`、`gemini_decisions`、`deepseek`、`ollama` 等碎片化协议枚举：

| 供应商 `protocol` | 允许的渠道传输 `protocol` | `llm` 端点 | `image` 端点 | `decision` 端点 | `embedding` 端点 | `rerank` 端点 |
| --- | --- | --- | --- | --- | --- | --- |
| `openai` | `openai`, `responses` | `/v1/chat/completions` 或 `/v1/responses` | `/v1/images/generations` & `/v1/images/edits`（或 `/v1/responses` 工具态） | `/v1/decisions` | `/v1/embeddings` | `/v1/rerank` 或 `/v2/rerank`（由 `metadata.rerank_wire_format` 指定） |
| `anthropic` | `anthropic` | `/v1/messages` | 拒绝创建（官方无图像生成端点） | 拒绝创建（官方无判别式端点） | 拒绝创建（官方推荐 Voyage，走 `openai` 协议 `/v1/rerank` / `/v1/embeddings`） | 拒绝创建 |
| `gemini` | `gemini`, `interactions` | `/v1beta/models/{m}:generateContent` 或 `/{ver}/interactions` | `/v1beta/models/{m}:generateContent`（`IMAGE` 模态）或 `:predict` | `/v1beta/decisions` | `/v1beta/models/{m}:embedContent` & `:batchEmbedContents` | 拒绝创建 |
| `typesafe` | `typesafe` | 拒绝创建 | 拒绝创建 | `/v1/systemone`（TypeSafe Jev / `DiffusionGemma`） | 拒绝创建 | 拒绝创建 |

### 1.3 现存全链路违规与撕裂点清查表

| 层级 | 定位文件 | 现存违规 / 隐式回退 / 规格撕裂 | 重构处置动作 |
| --- | --- | --- | --- |
| 已提交历史兼容迁移 | `migrations/extensions/000013_llm_provider_protocols.sql`, `000014_llm_gateway_refactor.sql`, `000015_llm_single_standard_catalog.sql`（未入库草稿） | `000013` / `000014` 已提交 git 历史且引入了 `ollama`/`deepseek`/`openai_responses`/`openai_decisions`/`openai_image`/`gemini_decisions` 及 `DEFAULT 'openai'` / `LIKE '%gemini%'`；未跟踪草稿 `000015` 含 Markdown 转义污染（`\%`、`\vert{}\vert{}`）且缺少 `inklore_runtime` 权限复核 | 严禁改写已提交/已应用的 `000013`/`000014`；修复并清洗 `000015_llm_single_standard_catalog.sql` 语法与权限，再追加 `000016_llm_billingexpr_and_wallets.sql` 完成收敛 |
| 数据库约束 | `migrations/000005_llm.sql`, `000018_llm_model_types_and_thinking.sql` | `max_output_tokens <= 16384`；`embedding_dimensions = 1536` 死锁；无 `max_input_tokens` 列；策略表 `max_output_tokens <= 16384`；`llm_usage_records` 存在 `cached_input_tokens <= input_tokens` 约束（与 Anthropic 排他式缓存冲突）；`currency = 'CNY'` 死锁 | 通过 `000015` 放宽 `context_window` 至 `10,000,000`、`max_output_tokens` 至 `0..1,000,000`、新增存储生成列 `max_input_tokens`、放宽 `embedding_dimensions` 至 `64..8192`；通过 `000016` 解决 `cached_input_tokens` 约束、`currency` 扩展与表权限 |
| 契约与入口校验 | `internal/app/domains.go`, `docs/system-design/api/embed.go`, `llm-schemas.json`, `agent-policy-schemas.json`, `errors/llm-1.json`, `internal/platform/errors/catalog.go` | `domains.go:92` 用空函数 `return nil` 架空 `NewInputValidator`；`llm-schemas.json` 仍锁死 `16384` / `[1536]` / 旧协议枚举；`agent-policy-schemas.json:14` 同样锁死 `16384`；新领域错误码尚未登记到 `llm-1.json` 与 `errors/catalog.go` | 修正 `llm-schemas.json` 与 `agent-policy-schemas.json` 并执行 `node scripts/codegen.mjs`；同步更新 `errors/llm-1.json`、`errors/catalog.go` 与 i18n；在 `domains.go` 通过 `api.CommonJSON` / `api.LLMSchemasJSON` 强制接入 `llmapplication.NewInputValidator()` |
| 平行死模型与遗留依赖 | `internal/llm/domain/catalog.go`, `internal/llm/routing/*`, `provider_registry_repository.go`, `provider_admin_service.go`, `internal/app/adapters/llm_metrics.go` | 存在 `int64` ID 的 `ProviderRecord`/`ModelRecord`/`ChannelRecord` 与 UUIDv4 `Provider`/`Model`/`Channel` 双套领域模型；`provider_admin_service.go` 依赖 `Record` 模型；`llm_metrics.go` 导入 `internal/llm/routing` | 物理删除 `internal/llm/routing/`、`provider_registry_repository.go`、`provider_admin_service.go` 及 `domain/catalog.go` 中的 `Record` 平行结构，并将 `llm_metrics.go` 的熔断快照接口迁移至 `internal/llm/domain` |
| 预算与 Token 门禁 | `application/catalog.go`, `application/budget.go`, `infrastructure/budget.go`, `application/gateway_runtime.go`, `domain/types.go` | `catalog.go:415` 允许 `output == window`、`catalog.go:406-460` 静默填充默认值与 `inferVendorCode`、`catalog.go:657` 限制 `60000`；`budget.go` 硬编码 `60000`/`16384`；`gateway_runtime.go:99` 用 `len(raw)+32` 估算 Token；`ChatMessage` 缺少多模态 `ContentBlocks` | 删除所有 `60000`/`16384` 硬编码与静默默认值，修复 `infrastructure/catalog.go` 定价时钟偏差校验，为 `ChatMessage` 补充结构化多模态内容块并落地官方分词估算器与三元边界校验 |
| 网关双轨分支 | `application/gateway_service.go`, `application/gateway_runtime.go`, `infrastructure/gateway_runtime.go`, `infrastructure/provider_router.go`, `internal/app/adapters/model_execution_gateway.go` | `tenantChat` 与 legacy pool 双分支；`Embeddings`/`GenerateImage`/`Rerank`/`Decide` 绕过 `GatewayRuntime` 与计费账本；`GatewayRuntimeRepository.Plan` 强绑 `PolicyVersionID` 与 `'text'` 能力；`ProviderRouter.Rerank` 缺失实现；`model_execution_gateway.go:59` 存在非 `Raw` 退化分支 | 废除 legacy pool 与非 `Raw` 退化分支，扩展 `GatewayRuntime` 支持带策略与模型直连两类合法租户入口，五大模型类型全部收敛至预检 -> 预扣 -> 协议执行 -> 结算主干 |
| 协议静默篡改 | `application/validation.go`, `protocol_adapters.go`, `anthropic_adapters.go`, `gemini_adapters.go`, `responses_adapters.go`, `image_adapters.go`, `decision_adapters.go`, `upstream_models.go`, `channel_test_probe.go` | `validation.go` 与 `StructuredModeAuto` 降级拼 Prompt；`isReasoningModel`/`isAnthropicThinkingEnabled` 名称子串判断与 `8192` 硬塞；Gemini 保留废弃 `outputs[]`；SVG 走聊天生成与 `normalizeOpenAIImageParams`；决策失败走 `decideFallbackChat` 并吞错；嵌入硬编码回退 `text-embedding-3-small`；探针/拉取模型回退默认 URL 与吞错返回 `200 []` | 彻底删除全部回退分支、名称子串猜测、硬编码默认模型/URL 与吞错逻辑，严格按官方 2026 协议重构五类模型适配器及探针 |

## 2. 第一步重构：数据与契约基座

### 2.1 修复扩展迁移 `000015_llm_single_standard_catalog.sql`（严禁篡改已提交的 `000013`/`000014`）

1. **迁移文件策略**：
   - `000013_llm_provider_protocols.sql` 与 `000014_llm_gateway_refactor.sql` 已存在于 git 历史，遵循 `AGENTS.md` 不可变迁移约束，保持其历史文件原样不动，通过追加 `000015_llm_single_standard_catalog.sql` 执行平滑数据归一化与约束重建。
   - **修复未跟踪草稿 `000015_llm_single_standard_catalog.sql` 的缺陷**：
     - 清除第 91–99 行动态 SQL 中的 Markdown 转义残留（`\%` 改回 `%`，`\vert{}\vert{}` 改回 `||`）。
     - 放宽 `llm_models`：`context_window BETWEEN 2 AND 10000000`、`max_output_tokens BETWEEN 0 AND 1000000`、`max_output_tokens < context_window`、存储生成列 `max_input_tokens integer GENERATED ALWAYS AS (context_window - max_output_tokens) STORED CHECK (max_input_tokens >= 1)`、`embedding_dimensions BETWEEN 64 AND 8192`。
     - 严格收敛枚举：`llm_providers.protocol IN ('openai','anthropic','gemini','typesafe')`，`llm_channels.protocol IN ('openai','responses','anthropic','gemini','interactions','typesafe')`，`llm_models.model_type IN ('llm','image','decision','embedding','rerank')`（移除 `audio`/`video`）。
     - 在 `000015` 末尾显式核对 `llm_channel_models` 等相关表的 `inklore_runtime` / `inklore_retention` 权限（对齐 `migrations/000009_permissions.sql` 红线）。

### 2.2 OpenAPI 契约、错误码目录与运行期校验接线

1. **OpenAPI 分片同步**：
   - `docs/system-design/api/llm-schemas.json`：协议枚举收敛为单标准集合；`ModelInput`/`Model` 补充 `max_input_tokens`（只读）、放宽 `context_window`（`2..10000000`）、`max_output_tokens`（`0..1000000`，按 `model_type` 区分语义）、`embedding_dimensions`（`64..8192` 或 `null`）；`PolicyInput` 放宽 `max_output_tokens` 至 `1000000`。
   - `docs/system-design/api/agent-policy-schemas.json`：同步将 `budget.max_output_tokens.maximum` 从 `16384` 放宽至 `1000000`（并由应用层二次核验不超过所选模型上限）。
   - `docs/system-design/api/llm-admin.json`：补充渠道批量模型校验/注册、定价试算预览、计费分组与用户钱包端点的请求/响应契约。
2. **错误码目录与 i18n 强一致**：
   - 在 `docs/system-design/api/errors/llm-1.json`、`internal/platform/errors/catalog.go`、`frontend/packages/i18n/src/locales/zh-CN.ts` 与 `en-US.ts` 中统一登记新错误码（复用已有 `llm.pricing_missing`，补充 `llm.channel_unavailable`、`llm.vision_not_supported`、`llm.output_tokens_exceeded`、`llm.input_tokens_exceeded`、`llm.usage_missing`、`llm.wallet_insufficient`、`llm.billing_group_invalid`），保证 `node scripts/check-platform-contracts.mjs` 与 `go run ./cmd/i18ncheck` 零漂移通过。
3. **重生成契约并接线 `NewInputValidator`**：
   - 执行 `node scripts/codegen.mjs` 更新 `internal/platform/contracts/` 与 `frontend/packages/contracts/src/generated/`。
   - 在 `internal/app/domains.go` 中移除 `validateLLM := func(...) error { return nil }` 空架子，改为注入 `llmapplication.NewInputValidator(api.CommonJSON, api.LLMSchemasJSON)`（使用 `docs/system-design/api/embed.go`），确保不合契约的 HTTP 载荷在入口即被 422 拦截。

### 2.3 清理平行死模型与修复 `Catalog` 应用/仓储缺陷

1. **彻底物理删除双套 `Record` 体系与 `routing/` 死包**：
   - 删除 `internal/llm/routing/` 全目录、`internal/llm/infrastructure/provider_registry_repository.go`、`internal/llm/application/provider_admin_service.go`。
   - 删除 `internal/llm/domain/catalog.go` 中的 `ProviderRecord`、`ModelRecord`、`ChannelRecord`、`ProviderRegistryRepository` 及 `internal/llm/domain/types.go` 中的 `ChannelID int64` 遗留字段。
   - 重构 `internal/app/adapters/llm_metrics.go`：移除对 `InkLore/internal/llm/routing` 的依赖，改用 `internal/llm/domain` 定义的 `ChannelBreakerSnapshot` 接口，确保 `archguard -reachability` 零死包。
2. **净化 `internal/llm/application/catalog.go` 与 `infrastructure/catalog.go`**：
   - 移除 `modelType == ""` 默认为 `llm`、`supported_thinking_efforts`/`supported_service_tiers` 静默填充及 `inferVendorCode` 名称子串猜测，未显式提供必填字段直接返回 `d.ErrInvalid` / `d.ErrCapability`。
   - 修复 `output <= window` 为 `max_input_tokens = window - output >= 1`（`llm` 要求 `output >= 1`，`decision`/`embedding`/`rerank` 强制 `output == 0`），移除 `60000` 与 `400000` 硬编码。
   - 修复 `infrastructure/catalog.go:608` 定价生效时间 `effective.Before(current)` 因客户端与 DB 毫秒级时钟偏差导致立即生效请求误报 `409 Conflict` 的问题（允许合理的 60s 容差窗口或显式 `effective_now` 语义）。

## 3. 第二步重构：LLM 核心规格强约束与统一协议传输层

### 3.1 单一网关执行主干（废除双轨分支与旁路调用）

将五大模型类型（`llm` / `image` / `decision` / `embedding` / `rerank`）的同步与流式调用全部收敛到 `internal/llm/application/gateway_runtime.go` 的统一管线，彻底删除 `GatewayService.tenantChat` 双分支、`ProviderRouter.resolveUpstream` 遗留全局池、`application/validation.go` 的 `StructuredModeAuto` 拼 Prompt 降级分支及 `internal/app/adapters/model_execution_gateway.go` 的非 `Raw` 退化路径。

同时明确两条合法租户入口的边界（均不可绕过 `GatewayRuntime`）：
- **Agent / 任务策略入口**：校验 `PolicyVersionID` + `TaskKey` + `ModelID`，强制 `Policy.RequiredCapabilities <@ Model.Capabilities` 且 `Model.ModelType == 'llm'`（或任务显式绑定的目标 `model_type`）。
- **直连模型入口（如 `/v1/llm/images/generations`、向量索引、RAG 重排、判别式分类）**：允许不传 `PolicyVersionID` 时由 `GatewayRuntimeRepository.PlanForModel(ctx, tenantID, modelID, invocationKind)` 解析模型与渠道，同样执行全套幂等、配额预扣、视觉门禁与实测结算，不再强绑 `llm_task_policy_versions` 与 `'text'=ANY(m.capabilities)`。

在 `internal/llm/domain/types.go` 为 `ChatMessage` 扩展多模态内容块 `ContentBlocks []ContentBlock`（`type: "text" | "image_base64" | "image_url"`，`mime_type`、`data`/`url`、`detail`），并同步更新 `internal/app/adapters/model_execution_gateway.go` 透传多模态输入。

```go
// internal/llm/domain/gateway_runtime.go
type InvocationKind string

const (
    InvocationChat      InvocationKind = "chat"
    InvocationStream    InvocationKind = "chat_stream"
    InvocationImage     InvocationKind = "image"
    InvocationDecision  InvocationKind = "decision"
    InvocationEmbedding InvocationKind = "embedding"
    InvocationRerank    InvocationKind = "rerank"
)
```

统一执行状态机（任一环节失败立即中止，零回退）：
1. **幂等账本核验**：通过 `llm_generation_invocations` 核对 `(tenant_id, operation_key, request_hash)`，哈希冲突直接返回 `409 Conflict`，已完成则重放持久化响应。
2. **租户路由与模型解析**：根据任务策略或显式选定的 `model_id` 解析激活的 `(Provider, Channel, Model, ActivePricing)`；若渠道禁用、密钥缺失或无生效 `billingexpr` 定价，立即返回 `llm.pricing_missing` / `llm.channel_unavailable`。
3. **能力与视觉硬门禁（Preflight Gate）**：
   - 校验 `Model.ModelType` 与 `InvocationKind` 严格一致。
   - 扫描请求中全部 `ContentBlock` / 参考图 / 多模态载荷：一旦包含图像或视觉媒体块且 `!Model.HasCapability("vision")`，立即返回 HTTP `422`（`llm.vision_not_supported`）。
   - 校验 `thinking_effort` 是否属于 `Model.SupportedThinkingEfforts`；校验 `structured_output` 是否具备 `'structured' = ANY(Model.Capabilities)`；校验 `tools` 是否具备 `'tools' = ANY(Model.Capabilities)`。绝不降级为 Prompt 注入或静默改写 `temperature` / `effort`。
4. **结构化多模态分词与三元 Token 边界硬校验**：
   - 彻底废除 `len(rawJSON) + 32` 字节长度估算（该逻辑会将 Base64 图像字节误算为数十万文本 Token），以及 `application/budget.go`、`infrastructure/budget.go` 中硬编码的 `60000` 和 `16384` 阈值。
   - 按协议官方规则估算 `estimated_input_tokens`：
     - 文本块：基于 UTF-8 码点与 CJK/ASCII 权重（或离线 `tiktoken` `o200k_base` 词表）精确估算文本与 JSON Schema/Tools 定义开销。
     - 图像块：
       - OpenAI / Responses（[OpenAI Images and Vision Guide](https://developers.openai.com/api/docs/guides/images-vision)）：按 `32x32` Patch 网格计算 `ceil(w/32)*ceil(h/32)`，若超过 `30,000` Patches 直接前置拒绝，并乘以模型家族系数（`detail: "low"` 固定 `85` Tokens；`detail: "original"` 仅在高分辨率白名单模型允许）。
       - Anthropic Claude（[Claude Vision](https://platform.claude.com/docs/en/build-with-claude/vision)）：按 `ceil(w/28)*ceil(h/28)` 计算视觉 Token，并在上游请求固定注入 `"transformations": {"oversized_image": "error"}` 防止静默缩放失真。
       - Google Gemini：`<= 384px` 计 `258` Tokens，大图按 `768x768` 切片每片 `258` Tokens。
   - 强制执行三元不等式校验：
     - `requested_output_tokens <= Model.MaxOutputTokens`（若未传且 `Model.ModelType == "chat"`，取策略 `max_output_tokens`，且策略值必须 `<= Model.MaxOutputTokens`，绝不硬塞 `8192` 默认值；超限返回 `llm.output_tokens_exceeded`）。
     - `estimated_input_tokens <= Model.MaxInputTokens`（即 `Model.ContextWindow - Model.MaxOutputTokens`，超限返回 `llm.input_tokens_exceeded`）。
     - `estimated_input_tokens + requested_output_tokens <= Model.ContextWindow`。
5. **第四步双阶段预扣冻结（Pre-Consume Hold）**：生成 `BillingSnapshot` 并冻结钱包额度与策略日/月配额。
6. **纯协议适配器调用（Protocol Dispatch）**：严格按 `(Channel.Protocol, Model.ModelType)` 分派，禁止跨协议重试或吞错。
7. **双阶段实测结算（Settle & Trace）**：基于上游真实 `usage` 结算差额，写入 `llm_usage_events.billing_trace` 与 `llm_wallet_transactions`。

### 3.2 三大主协议与两大传输模式官方载荷对齐

- **OpenAI Chat Completions (`channel.protocol = 'openai'`)**：
  - 视觉块：`{"type": "image_url", "image_url": {"url": "data:<mime>;base64,<b64>", "detail": "auto|low|high|original"}}`。
  - 结构化输出：仅使用官方 `response_format: {"type": "json_schema", "json_schema": {"name": ..., "strict": true, "schema": ...}}`，彻底删除 `StructuredModeAuto` 拼文本指令回退。
  - 推理参数：直接按模型声明的 `supported_thinking_efforts` 透传 `reasoning_effort`，删除 `isReasoningModel` 子串判断与 `xhigh -> high` 暗改。
- **OpenAI Responses (`channel.protocol = 'responses'`)**（[OpenAI Responses Create](https://developers.openai.com/api/reference/python/resources/responses/methods/create)）：
  - 请求路径：`POST /v1/responses`；输入数组 `input` 使用 `{"type": "input_text", "text": ...}` 与 `{"type": "input_image", "image_url": ..., "detail": ...}`；推理配置 `reasoning: {"effort": ...}`；结构化输出 `text: {"format": {"type": "json_schema", "name": ..., "strict": true, "schema": ...}}`；`max_output_tokens` 校验 `>= 16`；透传 `service_tier`。
  - 精确提取 `usage.input_tokens`、`usage.input_tokens_details.cached_tokens`、`usage.output_tokens`、`usage.output_tokens_details.reasoning_tokens`。
- **Anthropic Messages (`channel.protocol = 'anthropic'`)**（[Claude Prompt Caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)）：
  - 请求路径：`POST /v1/messages`；视觉块 `{"type": "image", "source": {"type": "base64", "media_type": ..., "data": ...}, "transformations": {"oversized_image": "error"}}`。
  - 缓存断点支持顶层自动缓存 `cache_control: {"type": "ephemeral"}`（`5m`）或 `{"type": "ephemeral", "ttl": "1h"}`（`1h`），完整解析 `input_tokens`、`cache_read_input_tokens`、`cache_creation.ephemeral_5m_input_tokens`、`cache_creation.ephemeral_1h_input_tokens`。
  - 彻底删除 `isAnthropicThinkingEnabled` 名称子串匹配与 `8192` 硬编码回退。
- **Google Gemini `generateContent` 与 `Interactions` GA (`channel.protocol = 'gemini' | 'interactions'`)**（[Gemini Interactions Overview](https://ai.google.dev/gemini-api/docs/interactions-overview)、[Migrate to Interactions](https://ai.google.dev/gemini-api/docs/migrate-to-interactions)）：
  - `interactions` 端点 `POST /{api_version}/interactions`：仅解析正式版 `steps[]` 输出数组，**彻底删除已于 2026-06-08 退役的 `decoded.Outputs` 兼容分支**；工具结果回传严格构造 `{"type": "function_result", "call_id": step.ID, "name": step.Name, "result": [{"type": "text", "text": ...}]}`；无状态调用显式传 `"store": false`，有状态续聊显式传 `"previous_interaction_id"`。
  - 思考参数由 `model.Metadata.GeminiThinkingMode`（`'level'` 或 `'budget'`）驱动，彻底删除 `gemini-2.5` / `gemini-3` 名称子串分支。
- **探针与上游模型拉取去回退化**：
  - `internal/llm/infrastructure/upstream_models.go` & `transport/http/handler.go`：删除 `/v1/models` 失败后盲试 `/models` 的静默重试，删除 `handler.go` 将上游错误吞掉并伪装成 HTTP `200 []` 的反模式，直接透传真实上游状态码与诊断信息。
  - `internal/llm/infrastructure/channel_test_probe.go`：删除全部硬编码默认 URL 与默认模型名，严格使用渠道已绑定的真实模型按其 `model_type` 发起最小真实探针（如 `chat` 传 `max_output_tokens: 16`、`embedding` 传单字文本、`decision` 传单二元谓词、`rerank` 传 1 条候选文档）。

## 4. 第三步重构：四类专有模型（图像 / 决策 / 嵌入 / 重排）官方最优架构落地

### 4.1 图像模型 (`model_type = 'image'`)

依据 [OpenAI Images and Vision Guide](https://developers.openai.com/api/docs/guides/images-vision) 与 [OpenAI Images Generate Reference](https://developers.openai.com/api/reference/python/resources/images/methods/generate)：
- **彻底删除**：`generateImageSVG`（用聊天模型伪造 SVG 冒充图像生成）与 `normalizeOpenAIImageParams`（静默篡改 `quality` / `input_fidelity` 参数）。
- **标准领域契约**：
  ```go
  type ImageGenerationRequest struct {
      ModelID         uuid.UUID
      Prompt          string
      ReferenceImages []BinaryMedia // 非空时自动路由至图像编辑端点，且强制要求 model.HasCapability("vision")
      Count           int           // 1..10，映射为 billingexpr 的 image_count
      Size            string        // 如 "1024x1024", "1536x1024", "1024x1536", "auto"
      Quality         string        // "low" | "medium" | "high" | "auto"
      OutputFormat    string        // "png" | "webp" | "jpeg"
      Background      string        // "transparent" | "opaque" | "auto"
      InputFidelity   string        // "low" | "high"（仅编辑模式透传）
  }
  ```
- **协议分派（由 `model.Metadata.ImageAPIMode` 显式指定，零猜测）**：
  1. `openai_images`：无参考图调 `POST /v1/images/generations`（JSON）；含 `ReferenceImages`（先过 `vision` 门禁）调 `POST /v1/images/edits`（`multipart/form-data`，字段 `image[]` 支持多图参考合成，针对 `gpt-image-2` / `gpt-image-2.5-*` / `gpt-image-2.6-*`）。解析响应 `data[].b64_json` 及精确 `usage.{input_tokens, output_tokens, input_tokens_details.{text_tokens, image_tokens}}` + 实际产出张数 `image_count = len(data)`。
  2. `responses_tool`：通过 `POST /v1/responses` 的内置 `image_generation` 工具执行多轮图像生成/精修，提取 `image_generation_call` 输出与 Token 明细。
  3. `gemini_content` / `gemini_predict`：调用 Gemini `generateContent`（`generationConfig.responseModalities = ["IMAGE"]`）或 Imagen `:predict`，提取 `inlineData` 与 `usageMetadata`（无 Token 返回的纯按张计费模型通过 `billingexpr` 的 `fixed(price) * image_count` 精确结算）。

### 4.2 判别式决策模型 (`model_type = 'decision'`)

依据 [Google Discriminative Models Codelab](https://codelabs.developers.google.com/codelabs/discriminative-models) 与 [OpenAI & Google Decisions Wire Mapping](https://github.com/yetone/magpie/issues/6969)：
- **核心架构优势**：2026 判别式（"System One"）决策模型通过单次前向扩散/判别头直接输出校准概率分布（`[0, 1]`）与置信度，`output_tokens` 恒为 `0`，彻底消除生成式 JSON 解析失败风险与输出 Token 成本。
- **彻底删除**：`internal/llm/infrastructure/decision_adapters.go` 中的 `decideFallbackChat`、吞错回退 `resolveUpstream` 以及按名称猜协议逻辑。
- **统一强类型决策契约（严格保持 `score` 等级顺序）**：
  ```go
  type DecisionQuestionKind string
  const (
      DecisionKindBoolean DecisionQuestionKind = "boolean" // 二元谓词判断
      DecisionKindChoice  DecisionQuestionKind = "choice"  // 离散多选路由（最多 255 项）
      DecisionKindScore   DecisionQuestionKind = "score"   // 有序量表打分（2..10 级，必须保序）
  )

  type DecisionOption struct {
      Key         string `json:"key"`
      Description string `json:"description"`
  }

  type DecisionQuestion struct {
      Name        string               `json:"name"`
      Kind        DecisionQuestionKind `json:"kind"`
      Prompt      string               `json:"prompt"`
      Options     []DecisionOption     `json:"options,omitempty"` // choice 变为键值对象，score 严格序列化为有序数组！
  }

  type DecisionRequest struct {
      ModelID   uuid.UUID          `json:"model_id"`
      Inputs    []ContentBlock     `json:"inputs"`    // 含图像块时强制校验 model.HasCapability("vision")
      Questions []DecisionQuestion `json:"questions"` // 1..1000 批量并发判别
  }

  type DecisionAnswer struct {
      Kind          DecisionQuestionKind `json:"kind"`
      SelectedKey   string               `json:"selected_key,omitempty"`   // choice 最优项或 score 最优档
      Probability   float64              `json:"probability,omitempty"`    // boolean 为真概率 [0,1]
      ExpectedScore float64              `json:"expected_score,omitempty"` // score 期望加权分
      Distribution  map[string]float64   `json:"distribution,omitempty"`   // 各选项/各档位校准概率分布
      Confidence    float64              `json:"confidence"`
  }
  ```
- **双协议精确载荷映射**：
  - **Google Gemini (`POST /v1beta/decisions`，Header `x-goog-api-key`)**：`model` 传 `upstream_name`（如 `gemini-decision-1`）；`input` 支持文本/JSON 或多模态块；`questions` 构造为 `map[string]any`：`boolean` 映射为 `{"type": "noul", "question": q.Prompt}`；`choice` 映射为 `{"type": "choice", "question": q.Prompt, "criteria": map[key]desc}`；`score` **必须**映射为 `{"type": "score", "question": q.Prompt, "criteria": []string{...}}`（官方规范传无序对象会直接触发 HTTP `400`）。
  - **OpenAI (`POST /v1/decisions`，Header `Authorization: Bearer`)**：`model` 传 `upstream_name`（如 `gpt-6-luna`）；`questions` 构造为有序数组：`predicate`、`choice`（`choices: [{value, description}]`）、`score`（`levels: [{label, description}]`）。
  - 计费：`Usage.OutputTokens = 0`，仅按上游返回的 `usage.input_tokens` / `prompt_tokens`（及多模态 `img` Token）进入 `billingexpr` 结算。

### 4.3 嵌入模型 (`model_type = 'embedding'`)

依据 [Gemini Embeddings Guide](https://ai.google.dev/gemini-api/docs/embeddings)：
- **彻底删除**：`internal/llm/infrastructure/provider_router.go` 中的 `defaultEmbeddingModel = "text-embedding-3-small"` 静默回退、空 `Inputs` 静默返回空向量以及绕过 `GatewayRuntime` 的旁路分支。
- **标准领域契约**：
  - `EmbeddingRequest` 支持 `Inputs []EmbeddingInput`（文本或含 `image_base64`/`image_url` 的多模态嵌入块）与可选 `TaskType`、`Dimensions`、`EncodingFormat`。
  - 前置校验：包含图像块时强制校验 `model.HasCapability("vision")`；`Dimensions` 若指定则必须等于模型配置 `model.EmbeddingDimensions`（且处于 `64..8192` 区间），否则直接返回 `llm.capability_mismatch`；若业务库表使用 `pgvector(N)` 写入，在领域适配器入口显式校验 `len(vector) == targetColumnDim`，绝不截断或补零。
- **双协议精确载荷与归一化**：
  1. **OpenAI / Voyage 兼容 (`channel.protocol = 'openai'`)**：`POST /v1/embeddings`（`model`、`input`、`dimensions`、`encoding_format: "float"`），解析 `data[].embedding` 与 `usage.prompt_tokens` / `usage.total_tokens`。
  2. **Google Gemini (`channel.protocol = 'gemini'`)**：单条调 `POST /v1beta/models/{m}:embedContent`，多条调 `POST /v1beta/models/{m}:batchEmbedContents`（`outputDimensionality = req.Dimensions`）；**依据 `model.Metadata` 显式配置（禁止按模型名子串猜测）**：`supports_task_type == true` 时才透传 `taskType`（`gemini-embedding-2` 禁止传 `task_type`），`requires_l2_norm == true` 且维度 `< 3072` 时客户端执行严格 L2 单位向量归一化；若上游未返回 `usageMetadata`，调用内置分词器按实测输入文本计费并显式标记追踪来源或按配置要求返回 `llm.usage_missing`。

### 4.4 重排模型 (`model_type = 'rerank'`)

依据 [Cohere Rerank Reference](https://docs.cohere.com/reference/rerank)、[Voyage Reranker Reference](https://docs.voyageai.com/reference/reranker-api) 与 [vLLM Scoring & Rerank](https://docs.vllm.ai/en/v0.18.2/models/pooling_models/scoring/)：
- **现状填补**：当前 `internal/llm/infrastructure/` 尚无任何 `ProviderRouter.Rerank` 实现（仅 `domain/types.go` 与 `gateway_service.go` 有接口定义），需按 `model.Metadata.RerankWireFormat` 从零实现并纳入 `GatewayRuntime` 账本。
- **标准契约与强校验**：
  - `RerankRequest` 校验 `Query` 非空、`len(Documents) >= 1`、不得包含视觉块（`rerank` 模型禁止配置 `vision` 能力）、`TopN <= len(Documents)`；`Usage.OutputTokens` 恒为 `0`。
- **三种官方格式精确分派（均走 `channel.protocol = 'openai'`，由 `model.Metadata.RerankWireFormat` 显式指定）**：
  1. `cohere_v2`：`POST /v2/rerank`（`model`, `query`, `documents`, `top_n`），解析 `results: [{index, relevance_score}]` 与 `meta.billed_units.search_units` / `tokens`。
  2. `voyage_v1`：`POST /v1/rerank`（`model`, `query`, `documents`, `top_k`, `return_documents`），解析 `data: [{index, relevance_score}]` 与 `usage.total_tokens`（按全量候选文档计费）。
  3. `openai_v1`（vLLM / TEI / Jina 兼容）：`POST /v1/rerank`（`model`, `query`, `documents`, `top_n`），按 `results[]` 或 `data[]` 严格解析并强制要求返回 `usage.{prompt_tokens|total_tokens}`，按重排分数降序校验索引边界后返回。

## 5. 第四步重构：New API 级表达式计费引擎（`billingexpr` v1）与双阶段钱包配额结算系统

严格对标 [QuantumNous/new-api `pkg/billingexpr/expr.md`](https://github.com/QuantumNous/new-api/blob/main/pkg/billingexpr/expr.md) 的自包含表达式引擎与双阶段快照结算架构：
- **依附现有真实核心账本演进（零双轨）**：直接基于现有 `migrations/000005_llm.sql` 的 `llm_pricing_revisions`、`llm_reservations`、`llm_usage_records`、`llm_budgets` 与 `llm_budget_days` 演进扩展，**不另建平行的 `llm_billing_reservations` / `llm_model_pricing` / `llm_usage_events`**。
- **定价与货币统一方案（`nano_usd` 定点整数 + `CNY` 租户预算桥接）**：
  - 表达式求值统一采用 **`$/1M Tokens`**（USD）与 `fixed(usd)`，内部全部换算为 `BIGINT` 纳美元（`1 USD = 1,000,000,000 nano_usd`，`1 CNY micros = 1,000 nano_cny`）定点整数算术，消除浮点漂移。
  - 在 `platform_tenants` / `llm_budgets` 维护显式汇率配置（如 `usd_to_cny_rate numeric(12,6)`，无隐式硬编码回退），结算时同时写入 `cost_nano_usd`（按原始 USD 定价精确记录）与 `cost_micros`（按当时冻结汇率换算为 `CNY` 微元以兼容既有 `llm_budgets`、`llm_budget_days` 与 `agent_run_events` `usage.updated` 事件）；同步放宽 `llm_pricing_revisions.currency` 与 `llm_usage_records.currency` 支持 `'USD'` 与 `'CNY'`。
- **注意依赖管理**：`github.com/expr-lang/expr` 目前不在 `go.mod` 中，实施 Step 4 前需通过 `go get github.com/expr-lang/expr`（或离线 vendor）纳入 `go.mod`。

### 5.1 `internal/llm/billingexpr` 表达式引擎架构

引入 `github.com/expr-lang/expr` 构建零副作用纯函数包 `internal/llm/billingexpr`（拆分为 `types.go`、`compile.go`、`ast_introspect.go`、`normalize.go`、`settle.go`）：

1. **版本化语法结构**：
   - 格式：`v1:<计费主表达式> [||| <请求级倍率或附加规则表达式>]`
   - 费率字面量单位：Token 价格统一采用行业最直观的 **`$/1M Tokens`**（美元/百万 Token），`fixed(amount)` 采用 **`$/次`**（或乘以 `image_count` 表示 **`$/张`**），结算时确定性换算为 `nano_usd = round(usd * 1e9)`。
2. **全量标准变量表（与 New API `billingexpr` v1 完全对齐）**：
   - 输入侧变量：
     - `len`：完整输入上下文总长度（仅用于阶梯判断如 `len > 200000`，不直接乘单价；OpenAI/Gemini 为 `prompt_tokens`，Claude 为 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`）。
     - `p`：基础未单独拆价的输入 Token。
     - `cr`：缓存命中读取 Token（Cache Read）。
     - `cc`：标准缓存创建写入 Token（Claude `5m` / Gemini / OpenAI 默认缓存写入）。
     - `cc1h`：Claude `1h` 扩展 TTL 缓存写入 Token（官方 `2.0x` 倍率，见 [Claude Prompt Caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)）。
     - `cc12h`：OpenAI 扩展缓存写入 Token。
     - `img`：图像输入 Token（如 `gpt-image-2` 的 `input_tokens_details.image_tokens`）。
     - `img_cr`：图像缓存读取 Token。
     - `ai`：音频输入 Token。
   - 输出侧变量：
     - `c`：基础输出 Token（含推理/思考 `reasoning_tokens`；对于 `decision`/`embedding`/`rerank` 恒为 `0`）。
     - `img_o`：图像生成输出 Token。
     - `ao`：音频输出 Token。
   - 非 Token 变量：
     - `image_count`：本次实际生成图像张数（`1..128`，非图像请求为 `0`）。
3. **内置安全纯函数**：
   - `tier(name, costExpr)`：标记命中的价格阶梯名称（写入审计追踪 `matched_tier`）并返回该分支基础美元成本。
   - `fixed(amount)`：声明按次/按张固定费用（编译期 AST 检查禁止将 `fixed(...)` 与 Token 变量相乘，仅允许独立相加或乘以 `image_count` / 请求系数）。
   - `param(gjsonPath)` / `header(key)` / `has(str, sub)`：读取请求标准化 JSON 参数（如 `param("service_tier") == "fast"`、`param("quality") == "high"`）。
   - `hour(tz)` / `minute(tz)` / `weekday(tz)` / `month(tz)` / `day(tz)`：时段分时折扣/加价函数，空参数默认锚定 `Asia/Shanghai` 北京时区（对齐 `AGENTS.md` 自然日规范）。
   - `max` / `min` / `abs` / `ceil` / `floor`：标准数学函数。
4. **AST 静态内省与跨协议 Usage 归一化（核心防漏计/防重计机制）**：
   - 编译表达式时，`ast_introspect.go` 遍历 AST 生成 `ReferencedVars` 位图，记录表达式是否显式引用了 `cr`、`cc`、`cc1h`、`cc12h`、`img`、`img_cr`、`ai`、`img_o`、`ao`。
   - **包含式协议（OpenAI / Responses / Gemini）**：上游 `prompt_tokens` 已包含缓存命中与多模态子项。归一化器从 `p` 中扣减且仅扣减**表达式已显式引用**的子变量：`p = max(0, prompt_tokens - used(cr) - used(img) - used(img_cr) - used(ai))`，同理 `c = max(0, completion_tokens - used(img_o) - used(ao))`。若表达式未写 `cr`，则缓存 Token 自动留在 `p` 中按普通输入计费，不会漏计；若写了 `cr * 0.25`，则自动从 `p` 扣除，不会重计。
   - **排他式协议（Anthropic Claude）**：上游 `input_tokens` **不包含** `cache_read_input_tokens` 与 `cache_creation_input_tokens`。归一化器将**表达式未显式引用**的缓存分类自动并回 `p`：`p = input_tokens + unused(cr) + unused(cc_5m) + unused(cc_1h)`，彻底杜绝未写 `cc1h` 导致的 `1h` 缓存免单漏洞！

### 5.2 标准计费表达式示例模板（覆盖全部五类模型）

```text
# 1. Claude Sonnet/Opus 阶梯上下文 + 5m/1h 缓存全特性计费
v1:(len > 200000 ? tier("gt_200k", p*6 + cr*0.6 + cc*7.5 + cc1h*12 + c*22.5) : tier("base", p*3 + cr*0.3 + cc*3.75 + cc1h*6 + c*15))

# 2. OpenAI Responses / Chat 含缓存与快速档位溢价规则
v1:tier("default", p*2.5 + cr*0.25 + c*10) ||| (param("service_tier") == "fast" ? 2.0 : 1.0)

# 3. OpenAI 图像模型（文本输入 + 图像输入 + 图像输出 Token 混合，或按张固定计费）
v1:tier("token_image", p*5 + img*10 + img_o*40)
v1:tier("per_image", (param("quality") == "high" ? fixed(0.08) : fixed(0.04)) * image_count)

# 4. Google / OpenAI 判别式决策模型（零输出 Token，纯输入计费）
v1:tier("system_one", p*0.10 + img*0.10)

# 5. 嵌入与重排模型（纯输入全量候选集计费）
v1:tier("embedding", p*0.13)
v1:tier("rerank", p*0.05)
```

### 5.3 钱包配额、分组倍率与双阶段结算数据库设计

新增扩展迁移 `migrations/extensions/000016_llm_billingexpr_and_wallets.sql`（严格补齐 `inklore_runtime` / `inklore_retention` 权限，修复 `llm_usage_records` 对 Anthropic 排他式缓存的约束冲突）：

```sql
-- +migrate Up
BEGIN;

-- 1. 计费用户分组表（对标 New API GroupRatio 与预扣系数）
CREATE TABLE llm_billing_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() CHECK (substring(id::text,15,1)='4'),
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  code varchar(64) NOT NULL CHECK (length(btrim(code)) > 0),
  name varchar(128) NOT NULL CHECK (length(btrim(name)) > 0),
  group_ratio numeric(12,6) NOT NULL CHECK (group_ratio >= 0),
  pre_consume_multiplier numeric(12,6) NOT NULL DEFAULT 1.000000 CHECK (pre_consume_multiplier >= 1.0),
  is_default boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX idx_llm_billing_groups_single_default ON llm_billing_groups (tenant_id) WHERE is_default;

-- 2. 用户钱包配额表（BIGINT 纳美元，严格非负约束）
CREATE TABLE llm_user_wallets (
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  user_id uuid NOT NULL REFERENCES platform_users(id),
  group_code varchar(64) NOT NULL,
  balance_nano_usd bigint NOT NULL DEFAULT 0 CHECK (balance_nano_usd >= 0),
  total_recharged_nano_usd bigint NOT NULL DEFAULT 0 CHECK (total_recharged_nano_usd >= 0),
  total_consumed_nano_usd bigint NOT NULL DEFAULT 0 CHECK (total_consumed_nano_usd >= 0),
  status varchar(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, group_code) REFERENCES llm_billing_groups(tenant_id, code)
);

-- 3. 钱包不可变双式流水表（INSERT-only）
CREATE TABLE llm_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() CHECK (substring(id::text,15,1)='4'),
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  user_id uuid NOT NULL REFERENCES platform_users(id),
  tx_kind varchar(32) NOT NULL CHECK (tx_kind IN ('recharge', 'admin_adjust', 'pre_consume_hold', 'settle_refund', 'settle_extra_debit', 'release_hold')),
  amount_nano_usd bigint NOT NULL,
  balance_after_nano_usd bigint NOT NULL CHECK (balance_after_nano_usd >= 0),
  reference_id uuid,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_llm_wallet_tx_cursor ON llm_wallet_transactions (tenant_id, user_id, created_at DESC, id DESC);

-- 4. 租户预算表补充显式 USD->CNY 汇率字段（零隐式硬编码回退）
ALTER TABLE llm_budgets
  ADD COLUMN IF NOT EXISTS usd_to_cny_rate numeric(12,6) NOT NULL DEFAULT 7.200000 CHECK (usd_to_cny_rate > 0);

-- 5. 升级真实定价表 llm_pricing_revisions 为 billingexpr v1（保留不可变版本语义）
ALTER TABLE llm_pricing_revisions
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_currency_check,
  ADD CONSTRAINT llm_pricing_revisions_currency_check CHECK (currency IN ('USD', 'CNY')),
  ADD COLUMN IF NOT EXISTS expr_source text,
  ADD COLUMN IF NOT EXISTS compiled_ast_hash char(64);

-- 存量 CNY micros/1M 价格确定性迁移为 v1:tier("default", ...) 表达式（历史行在迁移期以 owner 权限回填）
UPDATE llm_pricing_revisions r
SET expr_source = 'v1:tier("default", p * '
      || trim_scale(round((r.input_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ' + cr * '
      || trim_scale(round((r.cache_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ' + c * '
      || trim_scale(round((r.output_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ')',
    compiled_ast_hash = encode(sha256(('migrated:' || r.id::text)::bytea), 'hex')
FROM llm_budgets b
WHERE r.tenant_id = b.tenant_id
  AND r.expr_source IS NULL;

-- 无 llm_budgets 记录的孤立租户兜底按 1:1 标记或显式 USD 转换，确保 NOT NULL
UPDATE llm_pricing_revisions
SET expr_source = 'v1:tier("default", p * ' || trim_scale(input_micros_per_million::numeric / 1000000.0)
      || ' + cr * ' || trim_scale(cache_micros_per_million::numeric / 1000000.0)
      || ' + c * ' || trim_scale(output_micros_per_million::numeric / 1000000.0) || ')',
    compiled_ast_hash = encode(sha256(('migrated:' || id::text)::bytea), 'hex')
WHERE expr_source IS NULL;

ALTER TABLE llm_pricing_revisions
  ALTER COLUMN expr_source SET NOT NULL,
  ALTER COLUMN compiled_ast_hash SET NOT NULL,
  ADD CONSTRAINT llm_pricing_revisions_expr_v1_check CHECK (expr_source LIKE 'v1:%');

-- 6. 扩展真实预扣表 llm_reservations（承载双阶段快照与用户钱包预扣，不另建平行表）
ALTER TABLE llm_reservations
  ADD COLUMN IF NOT EXISTS actor_user_id uuid REFERENCES platform_users(id),
  ADD COLUMN IF NOT EXISTS billing_group_code varchar(64),
  ADD COLUMN IF NOT EXISTS frozen_expr_source text,
  ADD COLUMN IF NOT EXISTS frozen_group_ratio numeric(12,6),
  ADD COLUMN IF NOT EXISTS frozen_usd_to_cny_rate numeric(12,6),
  ADD COLUMN IF NOT EXISTS reserved_nano_usd bigint NOT NULL DEFAULT 0 CHECK (reserved_nano_usd >= 0),
  ADD COLUMN IF NOT EXISTS settled_nano_usd bigint;

-- 7. 升级真实用量账本 llm_usage_records：修复 Anthropic 排他式缓存 CHECK 冲突并增加多模态/缓存明细与审计追踪
ALTER TABLE llm_usage_records
  DROP CONSTRAINT IF EXISTS llm_usage_records_currency_check,
  ADD CONSTRAINT llm_usage_records_currency_check CHECK (currency IN ('USD', 'CNY')),
  DROP CONSTRAINT IF EXISTS llm_usage_records_cached_input_tokens_check,
  ADD COLUMN IF NOT EXISTS cache_creation_5m_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_creation_5m_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cache_creation_1h_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_creation_1h_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cost_nano_usd bigint NOT NULL DEFAULT 0 CHECK (cost_nano_usd >= 0),
  ADD COLUMN IF NOT EXISTS billing_trace jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(billing_trace) = 'object');

-- 8. 显式数据库角色权限（遵循 000009_permissions.sql 红线）
GRANT SELECT, INSERT, UPDATE ON llm_billing_groups, llm_user_wallets TO inklore_runtime;
REVOKE DELETE ON llm_billing_groups, llm_user_wallets FROM inklore_runtime;
GRANT SELECT, INSERT ON llm_wallet_transactions TO inklore_runtime;
REVOKE UPDATE, DELETE ON llm_wallet_transactions FROM inklore_runtime;
GRANT SELECT, DELETE ON llm_billing_groups, llm_user_wallets, llm_wallet_transactions TO inklore_retention;

COMMIT;
```

### 5.4 双阶段预扣与实测结算状态机及运维 MCP 同步

1. **Phase 1 — 预扣冻结（Pre-Consume）**：
   - 输入：`estimated_input_tokens`、`requested_output_tokens`（对 `decision`/`embedding`/`rerank` 为 `0`）、预估 `image_count`、当前生效 `llm_pricing_revisions.expr_source`、用户所属 `llm_billing_groups` 与租户 `usd_to_cny_rate`。
   - 计算：`hold_nano_usd = ceil(EvalExpr(estimated_vars) * GroupRatio * PreConsumeMultiplier)`，`hold_micros = ceil(hold_nano_usd * usd_to_cny_rate / 1000)`。
   - 在同一数据库事务（`SELECT ... FOR UPDATE` 锁用户钱包行 `llm_user_wallets` 与租户北京时间自然日预算 `llm_budget_days`）中校验钱包余额 `>= hold_nano_usd` 且未超租户/任务策略日度限额；扣减 `balance_nano_usd`、增加 `llm_budget_days.reserved_micros`，写入 `pre_consume_hold` 流水与 `llm_reservations`（冻结当时的 `frozen_expr_source`、`frozen_group_ratio` 与 `frozen_usd_to_cny_rate`，确保请求执行期间后台调价或改汇率不影响在途请求）。
2. **Phase 2 — 实测结算（Settle）或失败释放（Release）**：
   - 若上游调用在产出任何有效载荷前失败（或租约超时未派发被 `RecoverReservations` 回收）：全额释放 `reserved_nano_usd` 与 `reserved_micros`（写入 `release_hold` 流水，`llm_reservations.status` 置为 `'released'`）。
   - 若上游成功返回：强制校验上游 `usage` 完整性（缺失则触发 `llm.usage_missing` 告警并拒绝静默零计费，纯按张 `fixed(...) * image_count` 图像模型除外）；用冻结的 `frozen_expr_source`、`frozen_group_ratio` 与 `frozen_usd_to_cny_rate` 对实测归一化变量求值得到 `actual_nano_usd` 与 `actual_micros`。
   - 多退少补：若 `actual < reserved`，退还差额（`settle_refund`）；若 `actual > reserved`，扣减差额（钱包不足时扣至 `0` 并记录欠费告警事件，不阻塞已完成的响应落盘）；将 `{matched_tier, raw_usage, normalized_vars, request_multiplier, group_ratio, usd_to_cny_rate, base_nano_usd, final_nano_usd, cost_micros, image_count}` 完整写入 `llm_usage_records.billing_trace` 与 `cost_nano_usd` / `cost_micros`。
3. **运维 MCP 同步（`internal/opsmcp/server.go`）**：
   - `resourcePaths` 新增：`llm_billing_groups` -> `/v1/llm/billing-groups`、`llm_wallets` -> `/v1/llm/wallets`。
   - `admin_action` 新增：`pricing_preview` -> `POST /v1/llm/pricing/preview`（表达式编译校验 + AST 变量分析 + 模拟报文试算）、`wallet_adjust` -> `POST /v1/llm/wallets/{user_id}/adjust`。
   - 同步更新 `internal/opsmcp/http_transport_test.go` 与 `cmd/inklore-ops-mcp`（遵循 `AGENTS.md` 路由强同步规则）。

## 6. 第五步重构：管理端与创作端全链路零回退对齐及端到端验收

### 6.1 管理端（`frontend/apps/admin`）重构规格

1. **彻底清除前端隐式猜测与环境变量**：
   - 物理删除 `frontend/apps/admin/src/utils/modelCapabilities.ts` 中的 `resolveModelClassification`（按名称猜类型）、`supportsVision`（按 `vision|vl|gemini|gpt-5|claude-` 强开视觉）及自动塞入 `tools`/`structured` 的逻辑。
   - 重构 `frontend/apps/admin/src/utils/protocolPresets.ts`：删除全部 `import.meta.env.VITE_DEFAULT_*_BASE_URL` 读取、删除未匹配回退 `"openai"`、删除 `inferVendorFromModelName` 与静默后台创建供应商的 `ensureVendorProvider`。
2. **模型配置与三元 Token 联动表单（`ModelTokenFields.tsx` & `ModelConfigRoute.tsx`）**：
   - 实时三栏联动展示：**上下文窗口 (`context_window`)**、**最大输出 (`max_output_tokens`)**、只读实时计算的 **最大输入 (`max_input_tokens = context_window - max_output_tokens`)**；当 `max_input_tokens <= 0` 或 `chat` 模型 `max_output_tokens < 1` 时表单直接标红阻断提交。
   - 显式独立 **支持视觉输入 (`vision`)** 开关（可配置于 `chat` / `image` / `decision` / `embedding`；`rerank` 禁用），直接读写 `capabilities` 中的 `"vision"` 项。
   - 按 `model_type` 动态渲染专有配置面板：
     - `image`：`image_api_mode`（`openai_images | responses_tool | gemini_content | gemini_predict`）。
     - `decision`：展示零输出判别式提示与支持的协议校验（仅允许绑定 `openai` `/v1/decisions` 或 `gemini` `/v1beta/decisions` 供应商）。
     - `embedding`：`embedding_dimensions`（`64..8192` 数值输入 + 常用 `256/512/1024/1536/3072` 快捷填入）+ `supports_task_type` / `requires_l2_norm` 显式开关。
     - `rerank`：`rerank_wire_format`（`cohere_v2 | openai_v1 | voyage_v1`）。
3. **渠道弹窗显式批量注册向导（`ChannelModal.tsx`）**：
   - 删除 `inferModelRegistration`（硬编码 `8192/128000/1536`）与吞掉错误的静默 `createLlmModel` 循环。
   - 拉取上游 `/v1/llm/upstream-models` 后，对于尚未在本地目录注册的模型，弹出 **显式批量导入确认表格**：管理员逐行或批量显式指定 `model_type`、`context_window`、`max_output_tokens`、`vision` 开关、嵌入维度及初始计费表达式模板，全部校验通过后调用原子批量接口入库，任何一行校验失败均精确高亮展示错误详情。
4. **New API 表达式计费工作室与钱包分组面板（`BillingRulesPanel.tsx` & `WalletsAndGroupsPanel.tsx`）**：
   - 提供 `billingexpr` v1 语法高亮编辑器、五类模型官方一键模板库（阶梯上下文、5m/1h 缓存、按张图像、零输出决策、重排）及 **实时试算器（Dry-Run Preview）**：输入测试 Token / 缓存 / 张数 / 请求参数，实时调用 `POST /v1/llm/pricing/preview` 展示 AST 识别变量、归一化后各分量（`p`, `cr`, `cc`, `cc1h`, `img`, `c`, `image_count`）、命中的 `matched_tier` 与最终扣费美元/纳美元。
   - 新增计费分组（`GroupRatio`、`PreConsumeMultiplier`）与租户成员钱包余额充值/流水审计视图。
5. **Agent 任务策略（`AgentTaskPolicies.tsx`）**：
   - 移除 `max_output_tokens <= 16384` 硬编码上限，动态绑定当前所选主模型/候选模型的 `max_output_tokens` 上限进行校验。

### 6.2 创作端（`frontend/apps/creator`）重构规格

1. **彻底移除假默认模型与跨类型顶替（`modelSpecs.ts` & `ModelCapabilityCascade.tsx`）**：
   - 删除空列表时伪造的 `{ id: "default", label: "默认推理模型" }`，删除无 `chat` 模型时拿非 `chat` 模型顶替的回退分支，删除选中模型失效时静默切回 `specs[0]` 的暗改行为。
   - 当租户未配置任何可用 `chat` 模型时，工作台明确展示阻断提示态并禁用发送按钮；当用户历史选中的模型被下架时，明确提示重新选择可用模型。
2. **视觉上传门禁与三元规格透传（`creator_policy.go`、`AgentWorkbench.tsx`、`useAgentRun.ts`）**：
   - 后端 `creatorModelProjection` 精确投射 `context_window`、`max_output_tokens`、`max_input_tokens`、`supports_vision`、`supported_thinking_efforts`。
   - 创作端输入框传图/粘贴图片按钮严格绑定 `selectedModel.supportsVision`：不支持视觉的模型直接禁用图片附件入口并展示悬浮说明；若用户先添加图片附件再切换到无 `vision` 能力的模型，发送按钮即时阻断并提示移除图片或切换支持视觉的模型。
3. **钱包配额与单次运行计费透明化**：
   - 在工作台顶栏/设置弹窗展示当前创作者钱包可用余额、所属分组倍率及最近一次 Agent 运行的实测计费回执（命中的 `matched_tier` 与消耗明细）。

## 7. 五步实施顺序、文件变更清单与全量验收判据

### 7.1 严格递进实施顺序（每步独立可编译、可回滚）

1. **Step 1（数据与契约基座）**：修复并落地 `000015_llm_single_standard_catalog.sql`（保留已提交的 `000013`/`000014`）-> 更新 `docs/system-design/api/llm*.json`、`agent-policy-schemas.json`、`errors/llm-1.json`、`internal/platform/errors/catalog.go` 与双语 i18n -> 运行 `node scripts/codegen.mjs` -> 物理删除 `internal/llm/routing/`、`provider_registry_repository.go`、`provider_admin_service.go` 及 `Record` 平行结构，迁移 `llm_metrics.go` -> `internal/app/domains.go` 接入 `NewInputValidator` -> 修复 `catalog.go` 时钟偏差与静默默认值。
2. **Step 2（核心规格与协议主干）**：扩展 `ChatMessage.ContentBlocks` 与 `GatewayRuntime.PlanForModel` -> 统一 `GatewayRuntime` 执行主干并废除 `validation.go` / `model_execution_gateway.go` 退化分支 -> 落地多模态结构化分词器与 `(context_window, max_output_tokens, max_input_tokens)` 硬校验 -> 落地全模态 `vision` 门禁 -> 净化 OpenAI / Responses / Anthropic / Gemini (`interactions` `steps[]`) 适配器及渠道探针。
3. **Step 3（四类专有模型落地）**：按官方规范重写 `image_adapters.go`、`decision_adapters.go`（Gemini `/v1beta/decisions` + OpenAI `/v1/decisions` + TypeSafe `/v1/systemone`）、`embedding` 适配器（含 `64..8192` 维与 L2 归一化及 `pgvector` 维度一致性断言）、从零实现 `rerank` 适配器（`cohere_v2` / `openai_v1` / `voyage_v1`），并全部接入 `GatewayRuntime`。
4. **Step 4（New API 表达式计费与钱包）**：引入 `github.com/expr-lang/expr` 实现 `internal/llm/billingexpr` 引擎与 AST 归一化单元测试 -> 落地 `000016_llm_billingexpr_and_wallets.sql` -> 切换 `GatewayRuntime` + `Budget` 基于 `llm_reservations` / `llm_usage_records` / `llm_user_wallets` 的双阶段预扣/结算状态机 -> 暴露定价试算与钱包分组 API -> 同步 `internal/opsmcp/server.go` 与契约重生成。
5. **Step 5（管理端与创作端对齐 + 全链路验收）**：净化并重构 `frontend/apps/admin` 与 `frontend/apps/creator` -> 补齐 `zh-CN.ts` / `en-US.ts` 双语词条 -> 执行全套静态、单元、集成与浏览器端到端验收。

### 7.2 自动化验收命令矩阵（全部通过方可交付）

```powershell
# 1. OpenAPI 契约重生成与错误码一致性校验
node scripts/codegen.mjs
node scripts/check-platform-contracts.mjs

# 2. 工程治理与笔记链接校验
node scripts/agent-notes.mjs check

# 3. Go 格式化、全包编译、静态分析、i18n 双语对齐、架构可达性（确保零死包残留）与前端生产构建
pwsh scripts/check.ps1 -Reachability -IncludeFrontend

# 4. 后端全量单元与协议/计费引擎测试（含 AST 跨协议缓存归一化、Token 越界、无视觉传图 422、四类专有模型报文黄金测试）
go test -race ./internal/llm/... ./internal/agent/... ./internal/app/... ./internal/opsmcp/...
```

## 8. 并行子代理（Subagent）执行编排方案

### 8.1 并行边界与核心原则（避免合并冲突与契约漂移）

- **唯一文件负责人原则**：同一批（Wave）内并行的子代理**严禁修改同一文件或共享生成产物**。
- **契约先行锁（Contract-First Lock）**：所有依赖 OpenAPI 生成类型（`internal/platform/contracts/`、`frontend/packages/contracts/`）和 `billingexpr` / `domain` 核心接口的并行任务，必须等待前置契约/领域接口冻结并由协调者统一运行 `node scripts/codegen.mjs` 后再启动，避免多个子代理并发触发 `codegen` 互相覆盖。
- **工作区模式**：仅在修改完全不相交的目录时并行使用 `Workspace: 'inherit'`（或在独立分支后由协调者合并验证）；建议同仓 `inherit` 配合严格文件互斥表 + 每 Wave 结束由主代理跑统一编译门禁，零合并成本且发现类型失配最快。

### 8.2 五波次（5-Wave）DAG 并行编排拓扑

```text
Wave 1 (契约与数据基座 · 4 路并行 -> 统一 codegen & check-platform-contracts)
  ├── Agent A1 [DB Migration]: 修复 000015 + 编写 000016 (表结构 + 权限)
  ├── Agent A2 [OpenAPI & Errors]: llm*.json + agent-policy-schemas.json + errors/llm-1.json + platform/errors/catalog.go
  ├── Agent A3 [Dead Code & Metrics]: 删除 routing/ + provider_registry_repository + provider_admin_service + 迁移 llm_metrics.go
  └── Agent A4 [BillingExpr Core]: go.mod 引入 expr-lang/expr + 实现纯函数包 internal/llm/billingexpr/* 与单测
        │
        ▼ [Gate 1: 主代理运行 node scripts/codegen.mjs + check-platform-contracts.mjs + go build ./internal/llm/billingexpr/...]

Wave 2 (领域契约、Catalog 净化与适配准备 · 3 路并行 -> 编译门禁)
  ├── Agent B1 [Catalog & App Wiring]: 净化 application/catalog.go + infrastructure/catalog.go + domains.go 接入 NewInputValidator + creator_policy.go
  ├── Agent B2 [Domain Types & Tokenizer]: domain/types.go (ContentBlocks/接口) + 多模态结构化分词器 + domain/catalog.go 去 Record
  └── Agent B3 [Budget & Wallet Store]: infrastructure/budget.go + application/budget.go (对接 billingexpr + llm_user_wallets + llm_reservations)
        │
        ▼ [Gate 2: 主代理运行 go build ./... && go vet ./...]

Wave 3 (网关主干 & 四类专有模型协议实现 · 5 路严格按文件拆分并行 -> 单测门禁)
  ├── Agent C1 [Runtime Backbone]: application/gateway_runtime.go + application/gateway_service.go + infrastructure/gateway_runtime.go + application/validation.go + adapters/model_execution_gateway.go
  ├── Agent C2 [Chat Adapters]: protocol_adapters.go + chat.go + anthropic_adapters.go + gemini_adapters.go + responses_adapters.go + upstream_models.go + channel_test_probe.go
  ├── Agent C3 [Image & Decision]: image_adapters.go + decision_adapters.go (+ 黄金报文单测)
  ├── Agent C4 [Embedding & Rerank]: infrastructure/embedding_adapters.go + infrastructure/rerank_adapters.go (从 provider_router.go 拆出并实现 Rerank)
  └── Agent C5 [HTTP & OpsMCP]: transport/http/handler.go (定价试算/钱包/批量导入/直连路由) + internal/opsmcp/server.go + http_transport_test.go
        │
        ▼ [Gate 3: 主代理运行 pwsh scripts/check.ps1 -Reachability && go test -race ./internal/llm/... ./internal/app/... ./internal/opsmcp/...]

Wave 4 (管理端与创作端前端双线并行 + i18n 汇合 · 2+1 路)
  ├── Agent D1 [Admin Console]: frontend/apps/admin/src/ (删除猜测与 VITE_DEFAULT_*、ModelTokenFields、ChannelModal 批量向导、BillingRulesPanel + 钱包分组、AgentTaskPolicies)
  ├── Agent D2 [Creator Studio]: frontend/apps/creator/src/ (移除假默认模型、视觉附件门禁、钱包余额与计费回执展示)
  └── (i18n 汇合收口): 统一合并更新 frontend/packages/i18n/src/locales/{zh-CN,en-US}.ts（避免 D1/D2 并发写同一 locale 文件发生冲突）
        │
        ▼ [Gate 4: 主代理运行 pwsh scripts/check.ps1 -Reachability -IncludeFrontend]

Wave 5 (全链路集成测试与浏览器 E2E 验收 · 2 路并行)
  ├── Agent E1 [Go Integration]: 补齐并运行网关集成测试（跨协议 AST 缓存、Token 越界、无视觉 422、四类专有模型、双阶段预扣/退款/超时回收）
  └── Agent E2 [Playwright E2E]: 验证 Admin 渠道批量注册/表达式试算/钱包调整 与 Creator 视觉阻断/运行扣费闭环
```

### 8.3 关键防冲突护栏

1. **禁止多代理并发改共享大文件**：`provider_router.go` 当前混杂了 Chat、Embeddings 与 Legacy Pool，Wave 3 中由 `Agent C2` 仅保留/净化主路由骨架，`Agent C4` 将 Embedding 与 Rerank 拆分为独立的 `embedding_adapters.go` 与 `rerank_adapters.go`，与 `C2` 零文件重叠。
2. **i18n 与生成代码单写者收口**：`zh-CN.ts` / `en-US.ts`、`.codegen/`、`internal/platform/contracts/`、`frontend/packages/contracts/src/generated/` 始终由指定单写者或 Gate 步骤统一生成/合并，确保 `i18ncheck` 与 `codegen` 幂等。
3. **测试与契约随波次即时闭合**：每个 Wave 结束不留编译错误；Wave 1–3 完成后才放开 Wave 4 前端联调，防止前端对着漂移的 DTO 返工。
