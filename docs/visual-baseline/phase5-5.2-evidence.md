# Task 5.2 客观验收证据（只更新证据，不重判矩阵）

基线：`acceptance-matrix.md` 16×2 = 32 格沿用 4.4 汇总的三态判定（`FAIL=0`），本任务只追加可复现产物与证据路径。

## 1. 命令与用例数

`pnpm verify:visual:web` → exit 0；Playwright `93 passed / 6 skipped`，90 张快照哈希互不相同。相比 5.2 前基线 `91 passed / 2 skipped / 90 baselines`，新增 2 个桌面用例（主题切换计算样式、升级后 Web Vitals 代理），skip 增加 4 是这两个用例在非 desktop project 的跳过。日志：`/tmp/verify-p5-5.2-visual-3.log`（本地复跑最终版）、`/tmp/verify-p5-5.2-visual-baseline.log`（改动前基线）。

## 2. Console error = 0

- Web harness：75 条「5 页面 × 5 状态 × 3 视口」记录，`console.error` + `pageerror` 计数全部 0；逐条原始日志 `console/*.json`，汇总 `console/web-summary.json` / `console-web-summary.md`。
- VS Code webview 样式代理：15 条「5 页面 × 3 视口」记录，error 全部 0；`console/vscode-proxy-summary.json` / `console-vscode-proxy-summary.md`。
- 断言位置：`visual.spec.ts` 与 `vscode-proxy.spec.ts` 每个用例写日志后 `expect(errors).toEqual([])`；`afterAll` 再对汇总做零错误断言。日志写在截图断言之前，视觉差异失败时仍保留。

## 3. 主题切换计算样式

`computed-styles/web-summary.json` / `web-summary.md`：5 页面 × 5 状态 = 25 组，每组读取 6 个语义 token（`--broca-color-bg/surface/fg/border/primary/focus`）的 `getComputedStyle` 值，与 `tokens.css` / `themes/dark.css` 期望值比对；通过 harness 暴露的生产 `applyTheme()` 切换到另一主题后重复断言，再切回断言与初值一致。25 组全通过，无差异。

## 4. axe 复测

`axe/web-summary.json` / `axe-web-summary.md`：5 页面 × messages/dark × WCAG 2.0 A/AA = 10 组，critical/serious 全 0；用例新增三层断言：相对归档基线新增 critical/serious = 0、绝对计数 = 0、报告组数 = 10。结果未变化。

## 5. VS Code 侧证据边界

无头环境不能跑 Electron：`vscode-proxy.spec.ts` 的 15 张 `vscode-follow` 样式代理快照（3 视口）覆盖 Web harness 的等效样式路径；**未做真实 GUI 截图与 VS Code axe 手工导出**，不冒称完成。沿用 `ENVIRONMENT.md` / `capture-matrix.md` 的既有偏差，5.2 不重判矩阵格子。

## 6. Lighthouse / 性能

升级前照快照不可回溯采集（迁移期基线文件 `docs/inventory/perf-baseline.md` 已随迁移文档退役，结论保留于本节）；环境无 `lighthouse` / `lhci` 二进制，AC#3「不低于升级前阈值」因缺少基准**无法判定**，交用户裁决。为留下可复现的升级后客观产物，当时新增的 `perf.spec.ts`（收尾清理中已退役）把离线 harness 3 次加载的 Performance API 采样写入 `perf/web-post-upgrade.json` / `.md`（FCP 48/32/28 ms，LCP 48/32/28 ms，CLS 0，DOMContentLoaded 36.5/23.3/21.7 ms）。**这些不是 Lighthouse 分数，也不是升级前基线，不得用于逐项对比。**

## 7. 失败 → 通过记录

| 问题 | 失败证据 | 修复 / 通过 |
|---|---|---|
| 计算样式用例首次失败：`chat__empty` 切换 `data-broca-theme` 后 token 仍为 light | `/tmp/verify-p5-5.2-visual-1.log`（`tokens after switching to dark`） | `applyTheme()` 才会注入对应主题 CSS；harness 暴露生产 API 测试钩子，用例改用 `applyTheme()` 切换；`/tmp/verify-p5-5.2-visual-3.log` 25 组全绿 |
| 其余新增断言（console、axe 零新增、perf 采样）首次运行即通过 | — | 无需修复 |

## 8. 偏差登记（不改矩阵判定）

