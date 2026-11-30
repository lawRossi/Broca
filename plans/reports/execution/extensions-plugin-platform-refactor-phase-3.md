# Phase 3 执行报告：三个内置扩展迁移

- 计划：`plans/extensions-plugin-platform-refactor-plan.md`（Phase 3，Task 3.1–3.6）
- 范围：把**截图**、**消息搜索弹窗**、**文件预览页**从 `packages/features` / `broca-web/frontend` 迁到
  `extensions/{screenshot,message-search,file-preview}`（内置、默认开启），宿主改为「静态装配 + 槽位/screen 贡献」。
- 结果：**6/6 Task 完成，5/5 阶段验收标准绿**；`pnpm verify:test` / `verify:static` / `verify:arch` /
  `verify:build` / `verify:visual:web` / `verify:coverage` 全部 exit 0。

## 1. 阶段验收标准（逐条证据）

| # | 阶段 AC（计划原文） | 结果 | 证据 |
|---|---|---|---|
| 1 | 三个 workspace 包，`extension.json` 合法（builtin、apiVersion 1） | ✅ | `id/name/version/apiVersion:1` + `"loading": "builtin"`；`parseExtensionManifest` 在包 `index.ts` 里对每个清单做运行时校验（清单写错 = import 那一刻炸） |
| 2 | 实现只存在于 `extensions/` 下 | ✅ | `scripts/frontend/__tests__/no-feature-residue.test.mjs`（6 例）：7 个所有权标记在 `packages/**` + 两端 `src/**` 的**文本与路径**均为 0 命中，且 `packages/**` 不得 `from '@broca/ext-*'`；含 3 条 fixture 注入灵敏度 + 1 条反向放行 |
| 3 | 迁移后每个功能的 `it` 数 ≥ 迁移前 | ✅ | 截图 **54**（基线 50）、消息搜索 **21**（17）、文件预览 **45**（41）；`it` 只增不减（新增 activate/screen-route/pathUtil 用例） |
| 4 | 两端行为一致 + 截图 overlay 在真实页面可见 | ✅ | 两端共用 `useChatShell` + `ChatWorkspace` 槽位，`broca-vscode/src/webview/src/app.wiring.test.ts`（+3 例）锁定「入口静态装配三扩展」「App.vue 不再内建搜索弹窗/📂」「无文件页且 `screenHost:false`」；**真实页面**证据：`smoke: screenshot overlay`（`Ctrl+Shift+X` → `[data-testid="screenshot-overlay"]` 可见 → `Escape` 消失） |
| 5 | `open-files` / `files-screen` / `chat-search-dialog` 计算样式与迁移前一致 | ✅ | `smoke: files & search dialog computed styles`：7 + 5 + 4 个属性与 `docs/visual-baseline/smoke/web-computed-styles.json`（迁移前实测值）逐字段 `toBe`，全绿 |

## 2. 执行概览

| Task | 内容 | 负责人 | 结果 |
|---|---|---|---|
| 3.1 | 扩展目录骨架 + 工作区/构建/守卫基座 | delegatee（`assistant`） | 8/8 AC；guards 8 文件 / 75 用例绿；A2 spike 通过（但要求 `broca-vscode` 声明 `@broca/ext-*` 依赖） |
| 3.2 | 截图扩展 | 我 | 54 用例、typecheck/build 绿、`packages/features` 零改动 |
| 3.3 | 消息搜索扩展 | delegatee | 21 用例、typecheck/build/eslint/prettier 绿 |
| 3.4 | 文件预览扩展（含 `/files` 整页 + 📂） | delegatee | 45 用例、typecheck/build 绿 |
| 3.5 | 删原件 + 两端接线 + `/files` 路由壳 + 残留守卫 | 我 | 5/5 AC（详见 §3） |
| 3.6 | 全量门禁 + 计算样式基线 + 截图 smoke + 覆盖率 | 我 | 7/7 AC（详见 §4） |

阶段内共删除宿主侧 **19 个文件**（截图 8、文件预览 4、搜索弹窗 2、`FilesScreen.vue`、`views/Files.vue`、`files.view.test.ts`），
`packages/features/src/index.ts` 摘掉 4 组导出；净变化（含 Phase 1–2 的同批未提交改动）−
`40 files changed, 443 insertions(+), 5150 deletions(-)`。

## 3. Task 3.5 明细

