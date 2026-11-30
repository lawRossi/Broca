# Agent 配置弹窗：单模型自动回填 + 保存成功 Toast（Web / VS Code 统一）

## 概述
- **目标**：用户原话 —— 「agent配置弹窗，选了llm provider后，如果只有一个模型要自动回填；另外保存成功要有toast提示，保存逻辑web和vs code要统一一套实现」。
- **背景**：探索确认 Web（`broca-web/frontend/src/views/Chat.vue`）与 VS Code（`broca-vscode/src/webview/src/App.vue`）**已经共用** `packages/features/src/components/session/AgentConfigDialog.vue` 和 `packages/features/src/screens/useChatShell.ts` → `agentSlice.saveAgentConfig` 这一条保存路径；缺的是（a）弹窗 `onProviderChange`/`loadModels` 没有单模型回填，也没有 `CreateSessionDialog.vue` 里的过期响应保护；（b）保存成功没有任何反馈（`agentSlice` 只在失败时 `feedback.error`）；（c）VS Code 的 `createFeedback` 把提示发到 `postLegacy('showMessage')`，扩展宿主没有对应 case，提示在界面上不可见。
- **用户已确认的决策**：VS Code 也用**应用内 toast**（`@broca/ui` 的 `toast.success`，复用两端已挂载的 `UiToastHost`），不新增 VS Code 原生通知与宿主 IPC case。
- **约束条件**：只改前端 workspace 的 TS/Vue；后端 `PUT /session/{id}/agents/{agent_id}/config` 不变；不引入平台专属保存分支；遵循单测隔离（不读真实 `~/.broca/`、不开真实端口）。
- **非目标**：不改 `CreateSessionDialog` / `LLMConfigPanel` 已有逻辑；不改后端 API 与响应结构；不把 VS Code 其他反馈级别（info/warn/error）从 legacy 上迁移（避免破坏既有 `'posts showMessage with the matching level'` 契约）；不改变保存后弹窗自动关闭的行为；不做视觉重设计。

## 目标契约（Goal Contract）
> 逐条 G# 是用户能观察的行为，不是代码改动。执行完计划后按此表逐条验收。

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | 在 Agent 配置弹窗的 Provider 下拉里选中一个「只返回一个模型」的 provider（Web 或 VS Code） | Model 下拉立即显示该唯一模型的名称，无需再手动点选；选中「多个模型」的 provider 时 Model 清空且不自动选；快速连续切换 provider 时，慢响应不会把旧 provider 的模型列表/回填覆盖到新 provider 上 | 具名测试 + 编号人工步骤：① 打开弹窗 ② 选单模型 provider ③ 看 Model 字段 ④ 切多模型 provider ⑤ 看 Model 清空 | Task 1.1；参考现成实现 `CreateSessionDialog.vue:118-140`（含过期响应守卫），未知：UiSelect 触发 `@update:model-value` 的时机需用测试验证 |
| G2 | 在 Web 和 VS Code 的 Agent 配置弹窗点「保存」，后端返回成功 | 两端都在页面内出现成功 toast（`toast.success`，`UiToastHost` 渲染）；失败时只出现错误提示，绝不出现成功 toast | 具名测试（store 反馈 + web/vscode feedback adapter）+ 编号人工步骤两端各做一次成功/失败保存 | Task 1.2 + 1.3；未知：VS Code webview 的 `UiToastHost` 是否已挂载 —— 已确认 `App.vue:501` 挂载，风险低 |
| G3 | 用户在任一端修改 agent 配置并保存 | 请求参数与缓存更新逻辑两端一致：只存在一条 `saveAgentConfig → apiClient.call('updateAgentConfig')` 实现，Web/VS Code 的弹窗都把 `@save` 交给同一个 `shell.saveAgentConfig` | 具名测试 + 源码契约断言（两端 wiring 测试均指向同一个共享 handler；共享 store 测试同时覆盖成功反馈、缓存 patch、失败反馈） | Task 1.3 + 1.4；当前代码已满足主链路，风险在于有人新加平台专属分支，靠 wiring 守门 |