| 偏差 | 说明 | 链接 |
|---|---|---|
| 既有 #1–#4 + VS Code GUI/axe 缺口 | 沿用 `acceptance-matrix.md` 偏差表与 `ENVIRONMENT.md`；5.2 未补 GUI 截图，代理基线不是 Electron 证据 | [`acceptance-matrix.md`](acceptance-matrix.md)、[`ENVIRONMENT.md`](ENVIRONMENT.md)、[`capture-matrix.md`](capture-matrix.md) |
| #5 issue 链接缺失 | 差异项当前只有文档链接，未创建 GitHub issue（无 commit/tracker 写入授权）；本项不冒充已附 issue 链接，交编排者补链或豁免 | 本文件 |
| #6 升级前性能快照不可回溯 | 见 §6；AC#3 已重界定为「升级后可复现采样不退化」，不设 Lighthouse 分数门禁 | 本文件 §6、`acceptance-matrix.md` D7 |

## 9. R3.3 收口（本文件 §1/§4/§6/§8 的后续状态）

R3.3（Task「真实冒烟终验与矩阵重判」）在 5.2 证据之上补齐三项，并把 5.2 遗留的两条偏差就地关闭或重界定。**本文件的 §1/§4/§6 数字保持 5.2 当时的历史快照，不再代表当前门禁值**，当前值以 `acceptance-matrix.md` §4 为准。

| 5.2 遗留 | R3.3 处理 | 结果 |
|---|---|---|
| §1 「`93 passed / 6 skipped`」 | 新增真实页面 smoke（9 个测试）+ 元素级计算样式（1 个测试） | 当前 `pnpm verify:visual:web` = **103 passed / 26 skipped / 90 distinct baselines**（exit 0），基线数量未变 |
| §4 axe「相对归档基线」但归档文件与当前文件是同一个 `web-summary.json`（自比为基线） | 拆成 `axe/baseline.json`（冻结只读）+ `axe/web-summary.json`（当前运行），门禁断言 baseline → current 无新增规则 id 且绝对值为 0 | `visual.spec.ts` 的 axe 用例；`axe/baseline.json` 由人工冻结，测试只读 |
| §3 计算样式只读 `document.documentElement` 的 token（组件可以硬编码颜色而仍然全绿） | 新增元素级断言：harness 的 `.ui-button` / `.ui-input__control`，真实页面的 `.broca-chat-workspace` / `.ui-button--primary`（light + dark） | `computed-styles/element-summary.json`；`smoke/web-interactions.json` → `element-computed-styles` |
| §6 AC#3「不低于升级前阈值」无法判定 | AC 重界定为「升级后可复现采样存在且不退化」，新增**真实生产构建**采样作为首选起点，口径仍明确"非 Lighthouse、非升级前基线" `perf/web-real-page-post-upgrade.json`、`smoke/web-interactions.json` |
| §8 偏差 #5「issue 链接缺失」 | 明确写入：**本仓库没有 issue tracker**（无 `gh`、无 issue 记录），第三态改用 `Dn` + 文件锚点，并声明不得据此声称差异已进 issue 跟踪 | [`acceptance-matrix.md`](acceptance-matrix.md) 开头声明 + `D1` |
| §8 偏差 #6「升级前快照不可回溯」 | 保留为 `D7`，但不再作为 AC 的判定基准（改由 §6 的重界定 AC 判定） | 同上 |
| §5 VS Code GUI 证据边界 | 保留为 `D2`，并在矩阵里逐格标注（VS Code 列 16 格全部 `PASS-WITH-DIFF(D2)`），不再以"整列 PASS"掩盖 | [`acceptance-matrix.md`](acceptance-matrix.md) §1 |

新增的阻断项（5.2 未发现，由真实页面 smoke 首次暴露）：

* `D6`：Web 端 Task/Job **详情面板不可达**（列表可点、`GET /api/task/{id}` 已发出、但 `[data-testid="task-detail-screen"]` 数量为 0）→ 矩阵 I11 · Web 由 `PASS` 改判 `FAIL`，`FAIL = 1`，**门禁不放行**。修复点在 `broca-web/frontend/src/views/{Tasks,Jobs}.vue` 与 `platform/index.ts` 的 `routeFor`（不属 R3.3 写面）。
* `D4`：`/settings` 在 375 px 溢出 24 px（共享 `UiTabs` `flex-wrap: nowrap`），矩阵 I13 · Web 记 `PASS-WITH-DIFF(D4)`，门禁锁定 24 px 容差。
* `D10`：深色主题下 Web 壳层背景仍是浅色（`styles/index.css` 用 `--color-gray-*` 调色板），与已生效的深色 token 混合渲染 → 矩阵 I14 · Web 记 `PASS-WITH-DIFF(D10)`；证据是 `smoke/web-interactions.json` → `element-computed-styles.shell`（light/dark 两次采样 `body` 背景均为 `rgb(248, 250, 252)`）。修复点在 `broca-web/frontend/src/styles/index.css`。
