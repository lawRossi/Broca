# 真实页面 smoke 报告（自动生成，R3.3）

对象：`broca-web/frontend` 生产构建（`.smoke-dist`），Chromium，后端 /api 与 socket 全部拦截（无真实后端、无真实端口）。
覆盖：10 页面 × 3 视口 = 30 次加载。

- console.error / pageerror：**0** 条加载有问题（目标 0）。
- 横向溢出（scrollWidth > clientWidth）：**0** 条超容差（明细见下表）。

| 页面 | 路径 | 视口 | 矩阵行 | theme | scroll/client | overflow | console errors |
|---|---|---|---|---|---|---:|---:|
| root-default-session | `/` | mobile | I01 I02 I03 | light | 375/375 | 0 | 0 |
| legacy-sessions | `/sessions` | mobile | I02 | light | 375/375 | 0 | 0 |
| chat | `/chat` | mobile | I01 I02 I09 I14 I15 I16 | light | 375/375 | 0 | 0 |
| chat-session | `/chat/s-1` | mobile | I04 I05 I06 I08 I09 | light | 375/375 | 0 | 0 |
| home | `/home` | mobile | I01 | light | 375/375 | 0 | 0 |
| tasks | `/tasks` | mobile | I11 | light | 375/375 | 0 | 0 |
| jobs | `/jobs` | mobile | I11 | light | 375/375 | 0 | 0 |
| files | `/files` | mobile | I16 | light | 375/375 | 0 | 0 |
| crews | `/crews` | mobile | I12 | light | 375/375 | 0 | 0 |
| settings | `/settings` | mobile | I13 I14 | light | 375/375 | 0 | 0 |
| root-default-session | `/` | tablet | I01 I02 I03 | light | 768/768 | 0 | 0 |
| legacy-sessions | `/sessions` | tablet | I02 | light | 768/768 | 0 | 0 |
| chat | `/chat` | tablet | I01 I02 I09 I14 I15 I16 | light | 768/768 | 0 | 0 |
| chat-session | `/chat/s-1` | tablet | I04 I05 I06 I08 I09 | light | 768/768 | 0 | 0 |
| home | `/home` | tablet | I01 | light | 768/768 | 0 | 0 |
| tasks | `/tasks` | tablet | I11 | light | 768/768 | 0 | 0 |
| jobs | `/jobs` | tablet | I11 | light | 768/768 | 0 | 0 |
| files | `/files` | tablet | I16 | light | 768/768 | 0 | 0 |
| crews | `/crews` | tablet | I12 | light | 768/768 | 0 | 0 |
| settings | `/settings` | tablet | I13 I14 | light | 768/768 | 0 | 0 |
| root-default-session | `/` | desktop | I01 I02 I03 | light | 1440/1440 | 0 | 0 |
| legacy-sessions | `/sessions` | desktop | I02 | light | 1440/1440 | 0 | 0 |
| chat | `/chat` | desktop | I01 I02 I09 I14 I15 I16 | light | 1440/1440 | 0 | 0 |
| chat-session | `/chat/s-1` | desktop | I04 I05 I06 I08 I09 | light | 1440/1440 | 0 | 0 |
| home | `/home` | desktop | I01 | light | 1440/1440 | 0 | 0 |
| tasks | `/tasks` | desktop | I11 | light | 1440/1440 | 0 | 0 |
| jobs | `/jobs` | desktop | I11 | light | 1440/1440 | 0 | 0 |
| files | `/files` | desktop | I16 | light | 1440/1440 | 0 | 0 |
| crews | `/crews` | desktop | I12 | light | 1440/1440 | 0 | 0 |
| settings | `/settings` | desktop | I13 I14 | light | 1440/1440 | 0 | 0 |

## 历史缺陷（R3.5 已修复，回归由本 spec 的断言守住）

- **D4** `/settings` 375px 横向溢出：共享 `UiTabs` 标签条原为 `flex-wrap: nowrap` 且无滚动容器（`scrollWidth 399 / 375`）。
  R3.5 把标签条改成横向滚动容器（`overflow-x: auto` + 隐藏滚动条 + 按钮 `flex: 0 0 auto`），实测 `375/375`；容差已从 24px 收紧为 **0**。
- **D6** Web Task/Job 详情不可达：`views/{Tasks,Jobs}.vue` 原只挂列表屏，`openTask()` 只改 query，`task-detail-screen` 计数为 0。
  R3.5 改为「query 即真相」：`?task_id=` / `?job_id=` 存在时挂载共享 `TaskDetailScreen` / `JobDetailScreen`（含深链），本 spec 断言面板数 ≥ 1 且详情请求恰好 1 次。
- **D10** Web 壳层未 token 化：`styles/index.css` 原用 `--color-gray-*` 调色板，深色主题下 `body` 背景仍是 `rgb(248, 250, 252)`。
  R3.5 把 `body` 与标题改用 `--broca-color-bg` / `--broca-color-fg`，本 spec 断言深色下壳层背景为 `rgb(15, 23, 42)`、前景为 `rgb(226, 232, 240)`。

## 交互断言