**端到端验收脚本**（执行到 Task 1.4 时照此跑一遍，记录每条 G 的观测结果）：
1. `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/session/session.capabilities.test.ts` —— 单模型回填 / 多模型清空 / 过期响应三个用例全绿（G1）。
2. `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/stores/agent.test.ts` + `--project web .../platform/__tests__/feedback.test.ts` + `--project vscode .../platform/feedback.test.ts` —— 成功 toast、失败无成功 toast、两端 adapter 映射全绿（G2、G3）。
3. `pnpm exec vitest run --config vitest.config.ts --project web broca-web/frontend/src/views/__tests__/app.wiring.test.ts --project vscode broca-vscode/src/webview/src/app.wiring.test.ts` —— 两端均绑定共享 `shell.saveAgentConfig`（G3）。
4. 人工：Web 访问聊天页 → AgentSidebar 点 Agent 卡片 → 配置弹窗里选一个只有 1 个模型的 provider → Model 自动出现该模型 → 点保存 → 页面内出现成功 toast；用不可达/只读配置再保存一次 → 只出现错误 toast（G1、G2）。
5. 人工：VS Code 打开 Broca 聊天面板 → 同一流程重复步骤 4 → 同样看到自动回填与成功 toast（G1、G2、G3）。
6. `pnpm typecheck:all`（或至少 `pnpm --filter @broca/features typecheck && pnpm --filter broca-chat typecheck:webview && pnpm --filter frontend typecheck`）—— 新增 `FeedbackPort.success` 后所有实现与测试桩类型完整（enabling）。

## 目标覆盖矩阵

| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | Task 1.1 AC1、AC2、AC3 | `AgentConfigDialog` 单模型回填用例 / 多模型清空用例 / 过期响应用例 |
| G2 | Task 1.2 AC1、AC2；Task 1.3 AC1、AC2 | `saveAgentConfig 成功后...` / `saveAgentConfig 失败时...` / web 与 vscode 的 `success maps to toast.success` 用例 |
| G3 | Task 1.3 AC1；Task 1.4 AC1、AC2 | 共享 store 用例 + 两端 wiring 断言；任一端被改成平台专属保存即红 |

**未被覆盖的 G**：无。

## 相关材料
- `packages/features/src/components/session/AgentConfigDialog.vue:184-195`（`loadModels`）、`:238-242`（`onProviderChange`）、`:252-304`（`buildConfigContent`/`submit`）—— 本次改动主体，两端共用。
- `packages/features/src/components/session/CreateSessionDialog.vue:118-140`（单模型回填 + `if (form.provider !== requested) return` 过期守卫）、`:188-192`（provider 切换）—— 直接参考实现。
- `packages/protocol/src/ports/platform.ts:13-18`（`FeedbackPort`）；`packages/ui/src/primitives/overlay/toast.ts:16-43`（`toast.success`）；`packages/ui/src/primitives/overlay/index.ts:7-8` + `broca-web/frontend/src/App.vue:13` + `broca-vscode/src/webview/src/App.vue:501`（`UiToastHost` 已挂载）。
- `packages/features/src/stores/agentSlice.ts:177-200`（唯一保存实现：PUT + 缓存 patch + 失败 `feedback.error`）；`packages/features/src/screens/useChatShell.ts:227-238`（两端共享的 `saveAgentConfig` 绑定）。
- `broca-web/frontend/src/platform/feedback.ts:18-31`、`broca-vscode/src/webview/src/platform/feedback.ts:18-27`（两端 feedback adapter）；`broca-vscode/src/webview/src/platform/apiClient.test.ts:119-132`（现有 `showMessage` 契约，勿破坏）。
- 测试素材：`packages/features/src/components/session/session.capabilities.test.ts:1-200`（mock ApiClient 模式）、`packages/features/src/stores/agent.test.ts:153-180`、`broca-web/frontend/src/platform/__tests__/feedback.test.ts`、`broca-vscode/src/webview/src/platform/apiClient.test.ts`、`broca-web/frontend/src/views/__tests__/app.wiring.test.ts`、`broca-vscode/src/webview/src/app.wiring.test.ts`。
- 端口协议：`packages/protocol/src/operations/rest.ts:287-304`（`updateAgentConfig`）、`broca-web/backend/app/api/session.py:479-547`（PUT 实现）；本次不改。

