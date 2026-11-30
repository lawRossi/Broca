# VS Code Agent 配置保存「点保存即关闭但不保存/无 toast」修复报告

## 现象
- Web 端验收通过；VS Code 端点「保存」后弹窗关闭，配置未保存，也没有任何 toast；Developer Tools Console 无输出。
- 隔离验证：`store → webview ApiClient → feedback.success` 这条链在单测里能正确发出 `updateAgentConfig` 并生成 success toast；编译产物也包含此前改动。因此问题定位在 UI 时序与错误可见性，而非 store 逻辑本身。

## 变更
1. **保存改为可 await 的共享入口**（`AgentConfigDialog.vue` + `useChatShell.ts` + 两端外壳）
   - 弹窗新增 `saveHandler` prop；`submit()` 改为 `async`，`await saveHandler(payload)` 后才关闭。返回 `false` 或抛错时弹窗保持打开并显示错误。
   - Web `Chat.vue` 与 VS Code `App.vue` 都从 `@save` 改为 `:save-handler="shell.saveAgentConfig"`，仍只有这一份保存实现（store → `updateAgentConfig`）。
   - `shell.saveAgentConfig` 返回 `Promise<boolean>`（透传 store 结果）。
   - 未传 `saveHandler` 时仍保留 `emit('save')`，兼容独立使用与现有组件测试。
2. **VS Code feedback 彻底去掉 legacy**
   - `createFeedback()` 不再接收 messenger、不再 `postLegacy('showMessage')`；success/info/warn/error 全部直接调用 `@broca/ui` 的 `toast.*`。
   - `platform/index.ts` 相应改为 `createFeedback()`；`confirm` 逻辑不变（webview 内用内置对话框）。
   - 其它 legacy 上行（ASR、uploadFile、openFile、ready 等）是独立功能，未在本次范围内。

## 回归测试
- `session.capabilities.test.ts`：新增「saveHandler 成功时等请求落定再关闭弹窗」「saveHandler 失败时保持弹窗打开并显示错误（VS Code 点保存无反应回归）」。
- `feedback.test.ts`：success/info/warn/error 都落到 toast，且不再发 legacy `showMessage`。
- `apiClient.test.ts`：原「posts showMessage with the matching level」改为断言应用内 toast；confirm 用例适配无参 `createFeedback()`。
- `app.wiring.test.ts`：两端 wiring 契约从 `@save` 改为 `:save-handler`，并断言不再使用 `@save`。

## 验证证据
| 项目 | 命令 | 结果 |
|---|---|---|
| features | `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/session/session.capabilities.test.ts packages/features/src/stores/agent.test.ts packages/features/src/screens/useChatShell.test.ts` | 3 files / 42 tests passed |
| vscode | `pnpm exec vitest run --config vitest.config.ts --project vscode broca-vscode/src/webview/src/platform/feedback.test.ts broca-vscode/src/webview/src/platform/apiClient.test.ts broca-vscode/src/webview/src/app.wiring.test.ts` | 3 files / 56 tests passed |
| web | `pnpm exec vitest run --config vitest.config.ts --project web broca-web/frontend/src/views/__tests__/chat.view.test.ts broca-web/frontend/src/views/__tests__/app.wiring.test.ts` | 2 files / 30 tests passed |
| typecheck | `pnpm typecheck:all` | 8 projects passed |
| lint | `pnpm lint:all` | 0 errors |
| 产物 | `pnpm --filter broca-chat build:webview` | built in 1.88s；`grep -rl showMessage dist/webview/assets` 为空；包含 `save-handler` 与「保存配置失败，请重试」 |

## 待用户操作
VS Code 需要重新加载窗口（开发者命令 `Developer: Reload Window`）让扩展读取新构建的 `dist/webview/assets`，然后复测：保存成功应看到「配置已保存」toast；若仍失败，弹窗保持打开并显示错误 toast/内联错误，不再静默关闭。

## 复测追加修复：`DataCloneError: ... [object Object] could not be cloned`

### 现象
Reload 后点保存，弹窗内报错「保存配置失败: DataCloneError: Failed to execute 'postMessage' on 'MessagePort': [object Object] could not be cloned.」

### 根因
弹窗 `buildConfigContent()` 用 `{ ...rawConfig.value }` 展开配置；`rawConfig` 是 Vue `ref`，读取 `.value` 得到 reactive Proxy，浅拷贝只会把**嵌套对象**（如 `communication_policy` / `session_memory_config`）作为 Proxy 带出来。Web 走 HTTP JSON 序列化无感，VS Code webview 走 `postMessage` 的结构化克隆，Proxy 不可克隆 → 抛错。隔离验证：`structuredClone({ ...ref({ nested: {} }).value })` 稳定复现同一错误。

### 变更
- `agentSlice.saveAgentConfig`：发送前把 `configContent` 做一次 JSON 拍平（`JSON.parse(JSON.stringify(...))`），`updateAgentConfig` 的 `config_content` 与本地缓存都只存纯对象。仍是两端唯一保存实现，不改弹窗/wiring。

### 回归测试
- `agent.test.ts` 新增「saveAgentConfig 发送可结构化克隆的配置（VS Code postMessage DataCloneError 回归）」：构造带 reactive 嵌套对象的配置，mock apiClient 里执行 `structuredClone(payload)` 模拟 webview 边界。
- 先验证红灯（`expected false to be true`，即保存因 clone 异常返回 false），修复后 16/16 通过。

### 验证证据
| 项目 | 命令 | 结果 |
|---|---|---|
| 定向 | `pnpm exec vitest run --config vitest.config.ts --project features src/stores/agent.test.ts -t DataCloneError` | 修复前 1 failed；修复后通过 |
| 相关 | features + vscode + web + protocol 四项目全量 | 142 files / 2252 tests passed |
| typecheck / lint | `pnpm --filter @broca/features typecheck`、eslint 两文件 | 通过，0 errors |
| 产物 | `pnpm --filter broca-chat build:webview` | built in 4.17s；`theme.js` 中可见 `saveAgentConfig` 的 `JSON.parse(JSON.stringify(r))`；`grep -rl showMessage` 仍为空 |

仍需 `Developer: Reload Window` 读取新产物后复测。
