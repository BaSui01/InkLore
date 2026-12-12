---
name: InkLore
colors:
  primary: "#2F5748"
  on-primary: "#FFFFFF"
  secondary: "#EFCE8F"
  background: "#FAF9F6"
  surface: "#FFFFFF"
  surface-container: "#F2EFE6"
  on-background: "#1E2420"
  on-surface: "#1E2420"
  outline: "#D7D9D1"
---

# Design System: InkLore（墨境）

## 1. Visual Theme & Atmosphere

InkLore（墨境）是一套面向长篇小说创作与 AI 协同治理的双端应用系统（Creator 创作端 + Admin 治理控制台）。视觉语言植根于“宣纸、松烟青墨与暖金印记”的东方出版编辑室气质：克制、沉静、纸感温润，让工具退隐于文字与决策之后。

创作端与管理端共享同一套品牌骨架与语义令牌——使用温润的米白/宣纸灰画布衬托纯净纸面卡片，以深松烟青（Deep Pine-Sage `#2F5748`，深色模式为柔雾苔绿 `#9BC2A2`）作为主交互色，配以温润暖金（`#EFCE8F` / `#8F571C`）作为灵感与焦点点缀，确保双端体验在视觉上浑然一体，同时各自服务于写作心流（Read/Operate）与治理精度（Operate）。

## 2. Color Palette & Roles

### Primary Foundation
- **Warm Rice Canvas (`--bg-canvas`)**: Creator `#FAF9F6`（深色 `#171A18`），Admin `#F4F5F0`（深色 `#161A17`）— 柔和不刺眼的纸感底层画布，与白纸卡片形成清晰层级差。
- **Crisp Paper Surface (`--bg-surface`)**: Light `#FFFFFF` / Dark `#1E231F` — 主要卡片、工作区面板、表格容器与顶部栏载体。
- **Elevated Warm Paper (`--bg-paper`)**: Creator `#FFFDF7` / Admin `#FCFCFA`（深色 `#232924`）— 输入框、编辑器正文区与次级浮层底色。
- **Muted Stone Tint (`--bg-subtle`)**: Creator `#F2EFE6` / Admin `#EBEDE7`（深色 `#2A312C`）— 分段开关槽位、表头、次级按钮底色与悬停态。
- **Hairline Borders (`--border-decorative` / `--border-subtle` / `--border-control`)**: 浅色 `#D9DDD4` / `#E8EBE4` / `#78847B`；深色 `#3D463F` / `#2E352F` / `#8B988E`。

### Accent & Interactive
- **Deep Pine-Sage (`--action-primary`)**: Light `#2F5748`（Hover `#244539`，On-Primary `#FFFFFF`）/ Dark `#9BC2A2`（Hover `#B2D4B8`，On-Primary `#152119`）— 主行动按钮、当前导航态、焦点指示与关键指标强调。
- **Focus Halo (`--focus-ring`)**: Light `#42715F` / Dark `#9BC2A2` — 键盘可访问焦点环。

### Typography & Text Hierarchy
- **Ink Primary (`--text-primary`)**: Light `#1E2420` / Dark `#ECEEE9` — 主标题、正文与关键数值。
- **Ink Secondary (`--text-secondary`)**: Light `#4B554E` / Dark `#C5CCC4` — 描述性文案、表格单元格与次级标签。
- **Ink Muted (`--text-muted`)**: Light `#5F6A62` / Dark `#9CA69D` — 元数据、时间戳、占位提示与辅助说明（满足 WCAG AA ≥4.5:1）。

### Functional States
- **Success (`--status-success`)**: Light `#246342` / Dark `#8CC999`
- **Warning (`--status-warning`)**: Light `#8F571C` / Dark `#E5BA7E`
- **Danger (`--status-danger`)**: Light `#A63830` / Dark `#E8968E`
- **Info (`--status-info`)**: Light `#2F5748` / Dark `#9BC2A2`

## 3. Typography Rules

- **品牌与展示衬线体**：`"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif` —— 仅用于品牌徽标（`墨境`）、营销展示页标题与长篇阅读正文（`.novel-reading-font`）。
- **操作界面无衬线体**：`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif` —— 用于所有管理控制台、工作台导航、表单标签与按钮，保证小字号下的锐利可读性。
- **等宽数据字体**：结合 `tabular-nums` 用于 Token 计数、费用金额、时间戳、版本号与接口端点展示。

## 4. Component Stylings

- **品牌印记**：4px–12px 对角圆角（`rounded-[4px_12px_4px_12px]`）墨色方块配羽毛笔图标，双端统一呈现“墨境”品牌标识。
- **Buttons**：圆角 `8px`（`rounded-lg`），按压提供即时缩微反馈（`active:scale-[0.98]`），过渡 `150ms ease-out`。
- **Cards**：画布上的浮起纸面卡片（`rounded-xl`，1px `--border-decorative` 细线边框与克制微阴影），避免在白底之上再叠重阴影边框。
- **Inputs & Forms**：统一高度 `36px`（`h-9`），清晰的悬停/聚焦态边框与外圈高光，完整的行内错误提示与 IME 中文输入法组合态保护。
- **Header & Navigation**：`backdrop-blur-md` 半透明吸顶顶栏配合细底线，侧栏采用单点展开/收起开关及左对齐清晰标签，移动端提供完整抽屉导航。
- **Modals & Overlays**：支持 `Escape` 关闭与 `backdrop-blur-sm` 遮罩，遵循 `prefers-reduced-motion` 减弱动态偏好。

## 5. Layout Principles

- **Operate 模式层次**：顶栏吸顶 + 左侧边栏固定 + 右侧内容区采用 `--bg-canvas` 画布包裹 `--bg-surface` 卡片容器，避免连续多条硬横线堆叠。
- **渐进信息密度**：每页最多 4 项核心 KPI 指标，筛选栏统一搜索框 + 最多关键过滤项 + 重置入口，空态提供明确引导与主操作按钮。
- **响应式断点**：`<768px` 切换抽屉导航与单列卡片/可横向滚动数据表；`>=768px` 与 `>=1280px` 展开多列网格与分栏诊断视图。
