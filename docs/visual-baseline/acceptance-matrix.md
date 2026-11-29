# Phase 4 双端验收矩阵（唯一汇总，**已按 R3 重判**）

> **R3.5 收口更新（最新）**：R3.3 暴露的 4 个缺陷已全部修好并由 smoke 断言守住 —— `D6`（Web Task/Job 详情不可达）改查询串挂载共享详情屏、`D4`（`/settings` 375px 溢出 24px）改 `UiTabs` 横向滚动容器、`D10`（深色主题壳层仍浅色）改 `body`/标题使用 `--broca-color-*`、`D9`（撤销/重做无单测）补 `realtime.undo.test.ts`。因此 **I11 · Web 由 `FAIL` 转 `PASS`，`FAIL = 0`，门禁放行**；`D4/D9/D10` 三格同步转为 `PASS`。修复前的判定与证据留在 §5 以便追溯。
>
> **本文件由 R3.3（Task「真实冒烟终验与矩阵重判」）重写**。重判前状态：32 格全部写 `PASS`，真实的偏差被搬到「偏差登记」表里、不在格子里标注（Phase 4 评审 Critical#7 指出的问题：格子藏差异）。本次按真实页面证据逐格重判，差异直接写进单元格（`PASS-WITH-DIFF(Dn)`），并新增「判定来源」列说明每格证据的**类型与强度**。
>
> 判定三态：
>
> * `PASS` —— 有可复现证据（真实页面 smoke / 组件测试 / 平台测试），且无已知行为差异。
> * `PASS-WITH-DIFF(Dn)` —— 行为可用，但存在**已登记**的平台限制、布局缺陷或证据强度不足，`Dn` 指向本文 §差异登记 的条目（条目内给出文件锚点与后续动作）。
> * `FAIL` —— 真实页面证据表明该交互在某一端**不可达/不工作**。当前 `FAIL = 0`（R3.3 时曾是 1：I11 · Web / `D6`，已于 R3.5 修复），见 §门禁结论。
>
> **关于 issue 追踪（Phase 4 评审 Critical#7 / Phase 5 评审 Medium#6 要求明确）**：本仓库没有启用任何 issue tracker —— 仓库内不存在 issue 编号/链接记录，`gh` CLI 未安装（`command -v gh` 无输出），迁移期全程按用户约束不提交、不开 issue。因此计划里 `PASS-WITH-DIFF(issue#)` 的第三态**无法**填 issue 号，改为 `PASS-WITH-DIFF(Dn)` + 本文§差异登记的文件锚点。**不得**把 `Dn` 当作 issue 编号，也不得据此声称"差异已进 issue 跟踪"。
>
> 证据口径：`@broca/features` 共享组件/屏幕测试 + 两端 platform 测试 + **真实页面 smoke**（`broca-web/frontend/e2e/visual/smoke.spec.ts`：生产构建 `vite build && vite preview`，真实 `/api/**` 协议拦截 + socket 握手 mock，见 [`smoke/web-summary.md`](smoke/web-summary.md)）+ `pnpm verify:all` 静态/测试/构建/视觉门禁。Element Plus 已移除，UI 统一到 `@broca/ui`。
>
> 范围划分（沿用 Phase 4）：4.1/4.2 负责 I01–I10、I14–I16，4.3 负责 I11–I13（详见 [`phase4-4.3-acceptance.md`](phase4-4.3-acceptance.md)），4.4 汇总，5.2 只加证据不重判，**R3.3 重判**（本文件）。

## 1. 32 格重判

「判定来源」列只写**证据类**：`真实页面` = `smoke.spec.ts` 在生产构建上的断言；`组件` = `packages/features` 下共享组件/屏幕单测；`store` = 共享 store 单测；`平台` = `broca-web`/`broca-vscode` 平台适配测试；`视觉` = `verify:visual:web`（harness 基线 + axe + 计算样式）。

