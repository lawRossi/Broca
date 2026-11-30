# 前后端扩展插件平台重构 + 三个功能外迁为内置扩展 — Plan Review Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/extensions-plugin-platform-refactor-plan.md` |
| Reviewed At | 2026-11-30 10:46:24 |
| Scale | 6 Phase / 17 Task（16 实现 + 1 端到端验收）/ 102 条 AC |
| Overall Score | ⭐⭐⭐½ / 5 (3.5) |
| Verdict | ⚠️ Conditional Pass（执行前须修 5 项，见 Verdict 节） |

### Dimension Scores

| # | Dimension | Score | Key Finding |
|:-:|-----------|:-----:|-------------|
| 0 | 🏁 Goal Attainment | ⭐⭐⭐⭐ | 目标契约（G1–G4 + 20 步脚本 + 反向覆盖矩阵）罕见地扎实；但「样式不回退」与「截图 overlay 真的渲染」两条只靠人眼 |
| 1 | 📋 Completeness | ⭐⭐⭐⭐⭐ | 11 个必需章节齐全，102/102 条 AC 均带 `— 验证:` 与 `→ G#` |
| 2 | 🔍 Clarity | ⭐⭐⭐⭐ | 步骤可照做（代码锚点而非行号）；3 处符号名/路径未落到唯一写法 |
| 3 | 🎯 AC Quality | ⭐⭐⭐⭐ | 具名用例 + `[enabling]` 标注 + 撤销测试意识；2 条 AC 的验证方式会误红/对不上 |
| 4 | 🏗️ Feasibility | ⭐⭐ | **`ExtensionOutlet` 在两端宿主都没有挂载步骤** → root 贡献永不渲染；`ExtensionScreen` 没有 props 通道 → `?path=` 深链无法实现 |
| 5 | 🔗 Cohesion & Coupling | ⭐⭐⭐ | Task 5.2 实际消费 Task 5.1 的产物却被声明为并行；Task 2.3 的 AC 依赖 Phase 3 才存在的文件 |
| 6 | ⚠️ Risk Identification | ⭐⭐⭐⭐ | 13 条风险全部具体且带可执行应对；漏了「root 挂载点」与「前后端状态不一致」两条 |
| 7 | ⚖️ Proportionality | ⭐⭐⭐⭐ | 6 阶段对「双宿主 + 后端 + 三功能迁移」是合适的；3.5 与 5.3 各自塞了三件事 |
| 8 | ✅ Internal Consistency | ⭐⭐ | `src/backend/` 与 `backend/` 两套布局并存（`install.sh --exclude 'src'` 会让生产后端扩展全失效）；后端测试目录 `app/tests/` vs `tests/` |
| | **Overall** | **⭐⭐⭐½** | **架构与目标契约是同批计划里最好的一档；扣分全部来自可一句话修掉的步骤/命名缺口，不是设计错** |

---

## Detailed Findings

### 0. 🏁 Goal Attainment — ⭐⭐⭐⭐

**Summary**：不会出现「AC 全绿但目标未达成」的灾难性情况——4 条 `G#` 都是行为形状、都有真实页面级守护（`smoke: message search`、`smoke: capability-gated entries` 会打到 `open-search` / `chat-search-dialog` / `files-screen`）。但**「样式不回退」这条用户硬要求**与**「截图 overlay 真的挂到页面上」**只剩人眼。

**目标契约**：✅ 有 4 条 `G#`（触发条件 + 可观测结果 + 判定方式 + 可达性），有 8 条非目标，有 20 步端到端脚本，有反向覆盖矩阵。`G#` 数（4）远小于任务数（17），没有退化成「一任务一目标」。

**G# 覆盖情况**：

