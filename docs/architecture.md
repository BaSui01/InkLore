# 当前架构与能力边界

历史基线来自 dev 提交 `60279c40f5c81982c69d035c0c886931d22334cd`。当前 Agent 执行和验证边界见下文。
旧逐任务记录已归档至 [历史实施记录](../.agents/notes/reference/implementation/architecture-history.md)。

## 实际装配

| 层次 | 入口 | 当前职责 |
| --- | --- | --- |
| 进程与组合根 | cmd/server、internal/app | 配置、HTTP、领域装配、Worker 生命周期 |
| 技术基座 | internal/platform | 身份、事务、幂等、作业、文件、事件和日志 |
| 创作领域 | internal/content、outline、worldview | 作品与章节、大纲、设定和事实账本 |
| 创作辅助 | internal/inspiration、compliance | 拆书、建议、扫描和审阅 |
| 持久 Agent | internal/agent/application/scheduler.go | PostgreSQL Run/Node/Job、TAO、工具和产物 |
| 模型调用 | internal/llm、internal/app/adapters | 目录、租户渠道解析、Provider 和生成 |
| 双端界面 | frontend/apps/creator、frontend/apps/admin | 作者与管理台，共享 contracts/transport/UI |

模块化单体和领域边界是当前实现。调整依据职责、调用关系与维护成本，不要求固定领域数量或空目录。

## 已实现部分与缺口

| 能力 | 源码判断 | 边界 |
| --- | --- | --- |
| 作品、章节、大纲、角色与设定 | 存在真实路由、服务和存储 | 均已通过真实领域用例与 CAS 修订控制装配 |
| Run、作业租约与 Outbox | 存在持久调度、审批与事件循环 | `Outbox.Run` 与灵感拆书后台 Worker 已装配运行 |
| Provider、租户渠道与计费 | `GatewayRuntime` 已统一主干 | 全模态调用已接入模型策略、预算/钱包预扣与结算账本 |
| 版本、CAS 与章节确认 | 存在领域实现 | 章节确认、审批消费与世界观事实变更严格受来源修订与摘要校验 |
| 导入导出与平台文件 | Content 已装配 Files 与 Reviews | 支持分片断点续传、审核门禁与失败状态显式持久化 |
| 请求 Schema | 保留强类型 DTO 与启动路由检查 | 运行时由各域强类型 DTO 与 `httpguard` 严格校验，禁用隐式回退 |

重点证据：[组合根](../internal/app/domains.go)、[调度器](../internal/agent/application/scheduler.go)、[上下文适配](../internal/app/adapters/domain_services.go)、[Schema 注册表](../internal/platform/requestschema/registry.go)、[Content 任务](../internal/content/application/jobs.go)、[前端 SDK](../frontend/packages/transport/src/api/sdk.ts)。

完整能力矩阵、调用链和 Issue 映射见 [源码审计](../.agents/notes/reference/audits/2026-11-03-source-baseline.md)。
以上是源码结论，未将历史记录或本次静态检查当成真实模型、数据库和浏览器业务验收。

## Agent 运行边界

[调度器](../internal/agent/application/scheduler.go) 按 Run 共享 4 个执行名额。主节点与委派节点使用同一执行循环，每个节点最多 15 步、每轮最多 8 个工具请求。第 5、10 步后提示重估剩余工作，最后一步只允许总结。独立工具节点直接解析绑定，输入缺失时失败。工作流依赖失败会向下游传播。

[模型网关](../internal/llm/application/chat_routes.go) 以冻结策略限制备选模型。模型元数据 `agent_route_class` 可设为 `fast` 或 `reasoning`，`agent_data_boundary` 用于约束可互换的模型。服务端按实际尝试预留及结算费用。只有尚未产生输出且收到明确可重试响应时才可重发 Agent 模型请求。

[控制面](../internal/agent/application/scheduler_dispatch.go) 在写操作前保存执行票据，审批恢复沿用冻结参数。删除、外部写入和标记为强制审批的工具需要人工确认。模型只能处理剩余受控操作。显式取消通过提交后的数据库通知传递，断开 SSE 只结束订阅。部署时需按[本地与部署配置](local-environment.md)绑定 MCP 服务和凭证。

`draft.delta` 和 `draft.closed` 标记单次生成的临时候选。只有 `text.delta` 和最终产物表示已提交文本。质量标记按产物哈希核对，未通过复核的改写显示为待复核。模型只能在同一作者、作品和活动节点的范围内分页读取大型工具结果。审计视图按游标列出事件，显示费用、审批主体、执行摘要和产物来源数量。

[Agent 评测](agent-evaluation.md) 使用独立数据库和受控的模型响应。CI 与发布镜像均依赖这组检查。

## 数据、安全与验证

PostgreSQL 是业务持久化来源，Redis 承担部分运行时协调。主迁移与扩展迁移分别位于 migrations/ 和 migrations/extensions/，已应用脚本的版本、文件名与校验和保持不变，结构变化一律追加新迁移。

保留租户授权、事实所有权、事务、版本快照、CAS、幂等、审批、租约和敏感信息保护。
退役设计冻结不影响这些运行约束。

编译与类型检查证明可构建；静态语义检查验证部分契约关系；隔离迁移验证特定数据库行为。
用户操作、API、数据、Worker 和模型结果需对应实测，任务状态以 GitHub 为准。