| # | 交互 | Web | VS Code | 判定来源（Web） | 判定来源（VS Code） | 差异 / 说明（锚点） |
|---|---|---|---|---|---|---|
| I01 | 登录 / 初始化 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：`/` → `/chat`（`local-login` → `sessions` 两次请求）；平台：`webPlatform.test.ts`、`pageRefresh.test.ts` | 平台：`platform/messenger.test.ts`、`platform/capabilities.test.ts`；`App.vue` 挂共享屏 | VS Code 侧无 GUI 证据（`D2`）；Web 无独立登录页，`/auth` 由 `localLogin` 直接带回 `/chat` |
| I02 | 会话抽屉开关与焦点 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：`/`、`/sessions` 抽屉面板可见（`smoke/web-interactions.json` → `sessions`）；组件：`screens/screens.test.ts`（Esc/遮罩关闭、焦点归还、mobile 全屏） | 组件：`screens/screens.test.ts`；shell：`shell/navTargets.test.ts` | `D2` |
| I03 | 创建 / 切换 / 删除会话 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：`POST /api/session/sessions` → 重取列表 → `DELETE /api/session/{id}` → 重取列表（`sessions` 交互记录 5 条调用） | 组件：`screens/screens.test.ts`；`screens/detail.test.ts`（删除成功后才 `goBack`） | `D2` |
| I04 | 发送消息与停止 | `PASS` | `PASS-WITH-DIFF(D2)` | 组件：`components/input/chatInput.test.ts`（submit / stop / 空输入）；真实页面只覆盖"输入区渲染 + 无 console 错误" | 组件：同上（共享组件） | `D2`；真实页面未走"发送后回显"（需要 socket 服务端 ack，smoke 只 mock 握手）→ 证据强度见 §3 |
| I05 | 工具调用展示 | `PASS` | `PASS-WITH-DIFF(D2)` | 组件：`components/message/message.capabilities.test.ts`（`tool-${name}` 富 slot、工具状态） | 组件：同上 | `D2` |
| I06 | 权限确认与 `request_resolved` | `PASS` | `PASS-WITH-DIFF(D2)` | 组件：`components/dialog/dialog.test.ts`（`PermissionDialog`）；store：`stores/c04-request-resolved.test.ts` | 组件/store：同上 | `D2`；`D5`（`ElMessageBox.prompt` 平台差异，见 [`phase3-3.2d-diff.md`](phase3-3.2d-diff.md)） |
| I07 | Agent 问答 | `PASS` | `PASS-WITH-DIFF(D2)` | 组件：`components/session/session.capabilities.test.ts`（AgentConfig 工具/技能加载）、`dialog.test.ts`（`AgentQueryDialog`） | 组件：同上 | `D2` |
| I08 | 撤销 / 重做 | `PASS` | `PASS-WITH-DIFF(D2)` | store：`stores/realtime.undo.test.ts`（R3.5 新增）断言 `sendUndo` → `undo` 通道 + turn 帧、`sendRedo` → `redo` 通道且省略字段不上线、传输失败只经 `feedback.error` 报一次；组件：`message.capabilities.test.ts`（action 条 `undo`/`retry`） | store/组件：同上（共享实现） | `D9` 已关闭（见 §2）；真实页面回显仍依赖 socket 服务端 ack（与 I04 同） |
| I09 | 消息搜索 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：打开搜索 → 输入 → `GET /api/session/s-1/messages/search?query=hello`（`message-search`）；组件：`chatSearchResults.test.ts`（安全高亮、分页） | 组件：同上 | `D2` |
| I10 | Diff 查看 | `PASS` | `PASS-WITH-DIFF(D2)` | 组件：`message.capabilities.test.ts`（有界 LCS 行 diff、变更文件分组） | 组件：同上 | `D2`；VS Code 原生 diff editor 未使用（Web 端声明 `diffEditor:false`，两端均走共享组件） |
| I11 | Task / Job 列表与详情 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：列表 `/tasks`、`/jobs` 各 1 行；点行 → `GET /api/task/t-1` **恰好 1 次** + `[data-testid="task-detail-screen"]` = 1；深链 `/tasks?task_id=t-1` 直接渲染同一面板；`job-open` → `[data-testid="job-detail-screen"]` = 1（`smoke/web-interactions.json` → `task-job-pages`） | 组件：`screens/detail.test.ts`（详情/loading/visible/emit）、`screens/routes.test.ts`、`shell/navTargets.test.ts`；`App.vue` 挂 `TaskDetailScreen`/`JobDetailScreen` | `D6` 已修复（R3.5）：`views/{Tasks,Jobs}.vue` 以 query 为真相挂载共享详情屏；`platform/index.ts` 的 `routeFor` 由 R3.4 前序改动使用 `screenRoute`。面板缺失/深链失效/请求数 ≠ 1 都会让 smoke 变红 |
| I12 | Crew DAG 与 YAML | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：`/crews` 渲染 + 0 console 错误；组件：`components/crew/crew.test.ts`（DAG 节点/点击、YAML 校验/错误/空态） | 组件：同上；YAML 走 HostBridge | `D2` |
| I13 | 设置保存 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：`/settings` 5 面板渲染、主题选择器唯一；组件：`settings.test.ts`（C10/C14 双写）、`fieldMap.test.ts`（50 字段） | 组件：同上 | `D4` 已修复（R3.5）：`UiTabs` 改横向滚动容器后 375 px 下 `scrollWidth 375 / clientWidth 375`（溢出 0），门禁容差已收紧为 **0**；`D2` |
| I14 | 主题切换与跟随 | `PASS` | `PASS-WITH-DIFF(D2)` | 真实页面：首帧 `data-broca-theme=dark` 早于首次渲染、dark token `#0f172a/#e2e8f0`、设置页切换落盘 `localStorage.broca_theme`、`.ui-button--primary` 元素级颜色随主题切换；平台：`theme-firstframe.test.ts`、组件：`themes/theme.test.ts`、`theme-tristate.test.ts` | 组件：`themes/theme-tristate.test.ts`（三态）；平台：`platform/capabilities.test.ts` | `D10` 已修复（R3.5）：壳层 `body`/标题改用 `--broca-color-bg`/`--broca-color-fg`，smoke 断言 light `rgb(248,250,252)`/`rgb(51,65,85)`、dark `rgb(15,23,42)`/`rgb(226,232,240)`；`D2`：VS Code 只有 `vscode-follow` 代理快照 |
| I15 | 语音输入 | `PASS-WITH-DIFF(D8)` | `PASS-WITH-DIFF(D2)` | 真实页面：`[data-testid="voice-button"]` 隐藏（Web 声明 `nativeAudio:false`，`CapabilityGate` 生效）；组件：`chatInput.capabilities.test.ts`（ASR start/stop/partial/错误） | 平台：`platform/capabilities.test.ts`（`VSCODE_CAPABILITIES` 全 true）；组件：`chatInput.capabilities.test.ts` | `D8`：Web 隐藏是**声明驱动**，非缺陷；`D2` |
| I16 | 文件上传 / 预览 | `PASS-WITH-DIFF(D8)` | `PASS-WITH-DIFF(D2)` | 真实页面：`/files` 渲染、原生选择器入口隐藏并出现 `file-picker-hidden` 兜底（`nativeFilePicker:false`）、0 console 错误；平台：`platform/__tests__/upload.test.ts`（通道选择 + sha256）、`media.test.ts` | 平台：`platform/capabilities.test.ts`；组件：`chatInput.capabilities.test.ts` | `D8`、`D2` |

