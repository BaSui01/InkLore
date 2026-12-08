# InkLore 项目工程规则

本仓库是面向小说作者的模块化单体，包含 Go API / Worker、Creator Studio 与 Admin Console。当前实现以源码、实际装配和可复现行为为依据；历史设计提供背景。

## 开发依据

- 沿真实路由、调用链、数据流和消费方定位问题。接口声明、生成代码、编译通过或旧任务完成记录不能证明业务闭环。
- 历史阶段名称、固定实施顺序、设计哈希和旧任务编号不约束当前开发。Milestone 描述交付结果，不定义永久架构。
- 按实际职责和依赖演进模块。现有 content、outline、worldview、inspiration、compliance、agent、llm 是当前布局，不是必须永久维持的数量。
- 最小有效修改，复用现有服务、组件和工具；只有真实依赖边界或可替换需求才引入 Port、Adapter、Factory，不为目录齐全创建空层。

## 必须保持的边界

- 正文和章节版本由 content 管理，设定与事实账本由 worldview 管理。Agent、灵感与质检产物经作者确认和领域用例采纳，不能绕过授权改事实。
- platform 不反向依赖业务域；业务域不直接导入其他域的 infrastructure 或访问其私有表。跨域协作通过明确用例边界装配，保持依赖无环。
- Gin 留在传输层和组合根。复用响应、错误、日志、请求解析和身份机制；校验集中在外部输入和权限边界。契约校验未接线时按缺陷记录，不能以声明存在代替生效。
- 保持 tenant / owner 授权、事务、revision / CAS、幂等、Run 策略与工具版本快照、租约 fencing、审批和结果未知时的防重复调用措施。
- 已应用迁移不改路径身份、版本、内容和校验和；结构变化追加迁移。现有迁移流目录名、持久化值和缓存键有真实消费者时保持兼容。
- 密钥可经数据库加密 Secret Store（AES-256-GCM）或受控部署绑定注入，不明文入库、输出日志或返回前端。诊断信息脱敏，不记录认证头、Cookie、密钥或用户正文。
- 禁止在环境变量（`.env` / `.env.example` / `os.Getenv`）中配置任何 LLM 模型、供应商、渠道、端点、嵌入模型或写作/摘要兜底模型；所有 LLM 供应商、模型、渠道、端点白名单、嵌入配置与任务模型策略均只能在管理端数据库维护，禁止保留环境变量回退。
- LLM 协议仅支持 `openai`、`anthropic`、`gemini`、`typesafe`（仅用于判别式决策模型 `/v1/systemone`）及内部传输模式 `responses`、`interactions`；禁止使用或回退 `ollama`、`deepseek` 协议、`gemini_openai`、`openai_decisions`、`openai_image`、`gemini_decisions` 及旧名 `openai_responses`、`gemini_interactions`。
- API 兼容变更、破坏性数据操作、生产配置与部署须符合任务授权。内部重命名不能改变对外错误码、路由、请求响应或持久化语义。
- 凡新增、修改或删除后端运维/管理端路由（`/v1/platform/*`、`/v1/llm/*`、`/v1/agents/*`、`/v1/auth/*`），须同步更新运维 MCP 服务（`internal/opsmcp` 与 `cmd/inklore-ops-mcp`）的工具定义与路由映射。

## 前后端实现

- Creator 与 Admin 保持独立应用和权限范围。默认端口为 3000 / 3001，API 默认 8080；实际地址以配置为准。
- 业务数据、生成结果和进度来自真实 API；禁止假数据、伪成功、吞错和隐式回退掩盖故障。界面保留未保存输入并显示可恢复错误。
- 复用 i18n、图标和组件，不另建重复 UI、日志或错误体系。
- 生成与 Run 事件使用现有 SSE，低频系统通知使用现有 WebSocket；断开、取消、失败、重放和持久任务终态分别处理。
- 时间使用 TIMESTAMPTZ 存储，业务自然日通过 timeutil 显式转换为北京时间。
- 源码大小护栏保持 500KiB；按职责拆分，不以堆砌抽象满足指标。

## 验证与交付

- 按影响面运行构建、静态检查和行为验证。风险明确的业务或安全修复可增加针对性测试；不全面禁止测试，不为机械修改堆砌测试或强制覆盖率。
- 使用现有 Makefile / scripts 命令。Go 修改检查 build / vet / gofmt / archguard；前端修改检查类型与双端构建；API / DB / Worker 改动核对真实结果和失败边界。
- 失败如实记录并定位，缺少环境或凭据时标注 NOT_VERIFIED。构建通过不能标为业务验收通过。
- 可基于最新 dev 直接推送或使用独立分支提交 PR 到 dev；private 走独立发布 PR。遵守分支保护、人工审查和用户授权，不强推或擅自合并。

## 文档与协作

- [docs](docs/README.md) 保存面向开发者、维护者和用户的长期说明；[architecture](docs/architecture.md) 描述当前真实装配和已知限制。
- [GitHub Issues](https://github.com/BaSui01/InkLore/issues) / [Milestones](https://github.com/BaSui01/InkLore/milestones) 承载任务目标与状态。复用已有任务，不强制新建 INK 编号，不在 backlog、Wiki 或笔记复制状态看板。
- [.agents/notes](.agents/notes/README.md) 保存研究、实现取舍、故障和历史。仅记录值得复用的内容，纯机械修改无需新笔记。
- 历史 ADR 的 Accepted 表示当时的决策，不意味着永久正确。长期选择变化记录原因和替代范围，局部实现不强制先写 ADR。
- 历史归档封印继续保护证据；当前设计、API 和新迁移按正常 PR 流程演进。
- 项目技能按需使用；仅在独立且有收益的工作上并行，明确唯一文件负责人。未获授权的高风险操作才需提问，常规实现不重复审批。
