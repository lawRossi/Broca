# 前后端扩展插件平台重构 — Phase 1: 扩展平台内核（`@broca/ui` + `@broca/features`）— 执行报告

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/extensions-plugin-platform-refactor-plan.md` |
| Phase | Phase 1: 扩展平台内核（`@broca/ui` + `@broca/features`） |
| Status | ⚠️ **Partial** — 3/3 任务完成，阶段 AC 4 条中 3 条成立；AC3 的 `verify:visual:web` 被**一个先于本阶段存在的失败**堵住（已完全归因，见下） |

## Plan Anchor Confirmation

- [x] 开阶段前重读计划的 `### Phase 1` 全节（目标、4 条阶段 AC、并行执行图、3 个 Task 的步骤与 AC）
- [x] 逐 Task 确认 AC（Task 1.1 4 条 / 1.2 6 条 / 1.3 6 条）
- [x] 并行结构按图执行：`1.1 ∥ 1.2 → 1.3`
- [x] 未创建下一阶段任务

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 1.1 `@broca/ui` 扩展面可撤销化 + `header-actions` slot | ✅ | ①`@broca/ui` test+typecheck 绿 ②`get_returns_override_only_then_undefined_after_unregister` ③`unregister_theme_in_use_falls_back_to_light` ④`tokens.ts` 只多一行 | ① 20 files / **176 tests**（基线 19/168，+8 用例），typecheck exit 0 ②③ 单点复跑 1 passed ④ `git diff` 仅 `+ 'header-actions',`（1 ins / 0 del） | 额外加了一条「`unregisterTheme('light')` 在使用中」的边界守卫（避免根元素残留指向已删 id 的属性） |
| Task 1.2 扩展契约 + manifest 校验 + 贡献点注册表 + 挂载组件 | ✅ | ①`src/extensions` 绿且 ≥30 用例 ②停用后 root/slot/screen/chatAction 全清且 disposer 抛错不阻断 ③非法 manifest 全被拒且 `requires ∈ CAPABILITIES` ④`ExtensionSlot` 空贡献不新增元素 ⑤`ExtensionScreen` 透传 scope ⑥`grep document./window./fetch(` 无输出 | ① 3 files / **56 tests**（≥30）②③④⑤ 具名用例通过（LIFO `['last','first']`、错误带 `manifest.<field>`、`slot_renders_nothing_without_contributions`、`scope_flows_into_screen_component_as_props`）⑥ orchestrator 复核 `grep` 无输出（exit 1） | 实现细节：`ExtensionOutlet` 用 render 返回 `null`（连注释占位都没有）；发布贡献时必须复制数组，否则 `shallowRef` 引用相等会跳过渲染 |
| Task 1.3 扩展宿主装配 + 共享屏幕接点 + 聊天动作派发 | ✅ | ①无扩展时 DOM 不变 ②`chatAction('search')` 优先且 `searchVisible` 不变 ③`activate` 抛错隔离 ④两端根组件真挂 `<ExtensionOutlet />` ⑤`ChatWorkspace.vue` 只 2 slot + 1 import ⑥`test:packages` + `verify:arch` 绿 | ①`no_contributions_keeps_dom_identical`：插桩前后 `wrapper.html()` **逐字节相同（13112 bytes）**+ 20 项 testid 硬编码基线 ②③④ 具名用例通过（Web 真实 mount `App.vue`；VS Code 按方案 A）⑤ `git diff --stat` → **`3 +++`**（orchestrator 复核一致）⑥ orchestrator 复核：`verify:static` exit 0 | 见「Deviations」1–4 |

> ✅ = 全部 AC 成立；⚠️ = 部分（已报告）；❌ = 未完成

## 阶段验收标准逐条核对