合计（R3.5 后）：`PASS` **14** 格（Web 列 14：I01–I14）、`PASS-WITH-DIFF` **18** 格、`FAIL` **0** 格。

> VS Code 列 16 格全部带 `D2`：webview 代码有单测、生产构建与代理视觉快照，但仓库内没有 Electron 端 GUI/axe 证据，因此该列没有任何一格敢写光秃秃的 `PASS`。这与 Web 列形成对照：Web 有真实页面证据，所以能给出 14 个 `PASS`（仅 I15/I16 因能力声明差异带 `D8`）。

## 2. 差异登记（`Dn`，取代不存在的 issue 编号）

| 编号 | 状态 | 差异 | 锚点 / 证据 | 后续动作 / 归属 |
|---|---|---|---|---|
| D1 | 元信息 | 本仓库无 issue tracker，`PASS-WITH-DIFF(issue#)` 无法填号 | 本文开头声明；`command -v gh` 无输出；仓库内无 issue 链接 | 用户若需要 issue 追踪，须自行建立后回填；在此之前 `Dn` 即为唯一引用键 |
| D2 | 环境 | VS Code 侧全部 16 格缺 GUI 证据：仓库内只有 webview 生产构建（`verify:build` → vsix 25 files / 622.9 KB）、`vscode-proxy.spec.ts` 代理视觉快照 15 张、webview vitest；无 Electron 端 e2e / axe 导出 | [`phase5-5.2-evidence.md`](phase5-5.2-evidence.md)、[`ENVIRONMENT.md`](ENVIRONMENT.md)、`scripts/visual/snapshots/*-vscode-proxy-*` | 属环境限制；Web 侧已用真实页面 smoke 补强，VS Code 侧待有 GUI 环境时补 |
| D3 | 证据 | Web 视觉基线来自离线 harness（`harness.html`），不是真实页面 | [`ui-interaction-matrix.md`](ui-interaction-matrix.md)、`scripts/visual/snapshots/` | R3.3 已补真实页面 smoke（§3），但 harness 基线仍保留（像素级回归用） |
| D4 | ~~缺陷~~ **已修复（R3.5）** | `/settings` 在 375 px 视口横向溢出 24 px：共享 `UiTabs` 标签条原为 `flex-wrap: nowrap` 且无滚动容器（5 个标签） | `smoke/web-summary.md`（`settings` 行现为 `375/375`）；`packages/ui/src/primitives/data/UiTabs.vue` | 已改为横向滚动容器（`overflow-x:auto` + 隐藏滚动条 + 按钮 `flex: 0 0 auto`），375 px 实测溢出 0；smoke 的 `OVERFLOW_TOLERANCE` 已收紧为 **0**，任何页面溢出即失败 |
| D5 | 平台差异 | `ElMessageBox.prompt` 无 `Ui*` 对应：Web 用原生 `prompt`、VS Code 用 HostBridge 输入框 | [`phase3-3.2d-diff.md`](phase3-3.2d-diff.md) | 保持现状；如需统一须新增 `UiPromptDialog` |
| D6 | ~~缺陷（阻断）~~ **已修复（R3.5）** | Web 端 Task/Job **详情不可达**：`views/Tasks.vue`、`views/Jobs.vue` 原只挂列表屏，`openTask()` 只写 store + 改 query，没有任何组件渲染共享详情屏 | `smoke/web-interactions.json` → `task-job-pages`（现 `taskDetailPanelsRendered:1`、`taskDeepLinkPanels:1`、`jobDetailPanelsRendered:1`）；`broca-web/frontend/src/views/{Tasks,Jobs}.vue` | 已改为「query 即真相」：`watch(route.query.task_id/job_id)` 是唯一打开入口（详情请求恰好 1 次），`v-if` 挂共享屏，`@close` 用 `router.replace` 清 query；smoke 断言面板数 = 1 且深链同样渲染 |
| D7 | 证据 | 升级前 Lighthouse 快照不可回溯采集，AC#3 缺判定基准 | 迁移基线 `docs/inventory/perf-baseline.md`（**已随迁移文档退役**） | AC 已重新界定为"升级后可复现采样不退化"，**不设 Lighthouse 分数门禁**；证据见 [`phase5-5.2-evidence.md`](phase5-5.2-evidence.md) §6 |
| D8 | 声明 | Web 端 `nativeAudio/nativeFilePicker/treeView/diffEditor = false`，语音与原生文件选择入口由 `CapabilityGate` 隐藏 | `broca-web/frontend/src/platform/index.ts:31`；`smoke/web-interactions.json` → `capabilities-web` | 非缺陷；若产品要求 Web 也提供语音，须在 Web 平台实现浏览器通道后改声明 |
| D9 | ~~证据~~ **已修复（R3.5）** | I08 撤销/重做：`realtimeSlice.sendUndo/sendRedo` 原无任何单测 | `packages/features/src/stores/realtime.undo.test.ts`（3 例：`undo` 通道 + turn 帧、`redo` 通道 + 省略字段不上线、传输失败只经 `feedback.error` 报一次） | 已补齐；失败→通过证据：把 channel 改成 `undo-legacy` → 2 例红，恢复后 3 例绿 |
| D10 | ~~缺陷~~ **已修复（R3.5）** | Web 壳层未 token 化：`styles/index.css` 的 `body`/标题原用 `--color-gray-*`，深色主题下 `body` 背景仍为 `rgb(248, 250, 252)`，与已生效的深色 token 混合渲染 | `smoke/web-interactions.json` → `element-computed-styles`（light `rgb(248,250,252)`/`rgb(51,65,85)`，dark `rgb(15,23,42)`/`rgb(226,232,240)`）；`broca-web/frontend/src/styles/index.css` | 已把 `body` 与标题切到 `--broca-color-bg`/`--broca-color-fg`；smoke 由「记录」升级为**断言**（两种主题各 2 条），回归即红 |

