# AGY Dashboard Plus v1.0.4 (`antigravity-dashboard`)

> [!NOTE]
> **Upstream Sync & Pricing Upgrade (`v1.0.4`):**
> Built by [`HelloWorldGitHub114/antigravity-dashboard`](https://github.com/HelloWorldGitHub114/antigravity-dashboard) on top of the MIT-licensed [`ShZbz/antigravity-dashboard`](https://github.com/ShZbz/antigravity-dashboard) (continuation of `antigrative-dashboard` by `AG Pulse contributors`), incorporating telemetry, quota forecasting, alerting, and cost-audit inspirations from [`ATtacK030130/antigrative-dashboard`](https://github.com/ATtacK030130/antigrative-dashboard), [`Lumidarin/agy-capsule`](https://github.com/Lumidarin/agy-capsule), [`yuhuan-dev/antigravity-usage-monitor`](https://github.com/yuhuan-dev/antigravity-usage-monitor), and [`QuantumNous/new-api`](https://github.com/QuantumNous/new-api).

> [!IMPORTANT]
> **Prebuilt 5-Platform Rust Native Binaries Included (`pulse-accel` & `ag-pulse-statusline`):**
> Both `antigravity-dashboard-1.0.4.zip` and `antigravity-dashboard-ide-1.0.4.vsix` bundle prebuilt `pulse-accel.<platform>-<arch>.node` native addons for all 5 platforms (`win32-x64`, `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`), and the ZIP also ships standalone `ag-pulse-statusline` binaries under `cli/bin/`. Runtime native acceleration can be disabled with `PULSE_DISABLE_NATIVE_ACCEL=1` for pure TypeScript fallback.

## What's New in v1.0.4

- **Gemini Helium Pricing & Unversioned Codename Merging (`src/shared/model-pricing.ts`, `src/shared/quota-forecast.ts`, `src/telemetry/context.ts`, `src/ui/usage-modal/palette.ts`):** adds built-in `Gemini Helium` pricing (`$1.5` in / `$0.075` cache read / `$1.5` cache write / `$7.5` out per 1M tokens) and `gemini` quota pool mapping, merges legacy `Gemini 4 Neon` and newer unversioned `Gemini Neon` (plus `Hydrogen`/`Carbon`/`Argon`/`Helium`) cleanly in Simple view, normalizes reversed Claude word orders, and adds 6 newly verified host placeholder aliases (`m427`, `m437`, `m461`, `m463`, `m299`, `m322`).
- **Request Log Cache-Miss Reason Badges (`src/telemetry/ledger/request-logs.ts`, `src/ui/usage-modal/request-logs.ts`):** flags low-hit (`< 50%`) and sharp-drop (`≥ 35pp`) requests with compact badges (`1st turn`, `Model switch`, `Compacted`, `Idle TTL`, `Prefix/Evicted`) and rich hover diagnostics.
- **Token Unit Switcher (`K/M/B` / `万/亿` / `Auto`):** persisted `tokenUnit` selector in the sidebar settings popover updates token formatting live across sidebar, Usage Modal, inline bar, and MCP Usage App.
- **Accuracy & Stability Fixes (`src/telemetry/ledger/project-stats.ts`, `src/telemetry/metrics/trajectory.ts`, `src/ui/inline-widget/*`):** global cross-file `record.id` deduplication eliminates `/swarm fork` double-counting in Project Stats; post-`/compact` context prefers official dropped `contextWindowUsage` (`> 10%` drop) while guarding non-compaction `CHECKPOINT` steps; inline composer probe revalidates layout geometry on DOM mutations.

## Included from v1.0.3

- **Click-to-Focus Zoom on Quota Trend Chart (`src/ui/usage-modal/{quota-trend,quota-trend-helpers}.ts`):** click any point on a crowded 7-day (`168h`) or `5h` remaining-quota curve to focus cleanly into the surrounding window (`16h` for weekly, `1.5h` for 5h) with fine-grained `MM/DD HH:mm` / `HH:mm` X-axis ticks.
- **Long-Image Drag Pan & Non-Hijacking Wheel Zoom:** while zoomed in, hold left mouse button to pan horizontally across the full cycle and scroll directly over the chart to adjust zoom level — while staying 100% transparent to normal vertical page scrolling when unzoomed (or once zoomed back out to full view), alongside double-click reset and `− / + / Reset` header controls.
- **Crisp Aspect Layout & Nearest-Point Snapping:** locks the chart at an aspect-safe `176px` height and snaps hover tooltips to the nearest visible sample point (or forecast endpoint) so dense drop clusters are easy to inspect.

## Included from v1.0.2

- **Passive Remaining Quota Trend & Forecast Card (`quota-history.json`, `src/ui/usage-modal/quota-trend.ts`):** passively records `5h` and `weekly` remaining quota snapshots from existing local cache reads (zero active quota polling, RLE plateau compression, 35-day retention) and renders a collapsible curve with a dashed linear exhaustion forecast inside `Usage Details`.
- **One-Click Jump from Sidebar Quota Rows (`src/ui/panel-webview/quota-section.ts`):** click any `Weekly` or `5h` quota bar in the sidebar popover to jump straight to `Usage Details → Quota Cycle` for that pool & window with the trend chart expanded.
- **Updated Display Name (`plugin.json`):** displays as `AGY Dashboard Plus · 全能用量看板` while preserving plugin ID `antigravity-dashboard` and existing local data paths for seamless upgrades.

## Included from v1.0.1

- **Inline Cache Card USD Cost Summary (`src/telemetry/ledger/backfill.ts`, `src/ui/inline-widget/mount-dom.ts`):** include cached `todayCost` and `monthCost` inside compact `usageTotals` polling payloads so today and monthly API USD estimates render accurately without opening the full Usage Modal.
- **Conservative Quota Polling (`src/telemetry/store/metrics-store.ts`):** keep all automatic background quota refreshes strictly on passive local `language_server` cache reads (`RetrieveUserQuotaSummary` without `forceRefresh`), reserving `forceRefresh: true` exclusively for explicit user-triggered refreshes with a 30-second cooldown.

## Included from v1.0.0

- **Full-Page MCP Token Usage App & Sidebar Memory Hygiene (`src/mcp/*`, `src/ui/mcp-usage-app/*`, `mcp_config.json`, `src/ui/panel-webview/*`, `src/telemetry/preview-server.ts`):**
  - Exposes `open_usage_dashboard`, `query_usage_stats`, `get_quota_and_session`, and extended app actions (`get_quota_cycle`, `get_request_logs`, `get_client_sources`, `get_safety_audit`) as a single-file MCP App (`ui://antigravity-dashboard/usage.html`, `< 1 MiB`) with idle cache teardown (`90s`).
  - Lazy-loads the usage dashboard bundle (`/usage-ui.js`) on demand, skips redundant usage payloads during 2.2s closed-modal polling (`includeUsage: false` + `usageTotals`), prunes idle trajectory/transcript caches, and hardens installer pruning (preserving user data, prebuilt native addons, and fixing Windows broken-junction replacement).
- **Per-Request Token & Cost Log (`src/telemetry/ledger/request-logs.ts`, `src/ui/usage-modal/request-logs.ts`):**
  - Inspect individual requests with date range, model, cache hit level filtering, reverted-turn tagging, pagination, and per-request API cost breakdown.
- **Quota Reset Cycles & Exhaustion Linear Forecasting (`src/telemetry/ledger/quota-cycles.ts`, `src/shared/quota-forecast.ts`, `src/ui/panel-webview/quota-section.ts`):**
  - Tracks real `5h` and `weekly` quota cycle boundaries, shows per-cycle usage slices and hourly patterns, and estimates remaining burn-rate time-to-exhaustion directly in the header rings & details view.
- **API Equivalent USD Cost & Custom Pricing Overrides (`src/shared/model-pricing.ts`, `src/ui/usage-modal/pricing-modal.ts`):**
  - Calculates estimated API USD cost across KPI cards, charts, tables, and request logs with an interactive `$` pricing override modal persisted in `preferences.json`.
- **Client Source Breakdown & Read-Only Safety Audit (`src/telemetry/ledger/{client-sources,safety-monitor}.ts`, `src/ui/usage-modal/overview-insights.ts`):**
  - Breaks down token and cost distribution by `Antigravity App`, `Antigravity IDE`, `Antigravity CLI`, and `Remote`, alongside an incremental read-only log monitor summarizing `sir_flash_lite`, `sonar`, and HTTP `429` burst signals across `5h` / `24h` / `7d` windows.
- **Details Layout, Hourly Trend & Account Hygiene (`src/ui/usage-modal/*`, `src/telemetry/store/session-runner.ts`, `src/telemetry/ledger/accounts.ts`, `src/telemetry/main.ts`):**
  - Locks Details pickers, period switcher (`日 / 周 / 月 / 额度周期 / 自定义`), and calendar jump range selector in a fixed two-row layout; defaults the hourly spline to rolling 24 hours (`近24小时`) with `今日分布` and `作息分布` views; displays full `1..31` daily ticks cleanly; removes the collapsed historical-models toggle so only active-range models appear; guards non-Vertex profiles from synthesizing empty `vertex:` phantom accounts; and migrates legacy `antigravity-pulse` data losslessly on first launch.

## Downloads & Installation

- **App / CLI / MCP Plugin:** `antigravity-dashboard-1.0.4.zip` and `antigravity-dashboard-1.0.4.zip.sha256`
- **Standalone Antigravity IDE:** `antigravity-dashboard-ide-1.0.4.vsix` and `antigravity-dashboard-ide-1.0.4.vsix.sha256`
- **Install via AGY Market CLI:**
  ```bash
  npx --yes github:azwosile/agy-market add https://github.com/HelloWorldGitHub114/antigravity-dashboard
  ```

> [!IMPORTANT]
> **Independent Identity:** The plugin ID is `antigravity-dashboard` and the standalone IDE extension ID is `HelloWorldGitHub114.antigravity-dashboard-ide`. Existing `antigravity-pulse` local usage ledgers and history are copied losslessly on first run while keeping the original folder untouched as backup.

Details: [full changelog](CHANGELOG.md) · [English README](README.md) · [IDE guide](ide/README.md) · [usage accounting](docs/USAGE.md) · [update verification](docs/UPDATES.md).

---

## 中文发布说明（v1.0.4）

> [!NOTE]
> **上游同步与模型定价升级（`v1.0.4`）：**
> 本版本由 [`HelloWorldGitHub114/antigravity-dashboard`](https://github.com/HelloWorldGitHub114/antigravity-dashboard) 基于 MIT 协议开源项目 [`ShZbz/antigravity-dashboard`](https://github.com/ShZbz/antigravity-dashboard)（原 `antigrative-dashboard` / `AG Pulse contributors`）独立增强维护，并参考吸收了 [`ATtacK030130/antigrative-dashboard`](https://github.com/ATtacK030130/antigrative-dashboard)、[`Lumidarin/agy-capsule`](https://github.com/Lumidarin/agy-capsule)、[`yuhuan-dev/antigravity-usage-monitor`](https://github.com/yuhuan-dev/antigravity-usage-monitor) 与 [`QuantumNous/new-api`](https://github.com/QuantumNous/new-api) 的设计思路。

> [!IMPORTANT]
> **已内置 5 平台预编译 Rust 原生加速库：**
> `antigravity-dashboard-1.0.4.zip` 与 `antigravity-dashboard-ide-1.0.4.vsix` 均完整打包 `win32-x64`、`darwin-arm64`、`darwin-x64`、`linux-x64`、`linux-arm64` 五平台的 `pulse-accel.<platform>-<arch>.node` 原生模块，ZIP 内 `cli/bin/` 同步提供独立 `ag-pulse-statusline` 状态栏可执行文件。可通过 `PULSE_DISABLE_NATIVE_ACCEL=1` 随时切回纯 TypeScript 模式。

### v1.0.4 新增内容

- **Gemini Helium 完整定价与无版本号代号合并**：新增 `Gemini Helium` 内置单价（输入 `$1.5` / 缓存读 `$0.075` / 缓存写 `$1.5` / 输出 `$7.5` / 1M Token）并归入 `gemini` 额度池；简易视图自动合并历史 `Gemini 4 Neon` 与新版 `Gemini Neon`（及 `Hydrogen` / `Carbon` / `Argon` / `Helium`）避免图表分裂，同时规范化 `Claude 5.5 Opus` 倒序写法并补齐 6 个实测占位符映射（`m427`、`m437`、`m461`、`m463`、`m299`、`m322`）。
- **请求日志「缓存未命中原因」标注**：针对低命中（`< 50%`）或骤降（`≥ 35%`）请求，按同会话上下文自动标注 `首轮` / `切模型` / `上下文压缩` / `空闲过期` / `前缀变动/驱逐` 紧凑徽章与悬停详情。
- **Token 单位切换（`K/M/B` / `万/亿` / `跟随语言`）**：在侧边栏齿轮设置中可一键切换并持久化，实时同步覆盖侧边栏、用量统计弹窗、输入框底栏与 MCP 独立统计页。
- **准确度与稳定性加固**：项目统计升级全局跨文件 `record.id` 去重，修复 `/swarm fork` 分叉会话重复计费；`/compact` 后优先读取官方已回落（`> 10%`）的 `contextWindowUsage` 并防止普通 `CHECKPOINT` 误报；移植输入框 DOM/几何变动重验逻辑提升挂载稳定性。

### v1.0.3 新增内容

- **周额度趋势「点击聚焦放大」**：在 7 天（168 小时）或 5h 剩余额度折线图上单击任意节点，即可围绕该时刻聚焦摊开（周窗口 16 小时 / 5h 窗口 1.5 小时），X 轴刻度自动细化到 `MM/DD HH:mm` 或 `HH:mm`。
- **长图拖拽浏览与防误触滚轮缩放**：进入放大状态后支持左键按住左右拖动平移全周期、鼠标滚轮直接调整缩放大小，同时搭配双击还原与右上角 `− / + / 还原` 控制；平时未放大（或滚轮缩回全貌后）完全不拦截滚轮，保证正常上下滚页面顺滑不卡顿。
- **固定 `176px` 防拉伸布局与密集点精准吸附**：修复冷打开时的纵向高度拉伸问题，并改为按水平距离吸附最近真实采样点，密集掉额区也能准确指中读数。

### v1.0.2 新增内容

- **零轮询本地缓存「剩余额度趋势」折线与预测卡片**：基于既有本地额度缓存被动采样记录 `5h` 与 `weekly` 剩余比例（含 `100%` 重置点、RLE 平台压缩、10 分钟心跳与 35 天自动裁剪），在「用量详情」内提供可折叠的剩余额度走势图与线性耗尽预测虚线，全程不额外触发主动额度请求。
- **侧边栏配额卡片一键直达**：点击侧边栏悬浮配额条中的任意「周额度 / 5 小时」条目，可直接打开「用量详情 → 额度周期」并自动聚焦到对应池子的剩余额度趋势图。
- **展示名称升级**：扩展展示名更新为 `AGY Dashboard Plus · 全能用量看板`，底层插件 ID（`antigravity-dashboard`）与本地账本路径保持不变，老用户可无痛升级。

### v1.0.1 修复与加固

- **底部悬停卡片等效花费修复**：轻量轮询汇总 `usageTotals` 同步附带带单价缓存感知的 `todayCost` 与 `monthCost`，关闭用量弹窗时今日与本月美元估算也能准确展示。
- **后台额度轮询保守化**：所有后台自动同步全部收口为仅被动读取本地 `language_server` 缓存（不附带 `forceRefresh: true` 穿透上游），仅保留人工点击显式刷新的上游核实并设置 30 秒冷却期。

### v1.0.0 核心特性一览

- **全屏 MCP Token Usage 面板与内存瘦身**：新增 stdio MCP Server 与单文件全屏页面（`ui://antigravity-dashboard/usage.html`，`< 1 MiB`），完整接入请求日志、额度周期、客户端来源与安全审查 4 项扩展接口，空闲 90 秒自动回收内存；侧边栏改用按需懒加载 `/usage-ui.js` 与轻量轮询，大幅降低日常驻留内存，并加固跨平台安装清理逻辑（Windows 失效目录联接安全覆盖、保留用户数据与预编译原生库）。
- **逐条请求明细日志**：支持按今日 / 7 天 / 30 天 / 全部 / 自定义日期区间、模型与缓存命中档位筛选及分页查看每条请求的 Token 明细、回退状态标记与折算成本。
- **真实额度周期与耗尽预测**：持久化记录 `5h` 与 `weekly` 实际额度重置周期边界，支持按真实重置窗口切片统计用量，并在顶部圆环与悬停浮层中提供基于近期消耗速率的线性耗尽时间预测。
- **API 等效美元定价与自定义单价**：KPI 卡片、图表、统计表与请求日志均展示折算美元参考成本，顶栏支持打开 `$` 定价弹窗按模型自定义输入/输出/缓存读写单价并持久化保存。
- **客户端来源分布与只读安全审查**：总览页新增 `App / IDE / CLI / Remote` 来源拆解卡片，以及零写入只读增量日志安全审计模块（统计 `5h / 24h / 7d` 内 `sir_flash_lite`、`sonar`、`429` 突发限流事件）。
- **明细布局、小时趋势与账号体验优化**：锁定明细双行顶部控制栏避免切换周期时 UI 跳变；小时分布曲线默认展示滚动 `近24小时` 并支持切换 `今日分布` / `作息分布`；月度柱状图展示 `1..31` 完整日期刻度；图例取消折叠直接显示当前区间所有有用量模型；修复非 Vertex 普通环境瞬间缺少邮箱时误造 `vertex:` 空账号的问题；首次切换品牌数据目录时自动无损迁移原 `antigravity-pulse` 历史账本与会话缓存。

### 下载产物与安装方式

- **App / CLI / MCP 插件：** `antigravity-dashboard-1.0.4.zip`、`antigravity-dashboard-1.0.4.zip.sha256`
- **独立 Antigravity IDE：** `antigravity-dashboard-ide-1.0.4.vsix`、`antigravity-dashboard-ide-1.0.4.vsix.sha256`
- **通过 AGY Market 一键安装：**
  ```bash
  npx --yes github:azwosile/agy-market add https://github.com/HelloWorldGitHub114/antigravity-dashboard
  ```

更多说明请参阅 [CHANGELOG.md](CHANGELOG.md)、[中文 README](README.zh-CN.md) 与 [ide/README.md](ide/README.md)。