- **新增**：`components/message/pathUtil.ts`（`fileBaseName`，+3 用例，`DiffDialog` 改用）、
  `broca-web/frontend/src/views/ExtensionScreenRoute.vue`（15 行，`?path=` 单一事实源 →
  `<ExtensionScreen name="files" :scope="{ path }" />`）、`views/__tests__/extensionScreenRoute.test.ts`（4 例）、
  `scripts/frontend/__tests__/no-feature-residue.test.mjs`（6 例）。
- **行为面收敛**：`useChatShell` 删除 `showFilesEntry` / `searchVisible` / `openSearch`，`search` 兜底改成纯转发
  （`chatActionFor(action)`）——**宿主不再是任何 message action 的 owner**；`ChatWorkspace` 只保留
  `<ExtensionSlot name="header-actions" />` 与 `<ExtensionSlot name="dialogs" />` 两个槽。
- **接线**：两端 `main.ts` 静态 import 三个 `@broca/ext-*`，`void activateBuiltins().finally(() => app.mount('#app'))`
  ——激活只让出微任务，首帧即带全部贡献；顺序 截图 → 消息搜索 → 文件预览。
  `broca-web/frontend` 与 `broca-vscode` 的 `package.json` 各加 3 条 `workspace:*`（A2 spike 证明：workspace 依赖解析才能
  让扩展包里的 `.vue` 走宿主的 `vue()` 插件，path alias 不行）。
- **测试收敛**：`chat.view.test.ts`（去 stub/去 `showFilesEntry`，改为「宿主不再渲染搜索弹窗 + 🔍 只转发 action」）、
  `screens.test.ts`（去 `FilesScreen`，新增「header 不再内建文件预览入口 + 槽位仍在」）、
  `capabilities.wiring.test.ts`、`dialog.test.ts`（搜索弹窗 2 例随组件迁走）、`router/__tests__/guard.test.ts`（mock 目标改为路由壳）。

## 4. Task 3.6 明细与指标

### 4.1 门禁

| 命令 | 结果 |
|---|---|
| `pnpm typecheck:all` | exit 0（6 包 + 两端） |
| `pnpm test:all` | **178 文件 / 2578 用例全绿**（连续 3 次） |
| `pnpm lint:all` / `pnpm format:all` | exit 0 |
| `pnpm verify:arch` | `verify-arch OK [strict]`（303 package files / 39 extension files / 169 test files；apps el-tags=0，unregistered channels=0）+ 两端 `vue-tsc` 0 error + UI token 检查 OK |
| `pnpm verify:build` | exit 0（`build:all` + `package:vsix` + `verify:webview-css`） |
| `pnpm verify:visual:web` | **17 passed / 34 skipped，exit 0**（3 视口 × 10 页面 + 交互用例） |
| `pnpm verify:coverage` | exit 0（见 4.3） |

### 4.2 新增两条真实页面 smoke（`broca-web/frontend/e2e/visual/smoke.spec.ts`）

- `smoke: files & search dialog computed styles` —— 读基线 JSON，逐字段比对
  `open-files`（display/width/height/padding/color/background-color/border-radius）、
  `files-screen`（display/width/padding/font-size/grid-template-columns）、
  `chat-search-dialog`（position/width/top/max-height）。这条用例是「📂 搬出 `ChatWorkspace` 后样式不变」的**唯一**机器证据：
  它同时证明扩展贡献的按钮仍命中宿主的 `:deep()` 规则、`/files` 经 `ExtensionScreenRoute` 渲染后布局未变。
- `smoke: screenshot overlay` —— `addInitScript` 伪造 `getDisplayMedia` 返回一路 `canvas.captureStream()` 的合成屏幕，
  `Ctrl+Shift+X` → `[data-testid="screenshot-overlay"]` + `screenshot-frame` 可见 → `Escape` 消失。
  它是「root 贡献真的挂到了页面上」（而非只存在于 `registry.roots()`）的唯一真实页面证据。
  **踩坑记录**：canvas 必须在 `captureStream()` **之后**继续绘制（rAF 画十几帧）才会产帧，否则 `video.readyState` 恒为 0
  → `videoWidth=0` → 截图逻辑抛「未能读取屏幕画面」。已写进用例注释。

### 4.3 覆盖率（阈值全部满足）

| 范围 | lines | 阈值 |
|---|---|---|
| `extensions/*/src/**` | **89.21%** | 60 |
| `packages/features/src/**` | **82.42%** | 70 |
| `packages/ui/src/**` | 90.84% | 70 |
| `packages/protocol/src/**` | 95.16% | 70 |
| `broca-web/frontend/src/**` | 80.38% | 50 |
| `broca-vscode/src/**` | 60.23% | 50 |
| 全仓 | 79.78%（9692/12147 行） | — |