## 3. 真实页面 smoke 覆盖映射（R3.3 新增，路径 ①）

`broca-web/frontend/e2e/visual/smoke.spec.ts`（**9 个测试**，desktop 项目内自带 375/768/1440 三视口矩阵；R3.5 把 D4/D6/D10 从「记录」升级为「断言」）：

| 断言 | 覆盖的矩阵格 | 证据文件 |
|---|---|---|
| 10 条真实路由 × 3 视口：`console.error = 0`、`pageerror = 0`、无错误 toast、**零横向溢出**（R3.5 起容差为 0，`/settings` 375 px 实测 375/375） | I01 I02 I03 I04 I09 I11 I12 I13 I14 I15 I16 | [`smoke/web-pages.json`](smoke/web-pages.json)、[`smoke/web-summary.md`](smoke/web-summary.md) |
| 首帧主题：`data-broca-theme` 变更记录早于首次 `childList`，dark token 生效 | I14 | `smoke/web-interactions.json` → `first-frame-theme` |
| 抽屉可见 → 新建会话（POST）→ 重取 → 删除（DELETE）→ 重取 | I02 I03 | → `sessions` |
| 搜索对话框 → 输入 `hello` → `GET .../messages/search?query=hello` → 空态可见 | I09 | → `message-search` |
| 能力门：Web 声明下 attach / voice / filePicker 入口隐藏 | I15 I16 | → `capabilities-web` |
| `/tasks`、`/jobs` 各 1 行；点行 → 详情请求**恰好 1 次** + `task-detail-screen` = 1 + URL `?task_id=t-1`；深链 `/tasks?task_id=t-1` 直接渲染面板；`job-open` → `job-detail-screen` = 1 | I11 | → `task-job-pages`（`taskDetailPanelsRendered` / `taskDeepLinkPanels` / `jobDetailPanelsRendered`） |
| 设置页唯一主题选择器 → 选择 `dark` → `data-broca-theme=dark` + `localStorage.broca_theme=dark` | I14 I13 | → `theme-switch` |
| 元素级计算样式：`.broca-chat-workspace`（flex/column、`__body` grid + 12 px gap）、`.ui-button--primary`（light `rgb(14,165,233)`/`rgb(255,255,255)`/`6px`；dark `rgb(56,189,248)`/`rgb(15,23,42)`）；外加 `shell` 断言：light `rgb(248,250,252)`/`rgb(51,65,85)`、dark `rgb(15,23,42)`/`rgb(226,232,240)`（`D10` 回归即红） | I14 I13 | → `element-computed-styles`；harness 侧同名断言见 [`computed-styles/element-summary.md`](computed-styles/element-summary.md) |

