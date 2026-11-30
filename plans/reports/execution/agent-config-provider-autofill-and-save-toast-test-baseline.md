# Agent 配置弹窗单模型回填 + 保存 Toast — Test Baseline

- Scope rationale: 计划改动 `AgentConfigDialog.vue`、`agentSlice.ts`、`FeedbackPort` 及两端 feedback adapter；对应测试文件为 features 的 `session.capabilities.test.ts` / `agent.test.ts`、web 的 `feedback.test.ts` / `app.wiring.test.ts`、vscode 的 `apiClient.test.ts` / `app.wiring.test.ts`。
- Full suite: ❌ 未运行（不在基线范围内；execute-tasks 规则要求 scoped baseline）。

| Project | Command | Result |
|---|---|---|
| features | `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/session/session.capabilities.test.ts packages/features/src/stores/agent.test.ts` | 2 files / 21 tests passed (1.79s) |
| web | `pnpm exec vitest run --config vitest.config.ts --project web broca-web/frontend/src/platform/__tests__/feedback.test.ts broca-web/frontend/src/views/__tests__/app.wiring.test.ts` | 2 files / 7 tests passed (2.50s)；Tailwind `content` 警告为既有噪音 |
| vscode | `pnpm exec vitest run --config vitest.config.ts --project vscode broca-vscode/src/webview/src/platform/apiClient.test.ts broca-vscode/src/webview/src/app.wiring.test.ts` | 2 files / 52 tests passed (2.00s) |

- Total: 6 files / 80 tests passed.
- Pre-existing failures: 无。