| G# | 目标行为 | 守护它的 AC | 若 G 坏了哪条 AC 会红 | 状态 |
|:-:|---|---|---|---|
| G1 | 三项功能在 Web + VS Code 行为/样式与改造前一致 | 3.2/3.3/3.4 迁移后同名用例、3.5-AC3/AC4/AC5/AC6、6.1-AC1 | `pnpm verify:visual:web` 的 `smoke: message search`、`smoke: capability-gated entries`（含 `files-screen`）、`FilesPage.test.ts::deep_link_opens_preview_without_clicking_entry` | ✅ 已守护（功能面）／⚠️ 样式面薄弱 |
| G2 | 停用/移走扩展 → 痕迹全消失、恢复后回归、跨重启保持 | 3.5-AC1/AC2、4.1-AC2、4.2-AC2、5.2-AC1/AC2、6.1-AC2 | `no-feature-residue.test.mjs`、`test_route_absent_when_extension_disabled`、端到端第 10–17 步 | ✅ 已守护 |
| G3 | 第三方扩展不重编宿主即可接入、失败隔离 | 5.1-AC1/2/3、5.3-AC2/3/4、6.1-AC3 | `external.spec.ts` 4 用例、`loader.test.ts::host_api_mismatch_skips_injection` / `::activate_throw_is_isolated` | ✅ 已守护 |
| G4 | 扩展贡献的 APIRouter 可访问、停用重启后 404 | 2.1-AC1/2/3、2.2-AC1、4.1-AC1、4.2-AC1、6.1-AC4 | `test_extension_host.py::test_router_registered_and_absent_when_disabled`、`test_search.py::test_search_route_lives_in_extension` | ✅ 已守护（但见 Dim 4-04：该文件可能被写到 pytest 收集不到的目录） |

**AC 形状审计**（只列实现形状的）：

| # | 位置 | AC 原文 | 可否在目标已坏时仍通过 |
|:-:|------|---------|----------------------|
| 1 | Task 1.1-AC4 | `git diff .../tokens.ts` 只显示该一行 | 是（但已标 `[enabling]`，不算冒充证据） |
| 2 | Task 3.5-AC1 | `grep … 无输出` | 是（静态形状），但同任务 AC3/AC4 是行为形状，可接受 |
| 3 | Task 2.3-AC2 | `grep BROCA_EXTENSIONS_DIR ~/.broca/web/backend/.env` | 是 —— 只证明变量写了，不证明后端读得到（见 Dim 4-03） |

整体判断：**不是**全实现形状的计划。23 处 `[enabling]` 标注是这份计划最值得学习的部分——它明确区分「使能证据」和「目标证据」。

**绿而不达路径**（本维度最重要产出）：

| # | 路径（所有 AC 绿但目标失败） | 有无 AC 拦截 | 建议补的 AC |
|:-:|---------------------------|:------------:|-------------|
| 1 | 截图 overlay 在真实页面根本不渲染（`ExtensionOutlet` 未被任何宿主挂载，见 Dim 4-01）：`activate.test.ts` 直接 `mount(ScreenshotRoot)` 照样绿、`hotkey_captures_once_and_copies` 照样绿、`verify:visual:web` 没有任何截图用例，只有端到端第 4 步（人工）会红 | ⚠️ 仅人工 | 在 `smoke.spec.ts` 增一条：stub `navigator.mediaDevices.getDisplayMedia` → `page.keyboard.press('Control+Shift+X')` → 断言 `[data-testid="screenshot-overlay"]` 可见 → G1 |
| 2 | 文件页/搜索弹窗**样式**回退（列宽、面包屑、按钮间距、弹窗定位），功能与 DOM 都在：jsdom 用例不测样式，`smoke` 只在 375/768/1440 断言「无横向溢出 + 无 error toast」，只有 📂 的 7 个 computed 属性被逐字段锁定 | ❌ 无 | 迁移前把 `[data-testid="files-screen"]` 的 `width/padding/grid-template-columns/font-size` 与 `[data-testid="chat-search-dialog"]` 的 `position/width/top/max-height` 写进 `docs/visual-baseline/smoke/*.json`，迁移后逐字段比对（复用现有 element-level computed style 手法）→ G1 |
| 3 | 用户关掉扩展后，后端路由已 404 但前端仍显示入口（后端不可达 / `syncFromBackend()` 失败）：`state.test.ts` 明确接受「后端不可达时保持内置默认启用且不抛」，此时点 🔍 静默无反应 | ❌ 无 | 「后端不可达 + 本地状态为关闭」时入口仍隐藏：`state.test.ts::backend_unreachable_keeps_local_disabled_state`；或明写这就是可接受的降级并把它列入非目标 → G2 |
| 4 | 生产安装后后端扩展一个都发现不到（见 Dim 4-03：默认路径算成 `~/.broca/extensions`），三个功能的后端路由全 404：dev 下 pytest 与 dev 的 `curl` 全绿 | ⚠️ 仅第 9–16 步「可在 `broca service start` 下执行」 | 把「生产布局后端扩展发现」变成自动证据：`BROCA_EXTENSIONS_DIR= $BROCA_WEB_DIR/backend` 下 `curl /api/extensions` 返回 3 个内置扩展 → G4 |