## 总体方案
1. **自动回填**：把 `AgentConfigDialog.loadModels` 改造成与 `CreateSessionDialog` 同构：记录 `requested = provider`，响应回来时若 `form.provider !== requested` 直接丢弃；有且仅有 1 个模型时写回 `form.model = String(only.id)`，否则保持空。`onProviderChange` 继续先清空 `form.model`。这样 Web 与 VS Code 因共用组件自动获得同样行为。
2. **统一成功提示**：在共享 `FeedbackPort` 增加 `success(message)`；Web adapter 用 `toast.success`，VS Code webview adapter 也用 `toast.success`（不再发无人消费的 legacy `showMessage`）。在**唯一**的保存实现 `agentSlice.saveAgentConfig` 的成功分支调用 `ctx.feedback.success('配置已保存')`，失败分支仍 `ctx.feedback.error(...)`。任何端调用共享 store 都自动得到同样反馈，不新增平台分支。
3. **类型完整性**：同步更新两处真实 adapter、三个共享测试桩（`packages/protocol/src/testing/index.ts`、`packages/features/src/stores/testPlatform.ts`、`broca-vscode/src/webview/src/platform/testHost.ts`）以及其它显式构造 `FeedbackPort` 的测试字面量（由 `pnpm typecheck:all` 兜底）。

## 执行计划

### Phase 1: 共享 Agent 配置弹窗与保存路径
**目标**：一次改动让 Web / VS Code 两端的配置弹窗都能单模型自动回填、保存后看到同款成功 toast，且两端仍走同一份保存代码。

**阶段验收标准**（独立可演示，不是任务 AC 的并集）：
- [ ] 打开任一端配置弹窗，切换到一个只配置 1 个模型的 provider，Model 框立刻出现该模型名；切到多模型 provider 时 Model 框为空；切换过程中旧 provider 的慢响应不会改写新列表 —— 验证: 端到端脚本步骤 1 + 步骤 4/5 —— → G1
- [ ] 任一端点保存后页面内出现「配置已保存」成功 toast；让保存失败则只有错误提示、没有成功 toast —— 验证: 端到端脚本步骤 2 + 步骤 4/5 —— → G2
- [ ] 两端弹窗都把 `@save` 交给共享 `shell.saveAgentConfig`，保存请求体与缓存 patch 只有一份实现 —— 验证: 端到端脚本步骤 3 —— → G3

**并行执行图**：
```
Task 1.1 ──┐
            ├─→ Task 1.3 ──→ Task 1.4
Task 1.2 ──┘
```
> 1.1（弹窗回填）与 1.2（feedback.success 端口）互不依赖，可并行；1.3 依赖 1.2 的新端口方法；1.4 是收尾验收。

#### Task 1.1: 弹窗 provider 单模型自动回填（含过期响应保护）
- **目标**：用户在任一端选 provider 后不必再手动点选唯一的模型；快速切换不会串列表。
- **依赖**：无
- **步骤**：
  1. 修改 `AgentConfigDialog.vue` 的 `loadModels(provider)`：`if (!api || !provider) { availableModels.value = []; return }`，请求前保存 `const requested = provider`；`await api.call('getLLMModels', { provider })` 后先判断 `if (form.provider !== requested) return`（对齐 `CreateSessionDialog.vue:124,129`），再赋值 `availableModels.value = Array.isArray(result) ? result : []`。
  2. 若 `availableModels.value.length === 1 && availableModels.value[0]`，设置 `form.model = String(availableModels.value[0].id)`；多于 1 个或 0 个时不清空已由 `onProviderChange` 清空的 `form.model` 之外的值。
  3. `catch` 分支保持 `availableModels.value = []`；不要改 `buildConfigContent` / `submit` 的保存流程，也不要改其它字段。
  4. 在 `session.capabilities.test.ts` 的 mock ApiClient 上让 `getLLMModels` 按 `provider` 返回不同列表，新增三个具名用例（每个用例独立 mount，使用 `vi.waitFor`）：单模型自动回填、多模型保持空、过期响应不覆盖（用可控 Promise + `wrapper.find('[data-testid="config-provider"]')` 触发两次切换，先 resolve 旧 provider 的慢响应）。
