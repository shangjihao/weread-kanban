# 微信读书年度看板 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建一个零外部依赖的单页 HTML 微信读书年度看板应用及极简本地代理脚本，支持全量/增量安全同步（拉完即清空密钥）、年度总览、12 个月柱状图点击联动书籍排行、忽略书籍、手动补录以及按年导出独立只读单页 HTML。

**Architecture:** `serve.py`（Python 3 标准库）负责绑定 `127.0.0.1` 托管 `index.html` 并将 `/api/weread` 透明转发至 `https://i.weread.qq.com/api/agent/gateway`（纯内存透传、不落盘、不打印密钥）。`index.html` 内联全部样式、纯 SVG 月度柱状图与核心数据引擎，数据持久化至浏览器 `localStorage`，所有统计由原始数据 + 忽略列表 + 手动补录实时计算；导出单年 HTML 时将当前年份脱敏快照（物理剔除已忽略书籍）注入自包含模板生成只读单文件。

**Tech Stack:** 原生 HTML5 / CSS3 / Vanilla ES2020 JavaScript（零 CDN 依赖）、内联 SVG 图表、Python 3 标准库（`http.server`、`urllib.request`、`unittest`）、Node.js（可选，用于运行纯 JS 引擎单元测试）。

**Spec:** [2026-12-17-weread-kanban-design.md](file:///Users/jimall/Codes/weread-kanban/docs/superpowers/specs/2026-12-17-weread-kanban-design.md)

## Global Constraints

- 每次微信读书接口请求 body 顶层平铺 `api_name`、`"skill_version": "1.0.4"` 及业务参数，绝不包裹在 `params` 内。
- 所有阅读时长字段按**秒**处理，统一格式化为 `X小时Y分钟`（不足 1 小时显示 `Y分钟`）；`dayAverageReadTime` 为自然日均时长。
- 回包包含 `upgrade_info` 时必须在界面显著提示 `upgrade_info.message`。
- 密钥安全：`WEREAD_API_KEY` 仅在同步函数局部变量中短暂存在，`try / finally` 立即清空输入框与内存变量，绝不写入 `localStorage`、`sessionStorage`、Cookie、日志或导出文件。
- 按年导出的 HTML 必须为 100% 独立只读单文件，物理剔除已忽略书籍与其他年份数据，保留点击 12 个月柱状图切换当月书籍排行的交互能力。

## Review Focus

- **同步中断或鉴权失败**：API Key 错误或网络中断时，`finally` 仍必须清空密钥输入框，且不能破坏本地已有的历史缓存数据。
- **增量同步跨年/缺月边界**：上次同步在去年 11 月、本次同步在次年 2 月时，增量同步必须自动补齐去年 11–12 月和今年 1–2 月及两个年份的年度数据，而非只拉当月。
- **忽略同一本书的多种形态**：电子书（`book:<bookId>`）与有声书/专辑（`album:<albumId>`）均需正确识别唯一键，忽略后同时从年度和月度总时长、柱状图和排行中扣减，且总时长不会出现负数。
- **手动补录跨月合并与删除**：同一本书在同一年不同月份手动补录多条记录时，月度排行按月显示、年度排行按书名+作者合并总时长，删除单条后月/年统计即时回退。
- **导出单年 HTML 的安全性与转义**：书名或作者包含 `</script>` 或特殊 HTML 字符时，内嵌 JSON 快照与页面渲染不能发生 XSS 或破坏 `<script>` 标签闭合。

---

### Task 1: 本地零依赖转发服务 (`serve.py`) 与单元测试

**Files:**
- Create: `serve.py`
- Test: `tests/test_serve.py`

**Interfaces:**
- Produces:
  - `GET /` -> 返回 `index.html`（`text/html; charset=utf-8`）
  - `GET /api/health` -> 返回 `200 {"ok": true, "proxy": "/api/weread"}`
  - `POST /api/weread` -> 透传 `Authorization` 请求头与 JSON body 到 `https://i.weread.qq.com/api/agent/gateway`，返回上游状态码与 JSON；不打印/落盘 `Authorization`
  - `forward_weread_request(body_bytes: bytes, auth_header: str, opener=...) -> tuple[int, bytes, str]`

- [ ] **Step 1: 编写 `tests/test_serve.py` 单元测试**
  - 测试 `forward_weread_request`：正确转发 `Authorization` 与 JSON body 到 `https://i.weread.qq.com/api/agent/gateway` 并返回上游 JSON；
  - 测试缺少 `Authorization` 时返回 `400` JSON 错误；
  - 测试上游网络/HTTP 异常时返回明确中文错误 JSON，且错误信息不包含密钥内容；
  - 测试日志输出方法 `log_message` 不泄露任何请求头/密钥。
- [ ] **Step 2: 运行测试确认初始失败**
  - Run: `python3 -m unittest tests/test_serve.py -v`
  - Expected: FAIL (`ModuleNotFoundError: No module named 'serve'`)
- [ ] **Step 3: 实现 `serve.py`**
  - 使用 Python 3 标准库实现 `ThreadingHTTPServer`（绑定 `127.0.0.1`，默认端口 `8787`，支持 `--port` 参数与 `PORT` 环境变量），实现 `/`, `/api/health`, `/api/weread` 及 `forward_weread_request`。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `python3 -m unittest tests/test_serve.py -v`
  - Expected: All tests PASS.

---

### Task 2: 单页应用 (`index.html`) — 核心引擎、UI 与单年 HTML 导出

**Files:**
- Create: `index.html`
- Test: `tests/test_app_logic.mjs`

**Interfaces:**
- Consumes: `POST /api/weread`（可选自定义端点）与 `GET /api/health`
- Produces:
  - `index.html`（内联 CSS、SVG 图表与 JS 模块，暴露 `window.WeReadKanbanCore` 供自动化验证纯函数）：
    - `formatDuration(seconds: number) -> string`
    - `planSyncTargets(overall, existingYears, syncedAt, mode, nowDate) -> { yearsToFetch: number[], monthsToFetch: Array<{year, month}> }`
    - `computeYearView(state, year) -> { summary, months[12], annualRanking, monthRankings, adjustments }`
    - `buildExportSnapshot(state, year) -> object`（仅含当年脱敏后数据，物理剔除已忽略书籍，不含任何密钥）
    - `buildExportHtml(documentHtml, snapshot) -> string`（安全转义 `</script>`，生成独立只读单页 HTML）
  - 完整交互界面：
    - 顶部栏（标题、年份切换、同步状态、同步数据、手动添加、已忽略管理、导出本年 HTML、备份导入/导出）
    - 年度 KPI 卡片条（年度总时长、有效阅读天数、自然日均时长、阅读统计摘要）
    - 12 个月 SVG 柱状图（悬停提示、点击选中月份切换下方书籍排行、再次点击或点“返回全年”恢复年度排行）
    - 书籍排行列表（封面+首字彩色兜底、有声书/手动补录角标、比例进度条、时长、忽略/删除操作）
    - 同步弹窗（默认增量/可切全量、密码输入框、`finally` 强制清空密钥、实时进度条、`upgrade_info` 提示）
    - 手动添加弹窗（年份、月份、书名带书架联想、作者、小时+分钟、分类、是否读完）
    - 已忽略书籍管理弹窗（一键恢复）
    - 空状态引导（同步数据 + 加载示例数据预览）

- [ ] **Step 1: 实现 `index.html` 完整单页应用**
  - 严格按瓷白与靛蓝（`#F6F8FB` / `#FFFFFF` / `#14213D` / `#1B88EE` / `#0EA5A4`）设计系统与 `frontend-design` 规范实现。
  - 确保纯计算函数区块边界清晰，且导出逻辑使用安全 JSON 序列化（转义 `<` 为 `\u003c` 防止 `</script>` 注入）。
- [ ] **Step 2: 编写 `tests/test_app_logic.mjs` 单元测试核心引擎**
  - 从 `index.html` 提取核心脚本并在 VM 沙箱中测试：
    - `formatDuration` 边界值（0、59、60、3600、5460 秒）；
    - `planSyncTargets` 全量同步 vs 增量同步（含跨年/缺月边界场景）；
    - `computeYearView`：忽略电子书与有声书后年/月总时长扣减与非负保护、同书跨月手动补录在年排行合并与月排行独立展示、删除补录后回退；
    - `buildExportSnapshot` 与 `buildExportHtml`：确认已忽略书籍被物理剔除、无其他年份数据、无任何 `wrk-` 密钥、且书名含 `</script>` 时安全转义。
- [ ] **Step 3: 运行核心引擎测试确认通过**
  - Run: `node --test tests/test_app_logic.mjs`
  - Expected: All tests PASS.

---

### Task 3: 使用文档 (`README.md`) 与端到端验证

**Files:**
- Create: `README.md`

- [ ] **Step 1: 编写 `README.md`**
  - 说明启动命令（`python3 serve.py`）、全量/增量同步流程、密钥安全机制、忽略与手动补录说明、以及按年导出独立只读 HTML 的方法。
- [ ] **Step 2: 运行全部单元测试与语法检查**
  - Run: `python3 -m unittest discover -s tests -v` 和 `node --test tests/test_app_logic.mjs`
  - Expected: 全部通过，零错误。
- [ ] **Step 3: 启动本地服务并进行端到端验证**
  - 验证 `serve.py` 正常响应 `/` 与 `/api/health`，并在浏览器中加载示例数据验证：年份切换、点击月份柱状图切换书籍排行、忽略/恢复书籍、手动添加/删除书籍、以及导出单年只读 HTML 的完整闭环。
