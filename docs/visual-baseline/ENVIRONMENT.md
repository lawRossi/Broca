# Visual baseline environment（Task 2.4，评审后修订）

## Web（自动比对）

| 项 | 固定值 |
|----|--------|
| 命令 | `pnpm verify:visual:web`（`--tier smoke`，**阻塞**）/ `pnpm verify:visual:web:matrix`（`--tier matrix`，**按需**） |
| Runner | Playwright 1.65.1 + `playwright/test`，Chromium 由 lockfile 固定；CI 用 `pnpm exec playwright install --with-deps chromium` 固定系统依赖/字体 |
| 页面源 | `broca-web/frontend/e2e/visual/harness.html` + `harness.ts`（离线、固定种子数据、无后端/登录）— **显式偏差，见下** |
| Vite | `broca-web/frontend/e2e/visual/vite.config.ts`，无 HTTPS、无 proxy、端口 4178 |
| 视口 | 375×812 / 768×1024 / 1440×900，`deviceScaleFactor: 1` |
| 环境 | `locale=en-US`、`timezoneId=UTC`、`reducedMotion=reduce`、`colorScheme=light`；harness 内禁用动画/过渡/滚动平滑 |
| 矩阵 | `chat / config / crew / settings / session-drawer` × `empty / loading / messages / permission / dark` × 3 视口 = 75 张；每个状态在 harness 中有独立渲染（空态文案、骨架屏、每页权限弹窗），`verify:visual:web` 额外断言 90 张基线哈希互不相同 |
| 快照 | `scripts/visual/snapshots/<page>__<state>-<project>-<platform>.png`（**不提交**，目录已 gitignore；见下「两层门禁」） |
| 容差 | `maxDiffPixelRatio: 0.01`（抗字体渲染微差；超阈值失败） |
| 首帧 | 每个视觉用例在等待 harness ready 前断言 `<html data-broca-theme>` 与 `<html data-broca-ui>`；真实入口的首帧注入仍由 3.5a/3.6 承接 |
| axe | `@axe-core/playwright` WCAG 2.0 A/AA；报告 `docs/visual-baseline/axe/web-summary.json` + `axe-web-summary.md`；只在 `desktop` project 运行一次，避免三项目并发写同一报告 |

**脚本落位**：Playwright 配置与快照在 `scripts/visual/`，入口脚本为 `scripts/frontend/verify-visual-web.mjs`（计划 §相关材料只规定配置/快照落位；此处记录实际入口）。

重新生成本地基线：`pnpm verify:visual:web:matrix -- --update-snapshots=all`（默认 `--update-snapshots` 只更新差异超过容差的快照，全量重采须显式 `=all`）。

### 两层门禁（R4 分层）

| tier | 入口 | 是否阻塞 `pnpm verify:all` | 内容 | 依赖基线 |
|------|------|---------------------------|------|----------|
| smoke | `pnpm verify:visual:web` | **是** | 真实页面行为断言：启动无 `console.error`、无横向溢出、深色首帧、抽屉增删、搜索、附件上传/灯箱、麦克风、Task/Job、主题切换、元素级 token 消费、axe（`baseline → current` 只允许减少） | 否 |
| matrix | `pnpm verify:visual:web:matrix` | **否**（按需/发布前） | 75 张 harness 截图（5 屏 × 5 状态 × 3 视口）+ 15 张 VS Code 代理截图 + 基线哈希互异断言 | 是 |

分层理由：smoke 与 axe 的断言对象是**行为与规则**，跨平台稳定；像素矩阵依赖 OS 字体与 Chromium 版本，且只在「改了共享组件」时才有意义，放进每次阻塞链会持续产出与风险无关的红灯。

`scripts/visual/snapshots/` **不纳入版本控制**（`.gitignore`）：本机 darwin 集只是草稿态。2026-11-29 重构提交（`9eabd2a`）后，本地基线仍是 11-26/11-27 生成的，`--tier matrix` 因此出现 5 个 mobile `*__permission` 假红——这正是不要提交平台相关基线的理由。`scripts/visual/playwright.config.ts` 属于代码，**必须**随仓库提交（门禁脚本按路径引用它）。

