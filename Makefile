# InkLore 统一开发命令
#
# Windows 用户若未安装 make，可执行等价脚本：pwsh scripts/check.ps1
# 目标：所有校验命令只有一处定义（本文件），CI 与本地共用同一套判据。

SHELL := /bin/sh
GO ?= go
# 正常 Git checkout 保持 Go 默认 VCS stamping。仅来源已核验的无 Git 快照显式传 BUILDVCS=false；不代表历史封印已校验。
BUILDVCS ?= auto
PNPM ?= pnpm
NODE ?= node
# CI 必须传入本次交付之前的真实 Git 基线；快照缺历史时不能声称历史封印已验证。
NOTES_BASE ?=
FRONTEND_DIR := frontend

.DEFAULT_GOAL := help

.PHONY: help
help: ## 显示所有可用命令
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

# ── 构建与运行 ──────────────────────────────────────────────

.PHONY: build
build: ## 编译后端二进制到 bin/server
	$(GO) build -buildvcs=$(BUILDVCS) -o bin/server ./cmd/server

.PHONY: run
run: ## 运行后端服务（默认 :8080）
	$(GO) run -buildvcs=$(BUILDVCS) ./cmd/server

.PHONY: dev
dev: ## Air 热重载开发
	air

# ── 静态校验 ────────────────────────────────────────────────

.PHONY: fmt
fmt: ## 格式化 Go 代码（会修改文件）
	gofmt -w .

.PHONY: fmt-check
fmt-check: ## 校验格式（不修改文件）
	@out=$$(gofmt -l .) || exit $$?; if [ -n "$$out" ]; then echo "以下文件未格式化，请运行 make fmt ："; echo "$$out"; exit 1; fi; echo "gofmt 校验通过"

.PHONY: vet
vet: ## go vet 静态检查
	$(GO) vet -buildvcs=$(BUILDVCS) ./...

.PHONY: guard
guard: ## 架构边界、源码体积与 Go 语法校验
	$(GO) run -buildvcs=$(BUILDVCS) ./cmd/archguard

.PHONY: guard-report
guard-report: ## 架构红线校验 + 运行路径可达性报告
	$(GO) run -buildvcs=$(BUILDVCS) ./cmd/archguard -reachability

.PHONY: i18n-check
i18n-check: ## 校验前端多语言 key 集合一致
	$(GO) run -buildvcs=$(BUILDVCS) ./cmd/i18ncheck $(FRONTEND_DIR)/packages/i18n/src/locales/zh-CN.ts $(FRONTEND_DIR)/packages/i18n/src/locales/en-US.ts

.PHONY: lint
lint: fmt-check vet guard i18n-check ## 一键静态校验（CI 门禁）
	@echo "lint 全部通过"

.PHONY: lint-deep
lint-deep: ## 可选：golangci-lint 深度检查（需先安装）
	@command -v golangci-lint >/dev/null 2>&1 && golangci-lint run || echo "golangci-lint 未安装，已跳过（make lint 已覆盖基础校验）"

# ── 前端 ───────────────────────────────────────────────────

.PHONY: frontend-install
frontend-install: ## 安装前端依赖
	cd $(FRONTEND_DIR) && $(PNPM) install --frozen-lockfile

.PHONY: frontend-build
frontend-build: ## 类型检查 + 构建前端产物
	cd $(FRONTEND_DIR) && $(PNPM) run build

# ── 组合命令 ────────────────────────────────────────────────

.PHONY: project-skills notes-check build-check
project-skills: ## 校验技能元数据与文档链接
	$(NODE) scripts/check-project-skills.mjs

notes-check: ## 校验工程笔记与历史封印（需 NOTES_BASE）
	@test -n "$(NOTES_BASE)" || { echo "必须设置 NOTES_BASE 为交付前的真实 Git 基线"; exit 1; }
	$(NODE) scripts/agent-notes.mjs check --base "$(NOTES_BASE)"

build-check: ## 编译全部 Go 包
	$(GO) build -buildvcs=$(BUILDVCS) ./...

.PHONY: contracts-check
contracts-check: ## 检查 OpenAPI、DDL Owner 和错误目录一致性
	$(NODE) docs/system-design/tools/check-design.cjs
	$(NODE) scripts/check-platform-contracts.mjs