设计约束：smoke 只写 JSON/MD 证据到 `docs/visual-baseline/smoke/`（不新增 PNG，避免踩 `verify:visual:web` 的"重复快照哈希"门禁）；端口固定 `4179`（harness 用 `4178`），不触碰 `9001/6666`。

## 4. 门禁结论（Go / No-Go）

* **`FAIL = 0`（R3.5 达成）**：I11 · Web 由 `FAIL` → `PASS`（`D6` 修复并由 smoke 断言守住）。矩阵 32 格 = `PASS` 14 + `PASS-WITH-DIFF` 18 + `FAIL` 0，满足计划「`FAIL = 0` 才 Go」。
* `PASS-WITH-DIFF` 18 格；其中 `D2`（VS Code 无 GUI 证据，16 格）、`D3`（Web 像素基线来自离线 harness）、`D7`（升级前 perf 快照不可回溯）是环境/证据限制，`D8`（Web 能力声明隐藏语音/原生选择器，2 格）是声明差异，`D5`（`ElMessageBox.prompt` 平台差异）是平台差异。`D4/D6/D9/D10` 已修复并关闭。**没有任何一格再用"差异搬到表外"的方式掩盖问题**（Phase 4 评审 Critical#7 的直接整改）。
* 门禁证据（R3.5 重跑，全部 exit 0）：`pnpm verify:test` **76 文件 / 1225 测试**（含新增 `stores/realtime.undo.test.ts` 3 例）；`pnpm verify:static`（`verify:arch OK [strict]`、web/vscode lint `0/0`、`verify:typecheck:apps OK`）；`pnpm verify:build`（vsix 25 files / 622.91 KB，`verify-webview-css OK`）；`pnpm verify:visual:web` = **`103 passed / 26 skipped / 90 distinct baselines`**（`UiTabs` 样式改动未触发任何基线变更）。计算口径：`93`（既有）+ `9`（真实页面 smoke）+ `1`（元素级计算样式）= 103 passed；`6` + `18`（9 smoke × mobile/tablet）+ `2` = 26 skipped。
* 本轮 fail-first 证据（都在 `/tmp`，R3.4 汇总入仓）：修复前真实页面探针 `4/11` → 修复后 `11/11`（`/tmp/r35/{prefix,fixed}-verify.log`）；pre-fix 源码下 smoke 三条断言分别红：`settings@mobile: horizontal overflow (399 > 375)`、`task detail panel for ?task_id=`（Expected 1 / Received 0）、`light shell foreground`（Expected `rgb(51, 65, 85)` / Received `rgb(15, 23, 42)`）（`/tmp/r35/gate-prefix*.log`）；`sendUndo` channel 改成 `undo-legacy` → 2 例红，恢复后 md5 一致并 3 例绿。
* 判定输入：`pnpm verify:build`（vsix 产物 + `verify-webview-css`）与 C14 用例（偏好双写）。Phase 4.4 的临时目录演练脚本
  （`drill-install` / `drill-rollback`）已在收尾清理中退役，其结论由上述常驻门禁接管。