- **预期产出**：`AgentConfigDialog.vue` 的回填/守卫逻辑；`session.capabilities.test.ts` 的三个回归用例。
- **验收标准**：
  - [ ] 具名用例「选择只有一个模型的 provider 后自动回填 model」通过，`form.model` 对应的 `[data-testid="config-model"]` 显示唯一模型 id；把回填那行删掉后该用例必须变红（撤销测试） — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/session/session.capabilities.test.ts` — → G1
  - [ ] 具名用例「provider 有多个模型时不清空/不误选 model」通过，保存 emit 的 `config.model` 不选任何旧 provider 的模型 — 验证: 同一命令 — → G1
  - [ ] 具名用例「切换 provider 后过期模型响应被丢弃」通过，慢响应 resolve 后 `config-model` 仍显示新 provider 的模型 — 验证: 同一命令 — → G1

#### Task 1.2: FeedbackPort 增加 success 并两端落地应用内 toast
- **目标**：Web 与 VS Code 的共享保存代码能够发出「成功」反馈，且用户能在页面内看到 toast。
- **依赖**：无
- **步骤**：
  1. `packages/protocol/src/ports/platform.ts` 的 `FeedbackPort` 增加 `success(message: string): void`（放在 `info` 之前）。
  2. `broca-web/frontend/src/platform/feedback.ts`：`success(message) { if (!muted()) toast.success(message) }`（与现有 muted 语义保持一致）。
  3. `broca-vscode/src/webview/src/platform/feedback.ts`：import `toast` from `@broca/ui`，实现 `success: (message) => toast.success(message)`；**保留** info/warn/error/confirm 现有实现，避免破坏 `apiClient.test.ts:119-132` 的 legacy 契约。
  4. 更新共享测试桩：`packages/protocol/src/testing/index.ts:110`、`packages/features/src/stores/testPlatform.ts:82`、`broca-vscode/src/webview/src/platform/testHost.ts:97` 的 feedback 字面量补 `success() {}`；其它显式构造 `FeedbackPort` 的地方由 typecheck 结果决定是否补。
  5. Web `feedback.test.ts` 增加用例「success maps to toast.success」；VS Code 新增 `broca-vscode/src/webview/src/platform/feedback.test.ts`，mock `@broca/ui` 的 `toast`，断言 `createFeedback(fakeMessenger).success('配置已保存')` 调 `toast.success` 且 `messenger.posted` 为空。
- **预期产出**：`FeedbackPort.success` 及两端 adapter、共享测试桩、两条具名反馈测试。
- **验收标准**：
  - [ ] web 用例「success maps to toast.success」通过，且 `toast.success('配置已保存')` 被断言到 — 验证: `pnpm exec vitest run --config vitest.config.ts --project web broca-web/frontend/src/platform/__tests__/feedback.test.ts` — → G2
  - [ ] vscode 用例「success uses in-app toast and does not post legacy showMessage」通过，`messenger.posted` 为空数组 — 验证: `pnpm exec vitest run --config vitest.config.ts --project vscode broca-vscode/src/webview/src/platform/feedback.test.ts` — → G2
  - [ ] 现有 vscode 用例「posts showMessage with the matching level」仍通过（旧反馈行为未被波及） — 验证: `pnpm exec vitest run --config vitest.config.ts --project vscode broca-vscode/src/webview/src/platform/apiClient.test.ts` — → G2

#### Task 1.3: 在共享保存实现里发出成功反馈
- **目标**：任一端保存配置成功后都自动得到同一个 toast，失败时不出现成功提示；保存路径仍只有一条。
- **依赖**：Task 1.2
- **步骤**：
  1. `packages/features/src/stores/agentSlice.ts` 的 `saveAgentConfig`：`await ctx.apiClient.call('updateAgentConfig', ...)` 与缓存 patch 完成后、返回 `true` 之前加 `ctx.feedback.success('配置已保存')`；失败分支保持 `ctx.feedback.error(...)` 不变，不新增平台判断。
  2. `packages/features/src/stores/agent.test.ts` 新增两个具名用例：「saveAgentConfig 成功后给出 success 反馈并更新缓存」（spy `ctx.feedback.success`，断言参数 `'配置已保存'`、返回 `true`、缓存与 `selectedAgentConfig` 已更新）与「saveAgentConfig 失败时只报 error 不报 success」（mock `call` reject，断言 `success` 未被调用、返回 `false`、error 文案不变）。
  3. 不改 `useChatShell.saveAgentConfig`、两端 `Chat.vue`/`App.vue` 的绑定和弹窗关闭行为。
- **预期产出**：共享 store 的成功反馈调用 + 两个回归用例。
- **验收标准**：
  - [ ] 具名用例「saveAgentConfig 成功后给出 success 反馈并更新缓存」通过，成功反馈文本为 `'配置已保存'`，缓存 patch 仍成立 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/stores/agent.test.ts` — → G2, G3
  - [ ] 具名用例「saveAgentConfig 失败时只报 error 不报 success」通过；把 `ctx.feedback.success(...)` 删除后前一个用例必须变红（撤销测试） — 验证: 同一命令 — → G2, G3
  - [ ] `saveAgentConfig` 内部没有 `platform === ...` 或 `vscode`/`web` 分支，两端请求仍为 `updateAgentConfig`（`apiClient.call` 断言） — 验证: 同一命令 + 阅读 `agentSlice.ts:177-200` — → G3