### 显式偏差：harness 代理真实 Web 页面（用户已确认）

Phase 2 的 Web 像素/axe 基线与 `capture-matrix.md` 一样取自离线 harness（由共享 `Ui*` 组件拼装、固定种子数据、无真实 store/router/接口），不是 `broca-web/frontend` 的真实页面。评审 C-3 指出这使「迁移前后」逐像素对比无法直接判定；用户已明确选择**登记为显式偏差**而非在 Phase 2 补真实页面基线。替代验证与失效条件：

- 替代手段：harness 覆盖全部共享组件与 5 类页面骨架 + 5 种状态 + 3 视口；Web 存量 `el-*` 页面由 `verify:arch` 的**严格零计数**守卫（`el-tags` / `el-message` / `element-plus-import` 必须为 0）守住——Element Plus 已彻底移除，迁移期的 codemod 试运行报告已退役，不在此处声称像素等同。
- 失效条件：Phase 3 接入真实 store/router 后，若组件在真实布局、异步数据或权限流中表现不同，须在对应阶段差异表补充真实页面证据；Phase 4.1/4.2 入口切换时按真实页面重新采集并归档，旧 harness 基线仅保留为离线回归。
- 因此本目录的 Web 基线不得单独作为「真实页面无回退」的证明。

### CI 基线与本机差异（评审 C-2）

本机提交的快照是 `*-darwin.png`；CI 跑在 `ubuntu-latest`，不会与其混用。`.github/workflows/frontend-unification.yml` 用两个 job：

1. `visual-baseline`：checkout base ref（PR 用 `github.event.pull_request.base.sha`，push 用 `github.sha`），在同版 Chromium/系统字体下执行 `verify-visual-web.mjs --tier matrix --update-snapshots` 生成整套 `*-linux.png`，上传 artifact `visual-baselines`。
2. `verify`：checkout 被验证 ref，下载 artifact 到 `scripts/visual/snapshots/`，执行 `pnpm verify:all`（只跑 smoke tier + axe，阻塞）与 `pnpm verify:visual:web:matrix`（非阻塞、`continue-on-error`，差异作为 artifact 上传）。

因此「本机 darwin 绿」不等于「CI 绿」，但 CI 的比较基准来自同一 OS/字体/浏览器环境中的 base 提交，门禁有效；不提交跨平台快照，避免字体渲染差异造成误判。

## VS Code webview（固定环境手工归档；CI 不跑 Electron）

> 仓库没有 `@vscode/test-electron` harness，按计划不引入重量依赖。当前归档的只是 **webview 样式代理基线**（harness 中使用 `--vscode-*` 变量的 `vscode-follow` 主题，15 张 `scripts/visual/snapshots/<page>-vscode-<project>-<platform>.png`），**不是 Electron GUI 截图**；真实 GUI 捕获步骤与失效条件见 `capture-matrix.md`，Phase 4.4 前必须补齐或明确豁免。
>
> 同属该缺口的还有 **VS Code axe 手工导出**：Phase 2 只交付 Web 自动扫描（`axe/web-summary.json`），VS Code 的 WCAG A/AA 手工导出尚未完成，也未纳入 CI。该项单独登记，不被 Web axe 结果覆盖。

| 项 | 固定值 |
|----|--------|
| VS Code | 1.96.x（以实际 `code --version` 记录为准）；`vscode.version` 变化即基线失效 |
| OS | 与归档机器一致（当前 darwin-arm64） |
| 主题 | 内置 Dark Modern；Broca 主题 `vscode-follow`（映射 `--vscode-*`） |
| 缩放/字体 | `window.zoomLevel = 0`；编辑器字体 14px，字体族与 `tokens.css` 一致 |
| 页面 | chat / config / crew 三页 + settings / session 抽屉 |
| 状态 | 空 / 加载中 / 有消息 / 权限弹窗 / 暗色主题 |
| 归档 | GUI：`docs/visual-baseline/vscode/<page>__<state>.png`（目录在 4.4 实采时创建；当前不存在）；代理：`scripts/visual/snapshots/*-vscode-*.png`；复现步骤见 `capture-matrix.md` |

