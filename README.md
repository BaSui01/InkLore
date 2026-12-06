<p align="center">
  <img src="docs/assets/inklore-banner.svg" alt="InkLore · 墨境" width="100%" />
</p>

<p align="center">
  <a href="go.mod"><img src="https://img.shields.io/badge/Go-1.27-2F5748?style=flat-square&amp;logo=go&amp;logoColor=white" alt="Go 1.27" /></a>
  <a href="frontend/package.json"><img src="https://img.shields.io/badge/React-19-2F5748?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React 19" /></a>
  <a href="frontend/package.json"><img src="https://img.shields.io/badge/Vite-8.4-C6923A?style=flat-square&amp;logo=vite&amp;logoColor=white" alt="Vite 8.4" /></a>
  <a href="migrations"><img src="https://img.shields.io/badge/PostgreSQL-17-2F5748?style=flat-square&amp;logo=postgresql&amp;logoColor=white" alt="PostgreSQL 17" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-5F6A62?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="DESIGN.md">设计规范</a> ·
  <a href="docs/architecture.md">系统架构</a> ·
  <a href="docs/development-guide.md">开发指南</a> ·
  <a href="https://github.com/BaSui01/InkLore/issues">Issues</a> ·
  <a href="CONTRIBUTING.md">贡献指南</a>
</p>

## 项目简介

**InkLore（墨境）** 是一套面向长篇小说作者与小型创作团队的模块化 AI 小说创作与治理平台，由 **Creator Studio（创作端）**、**Admin Console（治理控制台）** 与 **Go 模块化单体后端** 构成。

视觉体系植根于「宣纸、松烟青墨与暖金印记」的东方出版编辑室气质（详见 [DESIGN.md](DESIGN.md)），让工具退隐于文字与决策之后。

## 核心特性

- **沉浸式长篇创作体验（Creator Studio）**：支持专注写作模式（`Ctrl/⌘ + Shift + Z`）、三级大纲与伏笔线索追踪、世界观与人物关系图谱、章节版本与冲突解决、以及侧栏滑出式 `Drawer` AI Diff 与合规改写审阅。
- **统一单架构 Agent 运行时**：基于持久化 `Scheduler` TAO 循环，具备标准多轮 `Messages`（`assistant` + `tool_calls` + `tool`）历史、工具错误自纠回喂、租约心跳与 Fencing Token、审批挂起与作者澄清恢复机制。
- **内置联网事实检索（`web_search`）**：通过 `ToolExecutor` 统一注册表与冻结 JSON Schema 校验，支持按 `SearXNG`（多节点容错）→ `Tavily` → `Firecrawl` → `DuckDuckGo` 顺序执行外部考据检索。
- **多协议 LLM Gateway（Admin Console）**：原生适配 OpenAI Chat / Responses、Anthropic Native（含 Extended Thinking 与 Prompt Cache）、Gemini `generateContent` / `Interactions`、DeepSeek 与 Ollama；内置并发准入、熔断限流、预算控制、用量回执与真实 SMTP 邮件验证码闭环。
- **流畅一致的交互体系**：双端共享 `@inklore/ui` 令牌、可拖拽分栏 `AppShell`、全局 `Ctrl/⌘ + K` 命令面板（含中文 IME 保护）、暖金呼吸运行态与 `prefers-reduced-motion` 无障碍降级。

## 系统架构

<p align="center">
  <img src="docs/assets/inklore-architecture.svg" alt="InkLore 统一单架构全景" width="100%" />
</p>

| 子系统 | 默认端口 | 职责 |
| --- | --- | --- |
| **Creator Studio** | `3000` | 作者书架、专注编辑器、三级大纲、世界观图谱、节奏分析与 Agent 协同工作台 |
| **Admin Console** | `3001` | 渠道与密钥治理、模型任务策略、用户管理、Agent 审计、项目日志与邮件配置 |
| **Go API / Worker** | `8080` | 领域用例、HTTP/SSE/WebSocket 传输层、Agent 调度器与多协议 LLM Gateway |
| **PostgreSQL / Redis** | `5432` / `6379` | 业务持久化、事务/Outbox/Jobs、并发准入与限流缓存 |

## 快速开始

### 1. 启动本地依赖

```bash
cp .env.example .env
docker compose -f docker-compose.dev.yml up -d
```

### 2. 后端编译、架构护栏与测试

```bash
go build ./...
go vet ./...
go run ./cmd/archguard
go test ./internal/agent/... ./internal/llm/...
```

### 3. 前端双端安装与构建

```bash
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend run build
```

### 4. 本地开发运行

```bash
# 启动后端 API 与 Worker
go run ./cmd/server

# 启动创作端 (:3000) 与管理端 (:3001)
pnpm --dir frontend run dev:creator
pnpm --dir frontend run dev:admin
```

## 关键环境变量

| 变量 | 说明 |
| --- | --- |
| `LLM_PROTOCOL` / `LLM_API_KEY` / `LLM_BASE_URL` | 默认模型协议与密钥（亦可在 Admin 控制台动态配置租户级渠道） |
| `SEARXNG_URLS` | 逗号分隔的开源 SearXNG 检索节点（优先调用，自动容错） |
| `TAVILY_API_KEYS` | Tavily Search API 密钥（可选） |
| `FIRECRAWL_API_KEYS` / `FIRECRAWL_BASE_URL` | Firecrawl 检索密钥与地址（可选） |

## 文档与协作

- [DESIGN.md](DESIGN.md)：宣纸、松烟青墨与暖金双端视觉设计规范。
- [docs/README.md](docs/README.md)：开发、架构、接口、数据库与运维导航。
- [docs/system-design/00-INDEX.md](docs/system-design/00-INDEX.md)：机器契约与语义检查资产。
- [Issues](https://github.com/BaSui01/InkLore/issues) / [Milestones](https://github.com/BaSui01/InkLore/milestones)：任务追踪与验收记录。

开发分支提交到 `dev`，正式发布经独立发布 PR 同步至 `private`。所有真实密钥仅通过环境变量或 Secret Store 注入，不入库、不提交。