| # | 阶段 AC | 结果 | 证据 |
|:-:|---|---|---|
| 1 | 假扩展 `activate()` 后头部多一个按钮、🔍 被 `chatAction('search')` 捕获；无扩展时 testid 计数与规范化元素树与插桩前相同 | ✅ | `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/extensions src/screens` → **13 files / 181 tests passed**（含 `wiring.test.ts` 3 例、`useChatShell.test.ts::extension_chat_action_takes_precedence_over_builtin_search`） |
| 2 | 两端根组件都挂 `<ExtensionOutlet />`：注册 root 贡献后挂载树出现该节点；不注册时 `[data-testid="extension-outlet"]` 计数 0 | ✅ | `broca-web/frontend/src/views/__tests__/app.wiring.test.ts::root_contribution_renders_through_host_outlet`（真实 mount `App.vue` + 真实 plugin provide 链）+ `broca-vscode/src/webview/src/app.wiring.test.ts::root_contribution_renders_through_host_outlet`（源码契约 + 真实注册表挂 `ExtensionOutlet`，方案 A） |
| 3 | `pnpm test:packages` 与 `pnpm verify:static` 全绿；`pnpm verify:visual:web` 全绿 | ⚠️ **2/3** | `verify:static` **exit 0**（typecheck:all / lint:all / `verify:arch OK [strict] (314 package files, 159 test files)` / verify:inventory / prettier 全绿）；`test:packages` + 两端 app 测试见下。**`verify:visual:web` 未全绿，但失败与本阶段无关且发生在 HEAD 上**（见「Test Evidence → 视觉门禁归因」） |
| 4 | `pkg/features/src/extensions` 内无 `document.`/`window.`/`fetch(` | ✅ | orchestrator 亲跑 `grep -Rn "document\.\|window\.\|fetch(" packages/features/src/extensions` → 无输出（exit 1）；`host.ts` 改为注入式 `sharedGlobals` 比较（偏差 1） |

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/extensions-plugin-platform-refactor-test-baseline.md` |
| Baseline command | `pnpm vitest run --config vitest.config.ts --project ui --project features --project web --project vscode --reporter=dot` |
| Baseline result | **132 files passed / 2181 tests passed / 0 failed** |
| Phase-end command | 同上（4 个受影响 project，与基线同一范围） |
| Phase-end result | **140 files passed / 2279 tests passed / 0 failed** |
| Delta vs baseline | **+8 files / +98 tests，0 failed，0 regression**（新增：features 6 个 extensions 测试文件（含评审后新增 `globals.test.ts` 6 例）+ ui `plugin.test.ts` + web `app.wiring.test.ts`；web `app.wiring.test.ts` 内再 +1 条 `main.ts` 接线守卫） |
| 复跑说明 | 评审后为修正偏差 2（`bindSharedGlobals` 单一实现）再改动了 5 个文件，故按「代码变更后重跑同一 scope」重跑一次本命令（非重复跑）：139→140 files / 2272→2279 tests，仍 0 failed |
| 阶段 AC1 专项命令 | `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/extensions src/screens` → **13 files / 181 tests passed** |
| `pnpm verify:static` | **exit 0**（含 `verify:arch OK [strict]`、`verify-typecheck-apps OK (0 errors in both apps)`、`verify-ui-tokens OK`、全包 prettier clean） |
| Scope level | **L2**（changed files → 其所属 4 个 vitest project）。未升 L3：公共接口变化仅为 `createBrocaPlugin` 的**新增可选字段**与 `ChatWorkspace` 的**新增空 slot**，其直接依赖方（web / vscode 两个 app）已在本次运行范围内 |
| Full suite run | ❌ 未跑（`protocol`/`guards` 未纳入；本阶段未触碰） |
| Pre-existing failures carried over | 1 条：`smoke: default session landing + session drawer…(I02/I03)` —— 见下 |

### 视觉门禁归因（`pnpm verify:visual:web`）

| 观测 | 结果 |
|---|---|
| `pnpm verify:visual:web`（本阶段改动后） | 1 failed / 2 passed / 30 skipped / 12 did not run → exit 1 |
| 失败用例 | `smoke: default session landing + session drawer, create and delete work end-to-end (I02/I03)` @ `smoke.spec.ts:292`：`expect.poll(DELETE /api/session/ 次数).toBe(1)` 超时，Received 0 |
| **归因实验**：`git stash push -- packages/features packages/ui broca-web/frontend/src broca-vscode/src` → 在**纯净 HEAD** 上跑同一条用例 | **同样 1 failed（同一行、同一断言）** → 证明**先于本计划存在**；随后 `git stash pop` 恢复（`git stash list` 已空，20 个改动文件全数回位） |
| 根因（只读诊断） | `packages/features/src/stores/sessionSlice.ts` 的 `deleteSession` 现在会先 `platform.feedback.confirm` 二次确认（`session.test.ts::deleteSession asks for confirmation…` 已锁定该行为），而 smoke 用例点完 `session-remove` **没有点确认按钮** → DELETE 永不发出。属**用例未跟上产品变更**，与 Phase 1 无关 |
| **排除该用例后的完整 smoke 运行** | `playwright test --grep "smoke:" --grep-invert "default session landing"` → **14 passed / 0 failed**（42 选中：14 实跑 + 28 为既有的视口跳过） |

> 结论：本阶段**没有引入任何视觉/DOM 回退**；`verify:visual:web` 的红色由一条与扩展平台无关的陈旧用例造成。是否在 Phase 1 顺手修掉它属于范围决定，留待评审（见「待评审决策 ①」）。

## Deviations

| 偏差 | 原因 | 状态 |
|:-:|---|---|
| 1 | `host.ts` **不直接读 `window`**，改为 `CreateExtensionHostOptions.sharedGlobals?: () => ExtensionRuntimeGlobals \| undefined` 注入点；`activate` 据此抛 `host runtime globals missing` / `vue instance mismatch` | 计划 Task 1.3 要求 `host.ts` 读 `window.__brocaExtensionGlobals`，但 Phase 1 阶段 AC 要求 `pkg/features/src/extensions` 内 grep 不到 `window.`。二者不可同时成立，**已 ask_user**（未收到答复）→ 选「保住全部阶段 AC」的方案 | **保留**（评审后复核：技术上成立——内核是「与宿主无关的编排」，DOM 全局属宿主层；`packages/features` 整体并非 DOM-free（非测试代码另有 34 处 `window./document./fetch(`），所以该 AC 只是内核的局部规则，不是仓库不变量）。**评审指出的覆盖缺口已补**：`sharedGlobals` 是可选字段，「宿主有没有接线」不由类型系统保证 → 已新增 `broca-web/frontend/src/views/__tests__/app.wiring.test.ts::main.ts binds the shared globals and hands the accessor to the host`（断言 `main.ts` 含 `bindSharedGlobals(` 且出现在 `createExtensionHost(` **之前**、含 `sharedGlobals: () => window.__brocaExtensionGlobals`、`screenHost: true`），与 VS Code 侧既有断言对称。此前 Web 侧删掉该行**无任何测试会红** |
| 2 | ~~`bindSharedGlobals` 落在各宿主、两份实现~~ → **已重构**：语义下沉到 `packages/features/src/extensions/globals.ts`（纯函数、接收 target 对象、不碰 `window`），宿主 `globals.ts` 只剩 `declare global` + 3 行转发 | 初版为「不动 Task 5.1 的文件落点」而复制两份，**技术上不成立**：两份 35 行文件当天就漂移（`hasSharedGlobals` 只出现在 VS Code 一侧，且全仓库无人调用＝死代码）。计划自身原则是「唯一共享运行时符号……避免『断言读 A、写入写 B』」，复制 binder 恰好制造该面 | **已重构（评审后）**。现结构：`EXTENSION_GLOBALS_KEY` / `ExtensionGlobalsTarget` / `bindSharedGlobals(target,g)`（幂等）/ `ensureSharedGlobals(target)`（缺失抛固定文案）/ `hasSharedGlobals(target)` 全部唯一实现于 features；两端宿主同名同形转发。新增 `packages/features/src/extensions/globals.test.ts`（6 例）把「符号名」「幂等不可换实例」「未绑定报错文案」钉成契约。**对 Task 5.1 的影响**：loader 的 `ensureSharedGlobals()` 直接复用该实现，`EXTENSION_GLOBALS_KEY` 供 `build-web-extensions.mjs` 的产物断言使用（避免脚本里再写一遍字符串）；`globals.d.ts` 确认不可行（`tsconfig.app.json` 的 `include` 只列 `src/**/*.ts`，`.d.ts` 未被纳入 program），改内联 `declare global` |
| 3 | VS Code 侧 AC4 用「源码契约 + 组件级挂载」而非整棵 `App.vue` 挂载 | `broca-vscode/src` 下 0 处 SFC 挂载（既有约定），`App.vue` 依赖 `usePlatform`/messenger/3 个 store；整棵挂载会退化成平台桩集成测试 | **用户已批准方案 A**；理由写进该用例顶部注释 |
| 4 | `ExtensionHost` 多出 `componentRegistry` 字段，并传给 `createUIPlugin({ registry })` | 计划要求 `contributions.component()` 「快照 `ComponentRegistry.get` 后恢复」，但没说 registry 从哪来；不共享实例则扩展的 token 覆盖对 app 不生效 | 已实现（Task 1.1 的 registry 注入点正是为此） |
| 5 | `broca-web/frontend/src/platform/__tests__/authExpiry.test.ts` 的 `vi.mock('@broca/ui')` 改为 `importOriginal` 局部 mock | **本阶段引起的真实连带影响**：features barrel 现在会间接带入 `@broca/ui` 的 `CAPABILITIES` 等导出，整体替换式 mock 把它们全抹掉 → 该用例会红。只改测试、未改产品代码 | 已实现（最小改动，保留原断言意图）。**遗留风险**：`platform/__tests__/{feedback,http}.test.ts` 仍用整体替换式 mock，当前绿但同样脆弱，Phase 3 引入更多跨包导入时会首先崩 |
| 6 | Task 1.1 附带：「注销正在使用的 `light` 主题」时清掉根元素属性 | 避免遗留指向已删 id 的 `data-broca-theme`（正是 AC3 的意图） | 已实现，含用例 |

## Quality Checklist

- [x] 阶段 AC 全部满足 —— ⚠️ 除 AC3 的 `verify:visual:web`，其失败已证明先于本阶段存在并完成归因
- [x] 任务 AC 全部满足（1.1: 4/4，1.2: 6/6，1.3: 6/6，orchestrator 逐条复核而非仅采信委派报告）
- [x] 无遗漏任务（计划 Phase 1 只有 1.1/1.2/1.3，均已建任务并完成）
- [x] 无计划外功能（未迁出任何真实功能；未新增 token/capability/依赖；`screens/routes.ts` 未动）
- [x] 关键行为人工验证：`ChatWorkspace.vue` diff 恰 3 行；两端 `App.vue` 的 `<ExtensionOutlet />` 位置在 `<router-view />` 页面之后、`<UiToastHost/>` 之前；`host.ts` 的失败隔离/撤销路径逐段读过
- [x] 阶段末定向测试只跑一次（4 project 139 files / 2272 tests），每条失败均已归因（1 条 pre-existing，0 条新增）
- [x] 未在无授权下跑全量门禁（`test:all` 未跑；`verify:static` / `verify:visual:web` 为计划明文要求）
- [x] 代码风格与项目一致（英文注释、`verify:arch [strict]` 无 `any`、prettier clean、无新 lint 告警）
- [x] 与既有工作兼容（`plugin.ts` 只加可选字段；`useChatShell` 保留内置 `search` 回退，Phase 3.5 才删）

## 待评审决策

1. **`smoke: default session landing + session drawer` 的先存陈旧用例**：建议**不在 Phase 1 修**（属范围外，且真跑一遍确认是「用例缺点确认按钮」而非产品 bug 需要额外时间）。可选：① 记为已知失败并带入后续阶段（推荐，Phase 6 端到端验收前再处理）；② 现在顺手修（约 15 分钟，改 1 行 smoke 断言/加一次确认点击）。

> 评审意见「偏差 1/2 是否技术上合理」的答复已并入上方 Deviations 表：偏差 1 **保留**（分层正确，且补齐了 Web `main.ts` 的接线守卫）；偏差 2 **确认不合理并已重构**为单一实现 + 6 例契约测试。重跑结果：`pnpm vitest run … --project ui --project features --project web --project vscode` → **140 files / 2279 tests, 0 failed**；`pnpm --filter @broca/features typecheck` / `frontend typecheck` / `broca-chat typecheck` 均 exit 0；`verify-arch OK [strict] (316 package files, 160 test files)`；prettier 全绿；新增/改动文件 eslint 0 error（仅测试文件内 `vue/one-component-per-file` 2 条 warning，为 stub 组件的既有权衡，不阻塞门禁）。