**端到端验收任务**：✅ Task 6.1 存在、依赖全部实现任务、AC 就是 `G1–G4` 原文而非任务 AC 复述，并明确写了「不得把 AC 改成已知问题」。

**阶段 AC 独立性**：✅ 抽查 Phase 1 / Phase 3 / Phase 5，阶段 AC 都写成可演示状态（「头部多出一个按钮、🔍 被 chatAction 捕获」「三个包各自 manifest 通过校验」「放进 `public/extensions/` 刷新即出现按钮」），不是任务 AC 的并集。

**结论**：用户要的是「三项功能不回退（含样式）+ 真的能装第三方扩展 + 能开关」；功能面守得很严，**样式面与「overlay 真的挂上去」这两处缺自动守护**——执行完很可能拿到一份「全绿但截图在 VS Code 里没反应」的交付。

---

### 1. 📋 Completeness — ⭐⭐⭐⭐⭐

No issues found。11 个章节齐全；17 个任务全部具备「目标 / 依赖 / 步骤 / 预期产出 / AC」；5 个多任务阶段全部给出并行执行图；`未解决的问题` 段落把 3 个执行期待定点写清楚了，且都不阻塞开工。

---

### 2. 🔍 Clarity — ⭐⭐⭐⭐

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 2-01 | Major | Task 3.5-12 / Task 1.3-1 / Task 5.1-3 | 「共享运行时」有三个名字：`globalThis.__brocaExtensionGlobals?.vue`（1.3 与 5.1 的断言）、`window.Vue`（风险表与 §3）、`bindSharedGlobals()` 建立的 `window.{Vue,BrocaUI,…}`（5.1-2）。执行者无法确定到底该读哪个 | 统一为一个符号：`window.__brocaExtensionGlobals = { vue, ui, features, protocol }`，由 `bindSharedGlobals()` 写入；断言、`globals.d.ts`、文档、风险表全部改用该名 |
| 2-02 | Minor | Task 5.2-5 | `useWebExtensions().setEnabled(id, enabled)` 这个 API 从未被定义；Task 5.1-4 产出的是 `state.ts` 的模块级单例（`states/setEnabled/reload/syncFromBackend`），没有 `useWebExtensions` | 在 5.1-4 明确导出 `useWebExtensions()` 并写进 5.2 的依赖说明，或把 5.2 步骤改成 `extensionHost.setEnabled` + `webExtensionsState` |
| 2-03 | Minor | Task 2.1-3 | 「状态文件 `<broca configs dir>/extensions.json`」没有落到唯一写法（`config.py` 里已有 `resolve_configs_path` / `settings`，执行者仍需猜用哪个） | 写成「`settings.configs_dir / 'extensions.json'`（复用 `resolve_configs_path` 的 base_dir 语义）」，并给一条 `python -c` 打印实际路径 |
| 2-04 | Minor | Task 5.2-2 | 「`UiTable`(若有)」——不确定是否存在于 `@broca/ui` 的措辞会把决策留给执行者 | 先确认（`@broca/ui` 是否导出 `UiTable`），存在则写死，不存在则直接写「用 `UiList`/自定义行」 |

---

### 3. 🎯 AC Quality — ⭐⭐⭐⭐

102 条 AC 全部带 `— 验证:` 与 `→ G#`，且 90%+ 的验证是**具名用例到 `::test_name`** 或**可复制命令**——这在实操里决定了门禁是真门禁还是一次性检查。

| # | Severity | Location | AC（原文摘录） | Issue | Suggestion |
|:-:|:--------:|----------|---------------|-------|------------|
| 3-01 | Major | Task 1.3-AC1 | 「无任何扩展注册时聊天页 DOM 与改造前一致…`extensions/wiring.test.ts::no_contributions_keeps_dom_identical`」 | 基线在**插桩前**生成、插桩后逐字节比较：`<ExtensionSlot>` 空贡献时 Vue 仍会渲染一个注释占位 `<!---->`，`wrapper.html()` 必然不等 → 这条 AC 会假红，执行者会误以为插桩改坏了 DOM | 改为「规范化后比较」（剥离注释节点 / 只比较元素树 + `data-testid` 计数），或基线在插桩**之后**生成（此时它守的是「有贡献时才变化」） |
| 3-02 | Minor | Task 2.3-AC1、4.1 段阶 AC、4.2 段阶 AC | 「验证: 编号步骤（install + ls）」「验证: 编号步骤（2 组 curl）」 | 这些「编号步骤」不在 20 步端到端脚本里，脚本也没有对应编号 → 验证方式不可直接执行 | 给 Phase 4 的两组 curl 在 20 步脚本里占编号（如 21–23），或直接内联命令 |
| 3-03 | Minor | Task 5.2-AC3 | 「失败（500）时开关回弹并 toast 错误 — 验证: `extensionToggle.test.ts::toggle_failure_rolls_back_switch`」 | AC 要求「回弹」行为，但 5.2 的 6 个步骤里没有任何一步描述回弹逻辑（步骤 5 只说成功后 `setEnabled`） | 在步骤 5 补一句「`await` 失败 → `catch` 内把开关恢复原值 + `toast.error`」，让 AC 能被步骤推出来 |

