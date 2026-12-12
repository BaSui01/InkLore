---
name: sync-ui
description: 串联后端 Go 接口/DTO 变更分析、DESIGN.md 设计系统同步、Google Stitch MCP 设计稿生成与更新、React/TS 前端组件落地、Impeccable 走查精修及双端类型构建验证的标准前后端 UI 同步流程。
---

# `/sync-ui` — 后端变更到前端 UI/UX 同步工作流

遵循仓库根规则 [AGENTS.md](../../AGENTS.md)，将后端 Go 接口与数据结构变更端到端同步到设计稿（Stitch）与 InkLore 前端双端应用（`creator` / `admin`）。

---

## Step 1: 读取后端变更的接口与数据结构

1. 检查当前工作区或目标提交的后端变更文件（`git diff` / `git status` 或用户指定的领域模块）：
   - 路由与传输层：`internal/<domain>/transport/http/*.go`
   - 应用层 DTO 与请求/响应结构：`internal/<domain>/application/*.go`
   - 机器契约（如涉及契约同步）：`docs/system-design/api/`
2. 逐项提取并记录以下契约事实（严禁臆测未见字段）：
   - HTTP Method、Path、Query/Path 参数、请求体与响应体字段名（`json` tag）、类型、枚举值、可空性；
   - Gin `binding` / 业务校验规则（必填、长度、范围、格式、默认值）、错误码与可恢复错误语义；
   - 权限范围（Creator 作者端 vs Admin 管理端）、并发/幂等字段（如 `revision` / `Idempotency-Key`）或 SSE/WebSocket 事件负载。

## Step 2: 提取或更新项目根目录的 `DESIGN.md`

1. 检查项目根目录是否存在 `DESIGN.md`。
2. 若不存在或前端视觉样式已演进，激活全局技能 `extract-design-md`（或结合 `design-md` 从已有 Stitch 项目提取）：
   - 扫描 `frontend/packages/ui/src/theme`、`frontend/packages/ui/src/components`、`frontend/apps/creator` 与 `frontend/apps/admin` 的 Tailwind v4 配置、CSS tokens、字体、色彩角色、圆角与阴影规范；
   - 生成或增量更新根目录 `DESIGN.md`，确保精确保留色值、字体层级、组件规范与布局原则。

## Step 3: 调用 Stitch MCP 生成或更新对应页面设计稿

1. **提示词增强**：激活全局技能 `enhance-prompt`，将 Step 1 提取的字段、表单校验、表格列、交互状态与业务目标转为结构化的 UI/UX 提示词，并注入根目录 `DESIGN.md` 上下文（注意：在纯新建生成提示词中聚焦布局与信息结构，设计令牌通过 Design System 管理，避免硬编码冲突）。
2. **定位/创建 Stitch 项目与设计稿**：
   - 通过 Stitch MCP 查询现有项目（如 `list_projects`、`get_project`、`list_screens`）或按需创建项目（`create_project`）；
   - 结合全局技能 `generate-design` 调用 Stitch MCP（如 `generate_screen_from_text`、`edit_screens`、`generate_variants`、`upload_design_md` / `apply_design_system`）生成新页面设计稿或更新既有屏幕；
   - 若通过 Stitch 获取 HTML/截图，确认布局与关键交互路径完整。

## Step 4: 结合 `react-components` 与 `impeccable` 更新前端实现

1. **类型与传输层对齐**（禁止假数据与类型吞错）：
   - 若后端契约有 OpenAPI/codegen 变更，优先运行 `pnpm --dir frontend run codegen` 或同步 `frontend/packages/contracts/src/` 与 `frontend/packages/transport/src/`；
   - 确保 TypeScript 类型与 Step 1 提取的 Go DTO、枚举、错误码一一对应。
2. **组件与页面落地**（激活全局技能 `react-components` 与 `react-best-practices`；涉及新版 API 用法时通过 `Context7` 查证）：
   - 严守 Creator（`frontend/apps/creator`）与 Admin（`frontend/apps/admin`）独立应用与权限边界；
   - 优先复用 `frontend/packages/ui` 与 `frontend/packages/i18n`（同步更新 `zh-CN.ts` 与 `en-US.ts`），不另建重复组件库或错误体系；
   - 避免异步请求瀑布流、barrel import 膨胀与重组件无效重渲染，对照 Step 1 的校验规则与 Step 3 的设计稿，更新表单字段与前端即时校验提示、表格列与分页/筛选、**加载态（loading）、空态（empty）、可恢复错误态（error）与禁用态（disabled）**，并保留用户未保存输入。
3. **UI/UX 走查与视觉精修**（依次激活全局技能 `critique` 与 `polish`，必要时辅以 `Chrome DevTools` 做真机渲染与无障碍检查）：
   - 用 `critique` 走查视觉层级、认知负荷、对齐间距、对比度、表单/表格可用性与状态完备性；
   - 用 `polish` 对 P0/P1 问题与细节瑕疵做最终精修（统一 token、间距节奏、文案一致性、无障碍焦点与长文本溢出处理）。

## Step 5: 运行前端类型检查与构建验证

1. 在仓库根目录执行前端类型检查与双端构建验证：
   - 类型检查与双端构建：`pnpm --dir frontend run build`（覆盖 `creator` 与 `admin` 的 `tsc -b && vite build`）；
   - 多语言键一致性校验：`go run ./cmd/i18ncheck frontend/packages/i18n/src/locales/zh-CN.ts frontend/packages/i18n/src/locales/en-US.ts`；
   - Windows 一站式后端+前端联合校验（等价 `make lint` + 前端构建）：`pwsh scripts/check.ps1 -IncludeFrontend`；
   - 涉及 OpenAPI / 契约变更时执行：`node docs/system-design/tools/check-design.cjs` 与 `node scripts/check-platform-contracts.mjs`；
   - 如需深度 Go 静态分析，可补充运行 `golangci-lint run`。
2. 汇总输出：列出后端契约变更对照、`DESIGN.md` 与 Stitch 屏幕 ID、改动的前端文件列表、走查精修点及实测构建/校验结果（未运行的端到端联调或浏览器验收明确标注为 `NOT_VERIFIED`）。
