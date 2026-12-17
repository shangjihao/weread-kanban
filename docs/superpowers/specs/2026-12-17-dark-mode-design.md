# 深色模式适配设计（短设计）

## 1. 意图与目标

为「微信读书年度看板」（[index.html](file:///Users/jimall/Codes/weread-kanban/index.html)）提供深色模式适配，默认自动跟随操作系统深色模式，同时允许用户在页面内手动切换主题，并让导出的单年独立只读 HTML 同样具备完整的深色模式体验。

- **目标**：
  - 自动适配系统 `prefers-color-scheme: dark`，系统切换外观时页面实时响应。
  - 顶部栏提供轻量的三态切换按钮（`跟随系统` / `浅色` / `深色`），偏好持久化到 `localStorage`（`weread_kanban_theme`），首屏无闪烁。
  - 完整覆盖所有界面元素：页面底色、卡片、边框、文字层级、状态色（提示横幅、安全说明、报错、危险按钮）、弹窗与遮罩、Tooltip/Toast、表单原生控件（`color-scheme`）以及年/月 SVG 柱状图。
  - 导出的单年只读 HTML 保留主题切换按钮，但默认重置为跟随查看者的系统外观（不锁定导出者当时的手动主题）。
- **非目标**：
  - 不做自定义主题色编辑器或多套配色方案。
  - 不改动现有数据结构、`localStorage` 业务数据（`weread_kanban_v1`）或 `serve.py`。

## 2. 方案对比与选型

- **方案 A：跟随系统 + 手动三态切换（已选定）**
  - CSS 侧同时定义 `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ... } }` 与 `:root[data-theme="dark"] { ... }`。
  - `<head>` 内联极小防闪烁脚本，在首帧渲染前读取本地偏好并设置 `data-theme`。
  - 顶部栏右侧放置独立的主题切换按钮（位于只读隐藏区之外），点击按 `system → light → dark` 循环切换。
  - 优点：开箱即跟随系统，且支持随时切换对比或截图；导出的分享页也同样灵活。
- **方案 B：纯 CSS 自动跟随系统**
  - 仅用 `@media (prefers-color-scheme: dark)`，不增加切换按钮和偏好存储。
  - 放弃原因：无法在页面内临时手动切换浅/深色，灵活性不足。

## 3. 视觉与实现要点

- **深色色彩体系（深靛阅读账本）**：延续现有“瓷白与靛蓝”气质，采用低饱和深靛蓝灰而非纯黑：
  - 画布 `--bg: #0D1422`、卡片 `--surface: #141E30`、次级底 `--surface-subtle: #1B273D`；
  - 边框 `--border: #24334C`、`--border-strong: #334868`；
  - 文字 `--ink: #E8EFF8`、`--ink-secondary: #9DB0C9`、`--ink-muted: #6E84A3`；
  - 强调色 `--accent: #4DA3FF`、`--accent-dark: #74B9FF`、`--accent-soft: rgba(77, 163, 255, 0.16)`；
  - 图表柱子 `--bar-idle: #2A4365`、`--bar-hover: #3B6CA8`、`--bar-empty: #1C2940`；
  - 语义色与浮层（`--teal`、`--amber`、`--danger`、`--tooltip-bg`、`--modal-backdrop`、`--shadow-sm/md`）同步适配深色对比度，并在 `:root` 设置 `color-scheme: light dark`（手动模式下显式设为 `light` 或 `dark`）。
- **硬编码清理**：将 CSS 与 JS SVG 图表中的硬编码颜色（网格线、坐标轴文字、柱子填充色、横幅、筛选标签、安全提示、进度条底、Toast/Tooltip、清空按钮边框等）全部改为 CSS 变量。
- **单年导出兼容**：`exportSingleYearHtml` 克隆文档时移除根节点 `data-theme`，确保导出文件默认跟随打开者的系统深色模式；只读模式下 `localStorage` 读写使用 `try/catch` 兜底（兼容 `file://` 隐私限制）。
- **单元测试**：在 `tests/test_app_logic.mjs` 中补充主题规范化/循环切换逻辑及导出 HTML 不携带固定 `data-theme` 的测试。
