# AGENTS.md

微信读书年度看板：零外部依赖的单页应用（`index.html`）+ Python 3 标准库本地代理（`serve.py`）。

## 架构与不可变约束

- **零依赖与离线可用**：`index.html` 内联全部 HTML/CSS/JS 与纯 SVG 图表；`serve.py` 仅使用 Python 3 标准库且仅监听 `127.0.0.1`。新增功能保持零外部 CDN/包依赖，并确保导出的单年 HTML 在 `file://` 下离线可交互。
- **核心逻辑与 UI 分离**：`index.html` 中纯逻辑必须放在 `<script id="weread-core-script">` 并挂载到 `window.WeReadKanbanCore`，保持无 DOM 依赖且保留该 `id`（`tests/test_app_logic.mjs` 通过正则提取此脚本在 Node 中直接执行）。DOM 操作、事件绑定与 `fetch` 放在末尾的 UI `<script>` 中。
- **只读无损计算模型**：同步得到的 `raw` 数据视为只读；所有视图均由 `raw + ignoredBooks + manualEntries` 实时计算。全量与增量同步均须完整保留 `ignoredBooks` 和 `manualEntries`。
- **API 密钥隔离（硬约束）**：`WEREAD_API_KEY` 仅在单次同步请求期间驻留内存，在 `try/finally` 中立即清空输入框与内存引用；确保密钥始终只存在于请求头内存转发链路中，绝不写入 `localStorage`、`sessionStorage`、Cookie、`serve.py` 日志、错误响应或导出 HTML。
- **单年导出快照契约**：`buildExportHtml` 将脱敏后的单年快照写入 `<script id="weread-snapshot" type="application/json">`：
  - 物理剔除已忽略书籍、其他年份数据与密钥，并转义 JSON 中的 `</script>`；
  - 移除 `<html>` 上的 `data-theme` 属性，使导出页默认跟随查看者系统主题；
  - 只读模式下所有 `localStorage` 读写用 `try/catch` 兜底（兼容 `file://` 隐私限制）。
- **微信读书网关协议**：请求 body 顶层平铺 `api_name`、`skill_version: "1.0.4"` 与业务字段（使用平铺结构，而非嵌套 `params`）。所有时长字段单位为**秒**；`dayAverageReadTime` 为自然日均时长。
- **样式与主题**：所有颜色（含 SVG 柱状图填充、网格线、坐标轴与浮层）统一使用 CSS 变量，同步维护浅色 `:root` 与深色 `@media (prefers-color-scheme: dark)` / `:root[data-theme="dark"]`。

## 设计文档索引

- 修改同步策略、数据结构（`weread_kanban_v1`）、忽略/补录口径或单年导出结构时，先读 `docs/superpowers/specs/2026-12-17-weread-kanban-design.md`。
- 修改深色模式、CSS 色彩变量、主题切换逻辑或导出页主题行为时，先读 `docs/superpowers/specs/2026-12-17-dark-mode-design.md`。

## 验证

修改完成后运行全部测试并确保全部通过：

```bash
python3 -m unittest discover -s tests -v
node --test tests/test_app_logic.mjs
```

- 改动 `WeReadKanbanCore` 纯逻辑时，在 `tests/test_app_logic.mjs` 补充对应单测。
- 改动 `serve.py` 转发或错误处理时，在 `tests/test_serve.py` 补充对应单测。
