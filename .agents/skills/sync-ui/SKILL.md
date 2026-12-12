---
name: sync-ui
description: "串联后端 Go 接口/DTO 变更分析、DESIGN.md 设计系统同步、Google Stitch MCP 设计稿生成与更新、React/TS 前端组件落地、Impeccable 走查精修及双端类型构建验证的标准前后端 UI 同步流程。用于 /sync-ui 或接口变更后的前端同步。"
---

# Sync UI Workflow (`/sync-ui`)

遵循仓库根规则 [AGENTS](../../../AGENTS.md)，将后端 Go 接口与数据结构变更端到端同步到 Stitch 设计稿与 InkLore 前端双端应用（`creator` / `admin`）。该技能与 [sync-ui workflow](../../workflows/sync-ui.md) 保持一致，供 Antigravity 斜杠命令 `/sync-ui` 与语义调度使用。

## Step 1: 读取后端变更的接口与数据结构

1. 检查当前工作区或目标提交的后端变更（`git diff` / `git status` 或用户指定模块）：
   - 路由与传输层：`internal/<domain>/transport/http/*.go`
   - 应用层 DTO 与请求/响应结构：`internal/<domain>/application/*.go`
   - 机器契约：`docs/system-design/api/`
2. 提取并记录真实契约字段：HTTP Method、Path、请求/响应字段（`json` tag）、类型、枚举、可空性、Gin `binding` / 业务校验规则、错误码、权限范围（Creator vs Admin）及 `revision`/幂等/SSE 等约束。

## Step 2: 提取或更新项目根目录的 `DESIGN.md`

1. 检查项目根目录是否存在 `DESIGN.md`。
2. 若缺失或视觉样式有更新，调用全局技能 `extract-design-md`（或结合 `design-md` 从已有 Stitch 项目提取），分析 `frontend/packages/ui/src/theme`、`frontend/packages/ui/src/components`、`frontend/apps/creator` 与 `frontend/apps/admin`，生成或增量更新根目录 `DESIGN.md`。

## Step 3: 调用 Stitch MCP 生成或更新对应页面设计稿

1. 调用全局技能 `enhance-prompt`，将 Step 1 的字段结构、校验逻辑、表格/表单交互与 `DESIGN.md` 上下文整理为清晰的 Stitch 提示词。
2. 结合全局技能 `generate-design` 调用 Stitch MCP（`list_projects`、`get_project`、`list_screens`、`generate_screen_from_text`、`edit_screens`、`generate_variants` 等）生成或更新页面设计稿。

## Step 4: 结合 `react-components` 与 `impeccable` 更新前端实现

1. 同步前端类型与调用层：`frontend/packages/contracts`（按需运行 `pnpm --dir frontend run codegen`）、`frontend/packages/transport` 与 `frontend/packages/i18n`（`zh-CN.ts` / `en-US.ts`）。
2. 调用全局技能 `react-components` 与 `react-best-practices`（新版库 API 通过 `Context7` 核对）更新 React/TS 页面与组件：复用 `frontend/packages/ui`，保持 Creator 与 Admin 独立边界，消除请求瀑布流与无效重渲染，完善表单校验、表格列、加载态、空态与可恢复错误态，保留未保存输入。
3. 依次调用全局技能 `critique` 与 `polish`（必要时结合 `Chrome DevTools` 实测控制台、网络与无障碍）进行 UI/UX 走查与视觉精修，修复视觉层级、对齐间距、对比度、交互状态与文案一致性问题。

## Step 5: 运行前端类型检查与构建验证

1. 运行前端双端类型检查与构建：`pnpm --dir frontend run build`（或 Windows 一键全检 `pwsh scripts/check.ps1 -IncludeFrontend`）。
2. 运行 i18n 键一致性检查：`go run ./cmd/i18ncheck frontend/packages/i18n/src/locales/zh-CN.ts frontend/packages/i18n/src/locales/en-US.ts`。
3. 涉及契约或 Go 改动时补充运行 `contracts-check`、`go vet ./...`、`go run ./cmd/archguard` 与 `golangci-lint run`。
4. 汇报后端变更对照、Stitch 设计稿、前端改动文件与实测校验结果，未实测运行的端到端联调标注为 `NOT_VERIFIED`。