**写得好的 AC（值得保留为范例）**：

1. `Task 3.5-AC4`：「📂 按钮搬出 ChatWorkspace 后样式不变被计算样式锁定：`display/width/height/padding/color/background-color/border-radius` 7 个 computed 与迁移前快照逐字段相同」——**唯一**把「样式不回退」变成可判定的 AC，写法正确，只是覆盖面太小。
2. `Task 4.2-AC3`：「`limit=500` 被截到 200（与迁移前 `min(limit, 200)` 一致）」——数值 + 边界，撤销即红。
3. `Task 3.1-AC4`：「负例生效：`extensions/**: any` 与 `packages/**` 反向依赖两条守卫都判失败」——门禁本身被门禁，避免了「以为覆盖、实际没覆盖」。

---

### 4. 🏗️ Feasibility — ⭐⭐（按公式 1 ⭐，四项均为一句话可修，取 2 ⭐）

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 4-01 | **Critical** | Task 1.2-5 产出 `ExtensionOutlet.vue`，但**全计划无任何步骤挂载它** | `contributions.root()` 的唯一消费者是截图（Task 3.2-4），而 root 贡献必须由某个 `<ExtensionOutlet />` 渲染。计划里 `ExtensionOutlet` 只出现在 Task 1.2 的创建步骤和它的单测里；Web `App.vue`、VS Code `App.vue`、`ChatWorkspace` 都没有插入点 → **截图 overlay 在真实页面永不出现**，而 3.2 的全部 jsdom 用例、1.3 的 wiring 用例照样全绿。这个问题要到 Task 6.1 第 4 步（人工）才会暴露，等于把最贵的返工留到最后 | 在 Task 1.3 增加步骤：`broca-web/frontend/src/App.vue`（或 `main.ts` 挂载的根组件）与 `broca-vscode/src/webview/src/App.vue` 各插入 `<ExtensionOutlet />`（放在 router-view 之后、toast 容器之前），并在 Task 1.3 的 wiring 测试里补一条「注册 root 贡献后真实宿主树里出现该组件」；同时把「截图 overlay 可见」补成 `smoke` 用例（见 Dim 0 路径 1） |
| 4-02 | Major | Task 1.2-5 `ExtensionScreen.vue: props { name: string }` vs Task 3.5-7 `<ExtensionScreen name="files" :scope="{ path }" />` vs 契约 `screen(name, component, options?)` | 深链 `?path=` 需要把 `path` 传进 `FilesPage` 的 `path` prop，但 `ExtensionScreen` 没有 `scope`/props 通道，`contributions.screen()` 也没有传参能力 → G1 的「新标签页直接打开 `/files?path=…` 自动弹出预览」在现有契约下**无法实现**，且没有任何任务负责补这个 API | 二选一并写进契约：①`screen(name, component, options?: { props?: (ctx) => Record<string, unknown> })` 加上 `ExtensionScreen` 的 `:props` 透传；②`ExtensionScreen` 接受 `scope` prop 并 `v-bind` 给贡献组件。同步更新 Task 1.2 的组件测试与 Task 3.5-7 |
| 4-03 | Major | Task 2.1-1 与「总体方案」 | 生产默认路径算错：`BACKEND_DIR = app/core/config.py → parents[2]` = `~/.broca/web/backend`，`BACKEND_DIR.parents[1]` = **`~/.broca`**，所以 `parents[1] / "extensions"` = `~/.broca/extensions`，而不是计划写的 `~/.broca/web/extensions`。生产完全依赖 `install.sh` 写入的 `BROCA_EXTENSIONS_DIR`（`~/.broca/web/extensions`）兜底；env 一旦没写到后端读的位置，**所有后端扩展静默不发现**，三个功能的后端路由全 404，而 dev 下一切正常 | 改成 `BACKEND_DIR.parents[0] / "extensions"`（= `~/.broca/web/extensions`，dev 下 = `broca-web/extensions`）并把 dev 的断言改成 `<repo>/broca-web/extensions`；或保留 `parents[1]` 但显式写明「生产必须靠 env，缺失时 `warning` 一次」并在 Phase 2 AC 里加一条「env 缺失时日志有 warning」 |
| 4-04 | Major | Task 2.1-7 / 2.2-6 / G4 判定② 用 `broca-web/backend/app/tests/…`；Phase 2 阶段 AC 与材料表用 `broca-web/backend/tests/…` | 后端测试目录有两种口径。现状是 `broca-web/backend/tests/`（含 `conftest.py` 的 `sys.path` 前置技巧），`app/tests/` 只有一个空的 `__init__.py`。若按 `app/tests/` 落地，Phase 2 的门禁命令 `poetry run pytest tests -q` **不会收集新用例**——「全绿」可以在新测试从未运行的情况下拿到 | 统一到 `broca-web/backend/tests/`（并把 `conftest.py` 的 sys.path 逻辑复用说明写进 4.1-6）；门禁命令改成 `poetry run pytest -q`（不带路径参数）以防再出现同类漏跑 |
| 4-05 | Minor | Task 3.1-10（A2 spike） | spike 写得好（迁移任何功能前先验），但失败退路「`broca-vscode` 用 tsconfig paths + vite alias 直接引用 `extensions/*/src/frontend/index.ts`」意味着一份代码被两种方式打包，没有 AC 要求届时回归「两端渲染树等价」 | 退路生效时追加一条 AC：VS Code webview 打包产物中 `@broca/features`、`vue` 仍只有一份实例（`grep -c` 产物里的 Vue 运行时标记 = 1） |
| 4-06 | Minor | Task 5.2-5 | VS Code 侧接线写「`broca-vscode/src/webview/src/App.vue`（或 `SettingsWorkspace` 的 VS Code 宿主侧）」——「或」把落点留给执行者 | 指定唯一落点（`App.vue`，因为设置页由 `SettingsWorkspace` 共享渲染） |