.PHONY: postman-generate postman-coverage postman-test postman-test-live-llm core-business-e2e domain-workflows-e2e mcp-auth-e2e pg-integration-test frontend-e2e test-guardrails
postman-generate: ## 从 OpenAPI 与运行时路由重新生成 Postman 集合
	$(NODE) scripts/generate-postman-collection.mjs
	$(NODE) scripts/generate-postman-automation.mjs

postman-coverage: ## 统计自动化测试路由覆盖率并校验门禁
	$(NODE) scripts/check-postman-coverage.mjs --min-coverage 100

postman-test: ## 运行全套 Postman E2E、并发竞态、WS/N+1/限流与本地 LLM Stub（需先启动后端）
	$(NODE) scripts/run-postman-tests.mjs --base-url "$(or $(BASE_URL),http://127.0.0.1:29080)" --all $(if $(REPORT_DIR),--report-dir "$(REPORT_DIR)",)

postman-test-live-llm: ## 可选：运行真实 LLM 端到端校验（默认 gpt-6-luna，会消耗模型额度）
	$(NODE) scripts/verify-live-llm-e2e.mjs --base-url "$(or $(BASE_URL),http://127.0.0.1:29080)" $(if $(LIVE_TENANT_ID),--tenant-id "$(LIVE_TENANT_ID)",) $(if $(LIVE_MODEL),--model "$(LIVE_MODEL)",)

core-business-e2e: ## 运行零花费深度核心业务 E2E（故障转移/生图/RAG/澄清/审批/小说向导/灵感Worker）
	$(NODE) scripts/verify-core-business-e2e.mjs --base-url "$(or $(BASE_URL),http://127.0.0.1:29080)"

domain-workflows-e2e: ## 运行零花费深度领域闭环与安全边界 E2E（拆书证据/合规导出/正文世界观/大纲线索/审批安全/后台Worker零错误）
	$(NODE) scripts/verify-domain-workflows-e2e.mjs --base-url "$(or $(BASE_URL),http://127.0.0.1:29080)"

mcp-auth-e2e: ## 运行真实 /v1/mcp Streamable HTTP 与多租户切换 POST /v1/auth/switch-tenant E2E
	$(NODE) scripts/verify-mcp-and-auth-e2e.mjs --base-url "$(or $(BASE_URL),http://127.0.0.1:29080)"

pg-integration-test: ## 基于临时库 inklore_ci 运行 Go PostgreSQL / Redis / TLS 全量集成测试
	$(NODE) scripts/run-pg-integration-tests.mjs

frontend-e2e: ## 运行 Creator 与 Admin 真实浏览器 Playwright E2E（独立端口 29088/29100/29101）
	$(NODE) scripts/run-frontend-e2e.mjs

test-guardrails: ## 运行架构红线、核心平台/域/OpsMCP 护栏单测与 100% 路由覆盖门禁
	$(GO) run -buildvcs=$(BUILDVCS) ./cmd/archguard
	$(GO) test -buildvcs=$(BUILDVCS) -count=1 ./cmd/archguard ./internal/platform/auth ./internal/platform/identity ./internal/platform/idempotency ./internal/platform/cursor ./internal/platform/strictjson ./internal/platform/timeutil ./internal/platform/uow ./internal/platform/files ./internal/platform/jobs ./internal/platform/outbox ./internal/platform/scope ./internal/compliance/domain ./internal/compliance/infrastructure ./internal/outline/domain ./internal/worldview/infrastructure ./internal/inspiration/application ./internal/inspiration/infrastructure ./internal/agent/... ./internal/llm/infrastructure ./internal/opsmcp
	$(NODE) scripts/check-postman-coverage.mjs --min-coverage 100

.PHONY: ci
ci: ## dot / 本地完整构建门禁（需 NOTES_BASE，不部署、不调用付费模型）
	$(MAKE) project-skills
	$(MAKE) notes-check
	$(MAKE) fmt-check
	$(MAKE) build-check
	$(MAKE) vet
	$(MAKE) guard-report
	$(MAKE) test-guardrails
	$(MAKE) i18n-check
	$(MAKE) frontend-install
	$(MAKE) frontend-build
	@echo "构建与静态门禁通过；API / DB / 浏览器 / Agent 行为需独立验收"

# ── 本地依赖 ────────────────────────────────────────────────

.PHONY: up
up: ## 启动本地开发依赖（PostgreSQL + Redis）
	docker compose -f docker-compose.dev.yml up -d

.PHONY: down
down: ## 停止本地开发依赖
	docker compose -f docker-compose.dev.yml down

.PHONY: clean
clean: ## 清理构建产物
	rm -rf bin tmp