## 5. 与历史判定的关系

* Phase 4 原判定「32 格全 PASS + 偏差在表外」：**作废**（Critical#7）。R3.3 把 I03/I09/I11/I14/I15/I16 等格从"无真实页面依据"改为"真实页面依据"，其中 I11 · Web 由 `PASS` 改为 `FAIL`。
* **R3.3 → R3.5 的变化（可追溯）**：R3.3 判 `PASS` 10 / `PASS-WITH-DIFF` 21 / `FAIL` 1；R3.5 修复 `D6`（I11 · Web `FAIL` → `PASS`）、`D9`（I08 两列 → `PASS` / `PASS-WITH-DIFF(D2)`）、`D4`（I13 · Web → `PASS`）、`D10`（I14 · Web → `PASS`），现为 `PASS` 14 / `PASS-WITH-DIFF` 18 / `FAIL` 0。修复的**不是判定文字**，而是源码 + 断言：D4/D6/D10 的 smoke 断言在 pre-fix 源码上实测会红（见 §4），因此这一格判定无法再被回退悄悄推翻。
* Phase 5 5.2「沿用上表三态、不重判」：本次 R3.3 重判覆盖该结论，5.2 的产物（`axe/`、`console/`、`computed-styles/`、`perf/`）仍作为证据被引用。
* 视觉/可访问性/性能证据索引：[`phase5-5.2-evidence.md`](phase5-5.2-evidence.md)、[`axe-web-summary.md`](axe-web-summary.md)、[`console-web-summary.md`](console-web-summary.md)、[`computed-styles/web-summary.md`](computed-styles/web-summary.md)、[`phase3-3.2d-diff.md`](phase3-3.2d-diff.md)。