---

### 5. 🔗 Cohesion & Coupling — ⭐⭐⭐

| # | 子维度 | Severity | Location | Issue | Suggestion |
|:-:|--------|:--------:|----------|-------|------------|
| 5-01 | 并行设计 / 依赖正当性 | Major | Phase 5 并行图 + Task 5.2 依赖声明 | 并行图画 `5.1 ∥ 5.2`、5.2 声明「依赖: Task 1.1, Task 2.2」，但 5.2 步骤 5 消费的是 **Task 5.1 新建的**前端扩展状态（`useWebExtensions()` / `setEnabled`）→ 5.1 未完成时 5.2 的 AC2「点开关后入口 300ms 内消失」无法实现 | 把 5.2 依赖改为 `Task 1.1, Task 2.2, Task 5.1`，并把并行图改成 `5.1 → 5.2 → 5.3`（或把 `state.ts` 挪到 Task 3.5/1.3 提前产出，才保得住并行） |
| 5-02 | 阶段顺序 | Major | Task 2.3-AC1 | 该 AC 断言 `sh scripts/install.sh` 后 `~/.broca/web/extensions` 含**三个内置扩展**的 `extension.json`——但三个扩展在 Phase 3（Task 3.1）才创建，Phase 2 排在 Phase 3 之前 → 按计划顺序执行，这条 AC 必然红 | 把 2.3 移到 Phase 3 之后（例如 3.1 之后），或把 AC 改成「用 `ext-demo` fixture 验证 rsync 生效」，三扩展联动留给端到端第 9–16 步 |
| 5-03 | 依赖正当性 | Minor | Task 5.2 依赖 | 声明的 `Task 1.1`（`registry.get` / `unregisterTheme` / `header-actions` slot）在 5.2 的任何步骤里都没有被消费 → 多余依赖，无谓拉长关键路径 | 删掉该依赖，只保留 `2.2`（+ 修正后的 `5.1`） |
| 5-04 | 阶段内聚 / 任务粒度 | Minor | Task 3.5 | 一个任务同时做：删 4200 行 + 改 12 处宿主接线 + 新建 2 个文件 + 写残留门禁 + 两端 `main.ts` 装配 + 修 4 处测试溢出 → 这是全计划的收敛点，任何一处卡住都无法判断「是迁移错了还是门禁没跟上」 | 拆成 3.5a（删除与接线）→ 3.5b（门禁 + 溢出修复）；或至少把「跑门禁修溢出」单列为 3.6，让 3.5 的完成判据只有「`grep` 无残留」 |
| 5-05 | 任务自足 / 重复 | Minor | Task 3.1-2 vs 3.1-3 | 每个扩展包内建 `vitest.config.ts`，同时根 `vitest.config.ts` 又按目录自动生成 project → 同一批测试有两套驱动方式，覆盖率分子可能被算两次 | 保留根配置自动生成，包内 `vitest.config.ts` 只写 `extends`/`mergeConfig` 并注明「仅供 `--filter` 单跑，CI 走根配置」 |
| 5-06 | 跨阶段契约 | Minor | Task 4.2-1 | `backend.prefix` 是 Phase 4 才给 Phase 2 定下的 `ExtensionBackendManifest` 打补丁（Phase 2 的契约面没有 `prefix`）→ 后端契约在 Phase 2 验收后又被改，Phase 2 的 AC 覆盖不到 | 在 Task 2.1 的 manifest 就加上可选 `prefix: str = ""`，Phase 4 只负责使用它 |