#### Task 1.4: 端到端验收与静态门禁
- **目标**：证明用户最初那句话在两端都成立，而不是只跑绿了几个用例。
- **依赖**：Task 1.1, Task 1.2, Task 1.3
- **步骤**：
  1. 按「端到端验收脚本」步骤 1–5 逐条执行；每条 G 的实际观测结果写进验收记录（命令输出 / 测试名 / 人工操作步骤结果）。
  2. 在 Web 与 VS Code 的 `app.wiring.test.ts` 里各补/确认一条源码契约：两端都渲染 `<AgentConfigDialog ... @save="shell.saveAgentConfig" ...>` 且没有本地 `saveAgentConfig` 实现（可用读取源文件的契约测试，参考已有 `ExtensionOutlet` 位置断言写法）。
  3. 跑 `pnpm typecheck:all` 与 `pnpm lint:all`；任何 `FeedbackPort` 实现漏 `success` 必须补齐后再提交（不降低类型约束）。
  4. 任何 G 不成立 → 回到对应任务修复，不允许把它记成「已知问题」。
- **预期产出**：验收记录（G1/G2/G3 的实际结果）+ 两端 wiring 断言 + 静态门禁通过。
- **验收标准**：
  - [ ] G1：两端人工步骤 ② ③ ④ ⑤ 的观测与脚本预期一致，且 Task 1.1 三个用例全绿 — 验证: 端到端脚本步骤 1、4、5 — → G1
  - [ ] G2：两端人工保存成功后出现「配置已保存」toast，失败时只有错误提示，且 Task 1.2/1.3 用例全绿 — 验证: 端到端脚本步骤 2、4、5 — → G2
  - [ ] G3：两端 wiring 测试通过，共享 `agentSlice.saveAgentConfig` 是唯一保存实现 — 验证: 端到端脚本步骤 3 — → G3
  - [ ] `pnpm typecheck:all` 与 `pnpm lint:all` 通过（gate，非目标证据） — `[enabling]` — → G2, G3

## 风险与应对
| 风险 | 影响 | 应对策略 |
|------|------|----------|
| VS Code webview 的 `UiToastHost` 在某入口（ConfigApp/CrewApp）未挂载 | 反馈调用成功但用户看不到 toast | 已确认 Chat 入口 `App.vue:501` 挂载；G2 的人工步骤只在配置弹窗所在的 Chat 入口验证，不扩大范围 |
| `FeedbackPort` 加必需方法破坏第三方扩展的类型契约 | typecheck 失败 | 全局 grep 8 处引用（2 真实实现 + 3 测试桩 + 2 类型声明 + plugin 导入），由 Task 1.2 与 `pnpm typecheck:all` 兜底；不改成可选方法以免静默失效 |
| 快速切换 provider 时 `form.model` 被旧响应回填 | G1 第三项失败 | 严格照抄 `CreateSessionDialog` 的 `requested` 守卫，并有专门的具名用例 |
| 后端返回成功但前端展示错误 toast（误报） | G2 判定错误 | 成功反馈只放在 `await call` 成功后；失败用例断言 `success` 绝不调用 |
| 两端 wiring 随时间漂移，重新出现平台专属保存 | G3 退化 | 在两端 `app.wiring.test.ts` 加源码契约断言，作为长期守门 |

## 未解决的问题
- 无（VS Code toast 形式已由用户确认：两端同款应用内 toast）。
