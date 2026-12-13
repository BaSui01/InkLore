# Agent 回归评测

[CI](../.github/workflows/ci.yml) 和 [Release](../.github/workflows/release.yml) 共用
[Agent evaluation](../.github/workflows/agent-eval.yml)。每次运行使用独立的 PostgreSQL、Redis
和当前提交的迁移。发布镜像任务依赖该评测成功。仓库分支保护是否要求 CI 通过由 GitHub 管理员设置。

## 评测范围

| 证据 | 可发现的退化 |
| --- | --- |
| [v1 场景集](../scripts/ci/agent_eval_v1.json) 和 [调度器执行器](../internal/agent/application/agent_eval_test.go) | 遗失作者指令或工具观察、选错工具、参数漂移、错误重试、未经确认执行高风险变更、低置信裁决未挂起、产物遗漏参考事实 |
| [网关数据库用例](../internal/llm/infrastructure/gateway_runtime_integration_test.go) | 并发预留突破 Run 限额、备用模型回执丢失、重放重复计费、结算与结果不一致 |
| [审批与 MCP](../internal/app/agent_controls_integration_test.go)、[问答恢复](../internal/app/agent_question_integration_test.go)、[费用回补](../internal/app/agent_usage_integration_test.go) | 租户或授权边界失效、重复审批与回答、断线重放错误、未知结果重复派发、取消后丢账 |

[工具执行与事件回放](../internal/app/agent_runtime_integration_test.go) 同时检查单次实际派发、授权分页、终态读取限制和产物 ID。调度用例检查 JSON Pointer、依赖失败传播、并发额度、写意图去重与质量状态。

场景使用受控的模型回答和工具结果，经过实际调度器与内置工具参数校验。数据库用例使用本地 TLS 上游。
结果衡量固定输入下的编排、持久化与授权行为，无法推算线上模型的自主选工具准确率或写作质量。

## 本地复现

准备专用的临时 PostgreSQL 数据库 `inklore_ci` 和 Redis，均绑定在 `127.0.0.1`。
设置 `DATABASE_DSN` 和 `REDIS_ADDR` 指向它们。测试会创建记录、触发器并模拟租约失效。

```sh
go run ./cmd/migrate -cmd up -timeout 180s
python3 scripts/ci/agent_eval.py
```

只有场景集需要快速复核时，可单独运行
`go test -race -count=1 ./internal/agent/application -run '^TestAgentEvalV1$' -v`。

[脚本](../scripts/ci/agent_eval.py) 读取 Go 测试的 JSON 事件。每个登记的测试都必须通过，
编译失败、缺失、跳过或竞态都会使门禁失败。增加场景时把模型输入、预期实际调用、最终状态和参考事实一起提交。
变更基准语义时同步更新数据集版本、Go 入口和脚本中的必跑清单。