**值得肯定**：Phase 3 用「先复制 → 改 import → 迁测试 → 最后删原件 + 禁止 `git mv`」把「迁移期间不可编译」这个最常见的重构事故显式排除了，并且配套「每个迁移任务带 `git status --porcelain packages/features` 为空的护栏 AC」。Phase 1 的 `1.1 ∥ 1.2 → 1.3`、Phase 4 的 `4.1 ∥ 4.2` 都是真并行（文件集不重叠）。

---

### 6. ⚠️ Risk Identification — ⭐⭐⭐⭐

13 条风险，无一条是「可能有 bug」式空话；「插件 bundle 打入第二份 Vue」给出三层防护、「门禁覆盖缺口」要求用负数用例证明规则生效、「迁移窗口双份代码」给出禁止 `git mv` + 不做逐 Task 门禁——这是本报告里质量最高的一节。

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 6-01 | Minor | 风险表 | 缺「`ExtensionOutlet` 无挂载点 / 截图 overlay 真实页面无自动门禁」——即本次评审最致命的问题，风险表没有覆盖 | 补一条：「root 贡献静默不渲染」（影响：截图主功能消失且单测全绿；应对：宿主挂载 `<ExtensionOutlet>` + `smoke` 增截图用例，对应 Dim 4-01） |
| 6-02 | Minor | 风险表 | 缺「前后端启停状态不一致（后端 404 / 前端仍显入口）」的降级语义 | 补一条并写明「后端不可达时保留本地状态、入口按本地状态渲染，静默 404 属已知降级」，或补 AC 消除该缺口（见 Dim 0 路径 3） |
| 6-03 | Minor | 风险表 | 缺「回滚演练」——只在端到端第 17 步提了 `git checkout` 恢复，但没写「install.sh 已改写生产 `~/.broca` 布局后如何回滚」 | 补一句：Phase 2.3 演练在容器/临时 `BROCA_HOME` 下做，或明确 `BROCA_HOME=/tmp/broca-test sh scripts/install.sh` 的沙箱命令 |

---

### 7. ⚖️ Proportionality — ⭐⭐⭐⭐

对「双宿主 + 后端 + 共享包族 + 三功能迁移（约 2900 行源 + 1400 行测试）」这个量级，6 Phase / 17 Task / 102 AC 是合适的，不是过度设计：每个 Phase 结束都有可停下、可演示的状态，且计划自己解释了「为什么不是 3 个 Phase」。

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 7-01 | Minor | Task 5.3 | 一个任务混合了「脚手架生成器 + 外部扩展 fixture/e2e + 11 小节文档 + 3 处既有文档同步」——四件互不依赖的事，任一未完成都让任务卡在未完成态 | 至少把「既有文档同步（步骤 7）」挪到一个独立小任务，它不影响任何 AC 的通过，但会是最后被牺牲的那件事 |
| 7-02 | Minor | Phase 5 整体 | `verify:all` 追加 `verify:extensions:e2e` 会让主门禁变慢（额外的外部扩展构建 + Playwright） | 已经做了正确取舍（不塞进 `verify:visual:web`）；建议再确认 CI 分档（PR 跑 `verify:all`，本地只跑 `verify:static`+`verify:test`），写进文档 |