失效与重采：VS Code 版本、OS、主题、缩放、字体任一变化 → 旧基线作废；按上表重新打包 `.vsix`（`pnpm package:vsix`）、安装、逐页截图并更新本报告与矩阵。

## Phase 2 → Phase 3/4 使用方式

- Phase 3 每次改动共享组件后运行 `pnpm verify:visual:web`，差异写入阶段差异表；差异表必须注明 harness 代理的局限。
- Phase 4.1/4.2 切换真实入口后按真实页面重新采集（harness 仍保留用于离线回归）。
- Phase 4.4/5.2 汇总验收矩阵必须引用本目录的实际文件；Electron 截图与 VS Code axe 手工导出在此之前补齐或由用户豁免。

## Task 5.2 追加产物（同一命令 `pnpm verify:visual:web`）

- `console/*.json`：每页每视口（Web 75 条 + VS Code 代理 15 条）的 `console.error`/`pageerror` 原始记录；汇总 `console/web-summary.json`、`console/vscode-proxy-summary.json`，断言全部为 0。
- `computed-styles/web-summary.json`：25 组主题切换计算样式断言，通过 harness 暴露的生产 `applyTheme()` 切换，token 期望值取自 `tokens.css` / `dark.css`。
- `perf/web-post-upgrade.json`：**升级后**离线 harness 的 Performance API 采样（一次性证据，生成脚本已退役），**非 Lighthouse、非升级前基线**。

## R3.3 追加产物（真实页面 + 基线/当前双文件）

- `smoke/web-pages.json` / `smoke/web-interactions.json` / `smoke/web-summary.md`：**真实生产构建**（`vite build` → `vite preview` :4179，`/api` 与 socket 全 mock）的 10 条路由 × 3 视口证据（console.error 0、横向溢出 0、首帧 `data-broca-theme`、抽屉/建删会话/搜索/能力门/Task-Job/主题切换/元素级计算样式）。入口：`broca-web/frontend/e2e/visual/smoke.spec.ts`。
  - **R4 起产物分流**：确定性样本 `web-pages.json` 仍写入本目录；含 wall-clock 耗时的 `web-interactions.json` 与 `web-summary.md` 改写到 gitignore 的 `test-results/visual-artifacts/smoke/`——否则阻塞门禁每跑一次都会改写已跟踪文件，工作区永久变脏。本目录下的同名旧文件是 R3.3 归档快照，不再随运行更新。
- `axe/baseline.json`（**冻结、只读**）+ `axe/web-summary.json`（当前运行）：门禁断言 **baseline → current** 无新增规则 id 且 critical/serious 绝对值为 0；任何把当前结果升格为基线都必须人工 review 后替换。
- `computed-styles/element-summary.json` / `.md`：元素级 `getComputedStyle` 断言（`.ui-button`、`.ui-input__control` 的 `background/color/border/radius/min-height` 均取自 `tokens.css`），证明组件真的消费 token 而非硬编码颜色。
- `perf/web-real-page-post-upgrade.json`：**真实页面**的 Performance API 采样（首选起点，3 次）；仍是**非 Lighthouse、非升级前基线**。R4 起写入 `test-results/visual-artifacts/perf/`（含耗时，不进版本库），本目录同名文件为 R3.3 归档快照。
- 端口约定：harness 固定 `4178`，真实页面 smoke 固定 `4179`；不触碰 `9001` / `6666`。
- 汇总与偏差：`phase5-5.2-evidence.md`、`acceptance-matrix.md`（已按 R3 重判）；VS Code Electron GUI 缺口未因此关闭（`D2`）。
