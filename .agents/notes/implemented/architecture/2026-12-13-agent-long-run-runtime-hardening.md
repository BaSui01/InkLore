# Agent Note: Agent 长跑运行时的成本闭环、上下文溢出与工具回放取舍

Status: implemented

Task: #176
Scope: internal/agent/application（scheduler*.go、context_compaction.go、model_usage.go）、internal/app/adapters/agent_task_model_gateway.go、internal/agent/infrastructure/tool_executor.go、internal/llm/infrastructure/idle_timeout_transport.go

## Problem

产品要求 Agent 能持续长跑，因此**不设置迭代步数上限，也不设默认单 Run 预算**。循环的终止依赖：自然完成、重复/振荡检测、Run deadline、作者显式设置的预算与取消。长跑会放大以下问题，所以本批次一并修复。

## Decision

1. **成本闭环**：子 Agent 与父节点共享 `atomic.Int64` 花费计数（`runBatchDelegations` / `executeSubagentDelegation`）。批次结束时回写 `checkpoint.SpentCostMicros`。此前每次委派都从父节点旧值重新累计，子 Agent 的花费从不回写，预算可以被成倍突破。
2. **用量对账不再卡死**：`ListSettledAgentUsage` 只取 ExecutionKey 的首段作为 node。`compact/`、`rsi_c_`、`/rN`、`synth/` 以及迭代数超过 64 的 key 都是合法的；解析不了的行跳过并推进游标。
3. **子节点心跳**：内联子 Agent 节点注册进 `activeNodeSet`，由 worker 心跳续租。否则子 Agent 运行超过 5 分钟后 `FinishNode` 会因租约过期被拒绝，节点永远停在 running。
4. **同轮多个委派并发执行**，上限为 `MaxConcurrentNodesPerRun`；`tool.started` 事件仍按模型给出的顺序写入。
5. **上下文溢出**：Agent 侧改用与网关预检一致的 CJK 权重（每个中文字约 1.5 token）。同一轮工具结果共享 36k 字预算（`observationCapPerCall`）。网关返回 `llm.input_tokens_exceeded` 时强制压缩一次并重试；确实无法再压缩时，以契约中已有的 `agent.context_budget_exceeded` 失败。
6. **幻觉工具**：主循环把可用工具列表作为纠正提示回填给模型，计入 `RecoverableRetryCount`，不再一次就终止节点。
7. **YOLO 模式**：版本链能回滚的工作区写入仍然自动放行；`external` 副作用（远程 MCP）无法回滚，因此始终需要人工确认。
8. **工具出入参上限分离**：入参 1 MiB（schema 允许最多 20 万字），出参 512 KiB，远程 MCP 结果仍截断到 32 KiB。此前 32 KiB 同时卡入参和出参，12000 字的中文章节读写会直接失败。

## Alternatives considered

否决/暂缓：工具历史改用原生 tool_call 回放。仍然保留 `<tool_turn>` / `<tool_results>` 文本回放。原因：Anthropic 开启 thinking 时，带 `tool_use` 的 assistant 消息必须原样回传带签名的 thinking 块；Gemini 3 的 functionCall 需要回传 `thoughtSignature`；Responses 协议的推理链续接需要 reasoning item。当前各适配器都没有捕获这些签名，直接切换很可能让这些模型返回 400。

## Consequences

重新考虑的前提：`internal/llm/infrastructure` 各协议在流式解析阶段捕获并透传签名，`ModelMessage` 能持久化这些签名，并在真实供应商上完成验证。

## Verification

- `go test ./internal/agent/... ./internal/app/adapters/... ./internal/llm/...` 全部通过。
- 新增回归测试：未映射回执推进游标、子 Agent 花费累计、幻觉工具纠正后成功、上下文溢出后压缩重试、流式空闲超时。
- NOT_VERIFIED：真实 PostgreSQL 上的迁移 `000041_agent_tool_version_description.sql`、真实供应商上的溢出重试与空闲超时行为。