---

### 8. ✅ Internal Consistency — ⭐⭐

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 8-01 | **Major** | §1 分层图（行 112）、Task 3.1-2（`vitest include: src/backend/**`）、Task 5.3-1（生成 `src/backend/extension.py`）、Task 5.3-6（文档写 `src/backend`） **vs** Task 2.1-7、4.1-1/3、4.2-1、5.3-6（`backend/extension.py`） | 后端扩展代码位置有两套写法：`src/backend/`（4 处）与 `backend/`（5 处）。这不只是笔误——Task 2.3-1 的 rsync 带 `--exclude 'src'`：**如果实际落在 `src/backend/`，生产安装会把整个后端扩展复制成空目录**，三个功能的后端路由在生产全 404，而 dev/pytest 全绿 | 统一为 `extensions/<id>/backend/`（与 `extension.json` 的 `backend.entry` 一致，也与 `--exclude 'src'` 自洽）；同步改 §1 图、3.1-2 的 vitest include（Python 测试不走 vitest）、5.3 生成器与文档 |
| 8-02 | Major | Task 1.3-1 / Task 5.1-3 vs Task 5.1-1/2 | 断言读 `globalThis.__brocaExtensionGlobals?.vue`，但 `globals.d.ts` 只声明 `window.Vue/BrocaUI/BrocaFeatures/BrocaProtocol`，`bindSharedGlobals` 也只写这四个名字，**没有任何任务创建 `__brocaExtensionGlobals`**；且 `bindSharedGlobals` 只在 Web `main.ts` 调用，VS Code 未绑定 → 该断言在 VS Code 上要么恒真（`?.` 短路）要么恒假，双实例防护在 VS Code 侧实际失效 | 由 `bindSharedGlobals()` 同时写 `window.__brocaExtensionGlobals`（并在 `globals.d.ts` 声明）；显式规定「未绑定时跳过校验」或「两端都绑定后强制校验」，并补 `globals.test.ts` 一条用例 |
| 8-03 | Major | Task 2.1-7 / 2.2-6 / G4 判定② 的 `app/tests/` vs Phase 2 阶段-AC、材料表的 `tests/` | 见 Dim 4-04（此为主要维度，此处只记一致性口径） | 统一为 `broca-web/backend/tests/` |
| 8-04 | Minor | 契约 §2 vs Task 4.2-1 | 前后端共用的「唯一 manifest」里，`backend.prefix` 只在 Python dataclass 增加，TS 的 `ExtensionManifest.backend` 仍只有 `entry` → 若 `src/frontend/index.ts` 里 `export const manifest` 带类型标注，`extension.json` 的 `prefix` 会触发 excess property 报错 | TS 契约同步加 `readonly prefix?: string`，并在 `parseExtensionManifest` 里校验「以 `/` 开头、不含 `..`」 |
| 8-05 | Minor | G2 判定方式② | G2 的判定②是「关闭扩展后 `grep -rn "ScreenshotOverlay\|useScreenshot" packages …` 无输出」——这条静态检查与「是否停用」无关，永久为真，无法证伪「停用后痕迹消失」 | 把判定②移到「G2 的一次性前置条件（实现只在 extensions/）」，停用后的主要判定用 ③ 的 `curl` 404 + 第 10–12 步 UI 观测 |

**材料一致性核对（抽样实测，全部通过）**：`packages/features/src/plugin.ts`、`packages/ui/src/registry/{registry,plugin,tokens}.ts`（确认 `ComponentRegistry` 无 `get`、`createUIPlugin` 内部 `new ComponentRegistry()` 不可注入）、`packages/ui/src/tokens/theme.ts`（确认无 `unregisterTheme`、模块级 `registry` Map）、`SLOT_NAMES` 恰 8 项 / `CAPABILITIES` 恰 5 项且含 `clipboard`、`ChatWorkspace.vue` 的 `broca-chat-workspace__actions` + `open-files` + `open-search` + `showFilesEntry` + `<slot name="dialogs" />`、`useChatShell.ts` 的 `searchVisible/openSearch/action`（现状 `if (action === 'search') openSearch()`）、`SettingsPanels.vue` 恰 5 个 `UiTabPane`（加 extensions = 6，与 Task 5.2 的「6 个 tab」断言一致）、根 `vitest.config.ts` 恰 6 个 project、`verify-arch.mjs` 的 `PACKAGES/APPS/TEST_ROOTS/anyType`（`any` 确实只扫 `PACKAGES`，计划要求单开循环是对的）、`eslint.config.mjs` 的 `files: ['packages/**/*.ts']`、`scripts/install.sh` 的 `BROCA_WEB_DIR=~/.broca/web` 与 `BACKEND_ENV_FILE`、`smoke.spec.ts` 确实用 `open-search → chat-search-dialog → /messages/search` 与 `/files → files-screen` 做真页面断言。**这份计划的「现状描述」几乎可以逐条验证为真，非常罕见。**