### 4.4 首屏体积

Web 首屏（entry + preload）**467 856 B**，预算 512 000 B，仍有 44 kB 余量；`bundle-budget` 5 例全绿。
迁移前是 406 443 B —— **+61 kB**，原因是三个内置扩展从「路由懒加载块」变成「入口静态块」（Task 3.5 步骤 12 的指定做法）。
Phase 5 的运行时加载器改成 `await completeSharedRuntime()` + 动态 `import()` 后可回收这部分。

## 5. 修掉的两个「非迁移本体」问题

### 5.1 `smoke: default session landing…`（Phase 1 carried-over，红）

删除会话在 Phase 1 改为**先确认再删**（`sessionSlice.deleteSession` → `feedback.confirm`），但 smoke 用例仍假设
「点删除 → 立刻 DELETE」，于是在真实页面上永远等不到请求。已按当前产品行为补齐确认框交互
（`.ui-confirm` 可见 → 文案含会话名 → 点 `.ui-confirm__accept`）。**只改断言与交互步骤，未动产品代码。**

### 5.2 vitest 跨 project 变换缓存污染（Phase 3 新增 project 引入，偶发红）

`session.test.ts`（`text-overflow: ellipsis`）在 `extensions/*` project 加入全量运行时**必红**，单跑/`--no-cache` 却绿。根因：

1. `@vitejs/plugin-vue` 的 `data-v-*` scope id 取自「文件相对 project root 的路径」，所以
   `packages/features/.../SessionCard.vue` 在 `root: packages/features` 与 `root: extensions/<id>` 下编译出**两个不同 id**；
2. vitest 所有 project 共用同一个磁盘变换缓存桶（`node_modules/.vite/vitest`），于是一个 project 复用了另一个的产物：
   组件带 id A、注入的 CSS 带 id B → 样式静默不命中 → `getComputedStyle` 读到初始值（`clip`）。

尝试过并**否决**的两条路：per-project `cacheDir`（vitest 忽略 Vite 的 per-project `cacheDir`，仍哈希进同一桶）；
统一 `root` 为仓库根（扩展包的 `vue` 解析失败）。最终方案：工作区级 `test.cache: false`，
把「缓存复用」换成「变换必重算」，理由与证据写进 `vitest.config.ts` 的注释。实测无额外耗时（16.4s → 16.4s）。

## 6. 偏差与需要知晓的决定

1. **`ctx.features` → 具名 import**（Task 3.3）：消息搜索扩展从 `@broca/features` 具名 import store，而不是读
   `ctx.features`。原因：内置扩展阶段宿主只同步绑定 `vue`，`ctx.features` 是**运行时加载器补全**后才可用的端口，
   读它会抛 `host runtime globals missing`。这是「内置扩展 vs 外部扩展」的已知分界，Phase 5 的加载器会先
   `await completeSharedRuntime()`，届时这条耦合可以去掉。README 已记录该唯一耦合点。
2. **`notify` 在 message-search 中未被使用**：该扩展没有需要反馈的失败路径，`activate(ctx)` 只登记贡献。
3. **`pinia` 进入 `extensions/message-search` 的 devDependencies**：它的 `chatSearchResults.test.ts` 需要真实 store。
4. **Task 3.1 遗留的 JSON 缩进**已顺手修好（`extension.json` prettier 化）。
5. **首屏 +61 kB**（见 4.4），预算内但不归零；Phase 5 回收。
6. **`smoke.spec.ts` 的两条既有断言更新**（5.1）+ **`session.test.ts` 无改动**（最终方案落在配置层，测试断言保持原样）。

## 7. 下一阶段（Phase 4）就绪状态

- 后端扩展宿主（Task 2.1）与扩展目录骨架（Task 3.1）已就位，`extension.json` 已支持 `backend.entry` 字段（Phase 4 填充）。
- 前端的「静态装配」在 Phase 5 会被「加载器 + 启用状态对账」替代：届时 `main.ts` 的 `activateBuiltins()` 应换成
  从后端 `GET /api/extensions` 拉清单 → `await completeSharedRuntime()` → 动态 `import()` 的顺序。
- 守卫清单（`no-feature-residue`、`bundle-budget` 的「barrels 必须懒加载」、`verify-arch` 的扩展反向依赖规则）
  已为 Phase 5 的外部扩展准备好。