- `first-frame-theme` → {"state":{"attrSetAt":"dark","firstChildAt":{"theme":"dark","count":1}},"theme":"dark","tokens":{"bg":"#0f172a","fg":"#e2e8f0"}}
- `sessions` → {"calls":["GET /api/session/sessions?skip=0&limit=20","GET /api/session/s-1/agents","GET /api/session/s-1","GET /api/session/s-1/stats","GET /api/session/s-1/runner/status","POST /api/session/sessions","GET /api/session/sessions?skip=0&limit=20","GET /api/session/sessions?skip=0&limit=20","GET /api/session/s-1","GET /api/session/s-1/agents","GET /api/session/s-1","GET /api/session/s-1/stats","GET /api/session/s-1/runner/status","DELETE /api/session/s-1","GET /api/session/sessions?skip=0&limit=20","GET /api/session/s-1/agents","GET /api/session/s-1","GET /api/session/s-1/stats","GET /api/session/s-1/runner/status"]}
- `message-search` → {"calls":["GET /api/session/s-1/messages/search/filters","GET /api/session/s-1/messages/search?order=desc&skip=0&limit=20"]}
- `capabilities-web` → {"attach":"upload-adapter","voice":"websocket-asr","filePicker":"hidden"}
- `paste-attachment` → {"preview":"🖼️\npasted-1795919343212.png\n4 B - 已上传\n✕","uploads":["POST /api/files/upload"]}
- `image-lightbox` → {"thumb":{"x":348,"y":220,"width":158.796875,"height":99.984375},"enlarged":{"x":320,"y":250,"width":640,"height":400}}
- `voice-input` → {"status":"⚠️\n麦克风权限被拒绝\n✕"}
- `task-job-pages` → {"taskRows":1,"jobRows":1,"taskDetailRequested":true,"taskDetailPanelsRendered":1,"taskDeepLinkPanels":1,"jobDetailPanelsRendered":1}
- `theme-switch` → {"before":"light","after":"dark","tokens":{"bg":"#0f172a","stored":"dark"},"selectors":1}
- `element-computed-styles` → {"light":{"theme":"light","shell":{"bodyBackground":"rgb(245, 247, 250)","bodyColor":"rgb(48, 49, 51)"},"workspace":{"display":"flex","flexDirection":"column","gap":"normal","minWidth":"auto","maxWidth":"none","padding":"0px","gridTemplateColumns":"none","backgroundColor":"rgba(0, 0, 0, 0)","color":"rgb(48, 49, 51)","borderTopColor":"rgb(226, 232, 240)","borderRadius":"0px"},"body":{"display":"grid","flexDirection":"row","gap":"12px","minWidth":"auto","maxWidth":"1536px","padding":"8px","gridTemplateColumns":"272px 856px 272px","backgroundColor":"rgba(0, 0, 0, 0)","color":"rgb(48, 49, 51)","borderTopColor":"rgb(226, 232, 240)","borderRadius":"0px"},"side":{"display":"flex","flexDirection":"row","gap":"normal","minWidth":"0px","maxWidth":"none","padding":"8px","gridTemplateColumns":"none","backgroundColor":"rgb(255, 255, 255)","color":"rgb(48, 49, 51)","borderTopColor":"rgb(228, 231, 237)","borderRadius":"8px"},"inputAction":{"display":"flex","flexDirection":"row","gap":"8px","minWidth":"auto","maxWidth":"none","padding":"8px 16px","gridTemplateColumns":"none","backgroundColor":"rgb(245, 108, 108)","color":"rgb(255, 255, 255)","borderTopColor":"rgba(0, 0, 0, 0)","borderRadius":"4px"},"inputActionKind":"stop","inputActionIsShared":true},"dark":{"theme":"dark","shell":{"bodyBackground":"rgb(15, 23, 42)","bodyColor":"rgb(226, 232, 240)"},"workspace":{"display":"flex","flexDirection":"column","gap":"normal","minWidth":"auto","maxWidth":"none","padding":"0px","gridTemplateColumns":"none","backgroundColor":"rgba(0, 0, 0, 0)","color":"rgb(226, 232, 240)","borderTopColor":"rgb(226, 232, 240)","borderRadius":"0px"},"body":{"display":"grid","flexDirection":"row","gap":"12px","minWidth":"auto","maxWidth":"1536px","padding":"8px","gridTemplateColumns":"272px 856px 272px","backgroundColor":"rgba(0, 0, 0, 0)","color":"rgb(226, 232, 240)","borderTopColor":"rgb(226, 232, 240)","borderRadius":"0px"},"side":{"display":"flex","flexDirection":"row","gap":"normal","minWidth":"0px","maxWidth":"none","padding":"8px","gridTemplateColumns":"none","backgroundColor":"rgb(30, 41, 59)","color":"rgb(226, 232, 240)","borderTopColor":"rgb(71, 85, 105)","borderRadius":"8px"},"inputAction":{"display":"flex","flexDirection":"row","gap":"8px","minWidth":"auto","maxWidth":"none","padding":"8px 16px","gridTemplateColumns":"none","backgroundColor":"rgb(248, 113, 113)","color":"rgb(15, 23, 42)","borderTopColor":"rgba(0, 0, 0, 0)","borderRadius":"4px"},"inputActionKind":"stop","inputActionIsShared":true}}
- `real-page-vitals` → {"runs":[{"fcpMs":124,"lcpMs":124,"cls":0.0021294845853159295,"domContentLoadedMs":37.30000001192093,"transferSizeKb":1,"resourceCount":21},{"fcpMs":48,"lcpMs":48,"cls":0.005455173068576389,"domContentLoadedMs":26.5,"transferSizeKb":1,"resourceCount":21},{"fcpMs":44,"lcpMs":44,"cls":0.005455173068576389,"domContentLoadedMs":23.899999976158142,"transferSizeKb":1,"resourceCount":21}]}