---

## Issue Summary

| Severity | Count | Description |
|:--------:|:-----:|-------------|
| 🔴 Critical | 1 | 必须在执行前修复（`ExtensionOutlet` 无挂载步骤） |
| 🟡 Major | 9 | 应修复以保证质量（`ExtensionScreen` 无 props 通道、生产路径算错、后端测试目录、`src/backend` vs `backend`、全局符号不一致、5.1/5.2 伪并行、2.3 顺序依赖、样式门禁薄弱、截图无自动门禁）。表格中 8-03 与 4-04 是同一问题的两个视角，不重复计数 |
| 🟢 Minor | 18 | 可选优化（命名、验证方式、任务粒度、风险补充等） |

---

## Verdict

**Overall Score**: 3.5 / 5 ⭐ — ⚠️ **Conditional Pass**

| Verdict | Condition | 本计划 |
|---------|-----------|--------|
| ✅ Pass | 无 Critical、所有维度 ≥3 星、D0 无 Critical | ✗（有 1 条 Critical、Dim 4/8 <3 星） |
| ⚠️ **Conditional Pass** | 仅有轻微 Critical，或部分维度 <3 星（D0 ≥3 星） | ✅ **适用**：唯一 Critical 是「加一个组件挂载点」，Dim 0 = 4 ⭐ |
| ❌ Needs Revision | 存在 Critical / 总分 <3 / D0 有 Critical | ✗（总分 3.5，D0 无 Critical） |

**执行前必须修的 5 项（都是几句话的改动，改完不必整体复评）**：

1. **Task 1.3** 增加「在 Web 与 VS Code 根组件挂载 `<ExtensionOutlet />`」+ 真实宿主树的 wiring 用例（Dim 4-01，Critical）。
2. **Task 1.2 契约**给 `screen()` / `ExtensionScreen` 补 props/scope 通道（Dim 4-02）。
3. **Task 2.1-1** 的扩展根目录默认值改成 `BACKEND_DIR.parents[0] / "extensions"`，并把 dev 断言改成 `<repo>/broca-web/extensions`（Dim 4-03）。
4. **统一后端测试目录**为 `broca-web/backend/tests/`、门禁命令用 `poetry run pytest -q`（Dim 4-04 / 8-03）。
5. **统一后端扩展布局**为 `extensions/<id>/backend/`（配合 `--exclude 'src'`）与共享全局符号为 `window.__brocaExtensionGlobals`（Dim 8-01 / 8-02）。

**Recommendation**：修完上述 5 项 + Dim 0 的「补充两条 AC」（截图 overlay 的 smoke 用例、文件页/搜索弹窗的 computed-style 快照），这份计划可以直接进入 `create-tasks`。**不需要重做方案**——扣分全部落在「少写了一个挂载点、一个传参通道、一个路径前缀」这类局部缺口上，架构、目标契约、AC 风格、风险表都属于可直接沿用为模板的水平。

**Summary**：这是一份质量显著高于平均的计划：4 条 `G#` 全部是可观测行为、102 条 AC 全部带具名验证与目标映射、迁移策略用「复制→改→迁测试→删原件 + 禁 `git mv`」规避了重构期不可编译、风险表 13 条全部可操作。真正的风险不在「计划写得不好」，而在三个静默失效点：**截图 overlay 因为没人挂 `ExtensionOutlet` 而不渲染**、**生产环境下 `parents[1]` 把扩展目录算到 `~/.broca` 导致后端扩展全失效**、**`src/backend` 与 `backend` 两套布局让 `--exclude 'src'` 有机会把后端扩展复制成空** —— 三者都能让「任务清单全勾、单测全绿、dev 手工验过」的交付在生产或 VS Code 上塌掉。把上面 5 项补上即可开工。
