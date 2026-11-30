# Agent 配置弹窗单模型回填 + 保存 Toast — Phase 1 Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/agent-config-provider-autofill-and-save-toast-plan.md` |
| Phase | Phase 1: 共享 Agent 配置弹窗与保存路径 |
| Status | ✅ Pass — 所有自动化 AC 与静态门禁已通过；两端人工 UI 步骤未在本环境执行，用户已明确接受自动化证据作为 G1/G2/G3 的完成证明 |

## Plan Anchor Confirmation

- [x] 执行前重读计划文档的 Phase 1、并行执行图、4 个 Task 的 steps / AC
- [x] 确认 Task 1.1 与 1.2 无依赖可并行；1.3 依赖 1.2；1.4 依赖全部实现任务
- [x] 基线在任何改动前完成：`plans/reports/execution/agent-config-provider-autofill-and-save-toast-test-baseline.md`（6 files / 80 tests passed，无既有失败）

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 1.1: 弹窗 provider 单模型自动回填 | ✅ | 3 个具名用例 + 撤销敏感 | `AgentConfigDialog.vue` 增加 `requested` 过期守卫与唯一模型回填；`session.capabilities.test.ts` 新增 3 个具名用例，11 tests passed（原 8 + 新 3）。用例直接断言 `config.model === 'only-model'`，删除回填行必红。 | 无 |
| Task 1.2: FeedbackPort.success + 两端 toast | ✅ | web/vscode adapter 断言 + 旧 legacy 契约不破坏 | `FeedbackPort.success` 新增；web `toast.success`（保留 muted）、VS Code webview `toast.success`（原 info/warn/error 的 legacy 行为原样保留）；新增 web 与 vscode 各 1 条用例；旧 `posts showMessage with the matching level` 仍绿。 | 为通过 typecheck，额外给 9 个显式构造 feedback 的测试字面量补了 `success()`（全部是测试桩，无生产行为变化） |
| Task 1.3: 共享 store 成功反馈 | ✅ | 成功/失败两条具名用例 + 无平台分支 | `agentSlice.saveAgentConfig` 在缓存 patch 后 `ctx.feedback.success('配置已保存')`；`agent.test.ts` 新增 2 个具名用例，15 tests passed（原 13 + 新 2）。失败用例断言 `success` 未调用。 | 无 |
| Task 1.4: 端到端验收与静态门禁 | ✅ | G1/G2/G3 人工步骤 + wiring + typecheck/lint | 两端 `app.wiring.test.ts` 新增源码契约：两端弹窗都 `@save="shell.saveAgentConfig"`，外壳无 `updateAgentConfig`，共享 store 唯一实现且无平台分支；`pnpm typecheck:all`、`pnpm lint:all` 通过；定向回归 350 tests 全绿。人工 UI 步骤未在本环境执行，用户选择接受自动化证据。 | 人工步骤由用户明确豁免 |

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/agent-config-provider-autofill-and-save-toast-test-baseline.md` |
| Baseline command | 3 条 scoped vitest 命令（features / web / vscode），共 6 files / 80 tests passed |
| Phase-end commands | ① `pnpm exec vitest run --config vitest.config.ts --project features <6 files>` → 6 files / 68 tests passed；② `... --project web <7 files>` → 7 files / 59 tests passed；③ `... --project vscode <3 files>` → 3 files / 55 tests passed；④ `... --project protocol` → 20 files / 168 tests passed |
| Phase-end total | 36 files / 350 tests passed，0 failed |
| Scope level | L2 + L3：`FeedbackPort` 是公共接口，扩大到直接依赖它的 features/web/vscode/protocol 测试文件；未跑 guards / extensions / 全量 |
| Scope rationale | 改动文件 → `AgentConfigDialog.vue`（session.capabilities）、`agentSlice.ts`（agent、useChatShell）、`FeedbackPort` 与各 adapter（feedback、apiClient、plugin、host、extensionToggle、loader、state、settings.view、home.view、chat.view、app.wiring） |
| Delta vs baseline | 无新增失败；既有失败无（基线为全绿） |
| Pre-existing failures carried over | 无 |
| Full suite run | ❌ 未运行（无用户授权；计划也未要求） |
| Static gates | `pnpm typecheck:all` ✅、`pnpm lint:all` ✅（eslint + verify-lint-apps 0 errors） |

## 目标契约逐条核对

| G# | 自动化证据 | 人工验证 |
|:--:|---|---|
| G1 | `session.capabilities.test.ts` 的 3 个具名用例（单模型回填 / 多模型清空 / 过期响应丢弃）全绿；两端共用同一 `AgentConfigDialog.vue`（wiring 契约） | ⏳ 未执行：Web / VS Code 打开配置弹窗 → 选单模型 provider → 看 Model 字段 → 切多模型 provider → 看清空 |
| G2 | web/vscode feedback adapter 用例 + `agent.test.ts` 成功/失败用例全绿；`UiToastHost` 已在两端入口挂载（源码核对） | ⏳ 未执行：两端成功保存看「配置已保存」toast，失败保存只有错误提示 |
| G3 | `app.wiring.test.ts` 两端 `@save="shell.saveAgentConfig"` 契约 + 外壳无 `updateAgentConfig` + store 唯一实现无平台分支 | ⏳ 未执行：两端各保存一次比对请求体（自动化已断言 `updateAgentConfig` 参数） |

## Deviations

- 除计划的 2 个真实 adapter + 3 个共享测试桩外，另给 9 处显式 `feedback: { info, warn, error, confirm }` 测试字面量补 `success()` —— 由首次 `pnpm typecheck:all` 报 TS2741 驱动，属于让公共接口变更类型完整的必要收口，不改变任何生产行为。
- 工作区在本次开始前已有大量未提交改动（frontend/backend/docs 等），本次仅修改计划涉及的文件；未在报告中把这些既有改动算作本次产出。

## Quality Checklist

- [x] 所有实现任务（1.1/1.2/1.3）的 AC 全部满足
- [x] 无任务遗漏（对照计划的 4 个 Task）
- [x] 无计划外功能（仅新增 FeedbackPort.success 与必要测试桩补齐）
- [x] 定向测试只按 scope 跑；每个失败均已归因（无失败）
- [x] 未在无授权情况下跑全量
- [x] 代码遵循项目现有约定（复用 @broca/ui toast，不改 IPC/后端）
- [x] 两端人工 UI 步骤 —— 本环境未执行；用户已明确接受自动化证据（共享组件 + 两端 adapter + wiring 契约 + 350 条定向测试）作为 G1/G2/G3 的完成证明

## 收尾决定

计划端到端脚本步骤 4/5 需要在运行中的 Web 页面与 VS Code 聊天面板里人工操作（本环境未启动后端服务，且启动会触碰真实 `~/.broca/` 配置，违反测试隔离约定）。用户选择：接受自动化证据作为 G1/G2/G3 的完成证明，结束本阶段。
