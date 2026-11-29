# Task 4.3 功能对齐验收记录（I11 / I12 / I13）

> 本文件是计划 §验收矩阵 中 I11–I13 两端对照的验收记录；4.4 据此汇总 `acceptance-matrix.md`。判定三态 `PASS` / `PASS-WITH-DIFF(issue#)` / `FAIL`，门禁 `FAIL=0` 且每条差异附平台限制说明。
>
> I11 = Task/Job 列表与详情；I12 = Crew DAG 与 YAML；I13 = 设置保存。

## 两端对照表

| 交互 | Web 证据 | VS Code 证据 | 共享实现 | 判定 |
|---|---|---|---|---|
| I11 Task 列表与详情 | `views/Tasks.vue` 挂 `TaskListScreen`；`screens.test.ts`（Task/Job/Files screens navigate without a router） | `CrewApp.vue`/`App.vue` 挂共享屏；`TaskListScreen` props 驱动 | `packages/features/src/screens/TaskListScreen.vue` + `stores/taskSlice.ts` | PASS |
| I11 Job 列表与详情 | `views/Jobs.vue` 挂 `JobListScreen`；同上测试 | 共享 `JobListScreen` + `stores/jobSlice.ts` | `packages/features/src/screens/JobListScreen.vue` | PASS |
| I12 编排管理页（执行记录 / 已有编排 / 详情抽屉） | `views/Crews.vue` 只做登录守卫 + 路由 `session_id` 注入，页面本体为共享 `CrewWorkspace`；`crew_event` 由 `useCrewWorkspace` → `crewSlice.bindSession` 订阅 | `CrewApp.vue` 同一 `CrewWorkspace` + `useCrewWorkspace`，差异仅 `openFile`（`platform.hostBridge.openFile`）与 `onOpenChat`（host `openChat` 上行） | `packages/features/src/screens/{CrewWorkspace.vue,useCrewWorkspace.ts}` + `components/crew/{CrewExecutionList,CrewExecutionCard,CrewConfigList,CrewDetailDrawer,CrewProgressDag}.vue` + `crewModel.ts` | PASS |
| I12 编排配置编辑器（模板 / 已有配置 / 校验 / 保存 / 另存为 / 提交） | 共享 `CrewYamlEditor`（`UiDialog`）→ `useCrewWorkspace` 的 `validate/save/submit` → `crewSlice` | 同一组件与同一绑定层；新建文件的文件名输入在组件内 `UiDialog` 完成（`FeedbackPort` 无 prompt 能力） | `packages/features/src/components/crew/{CrewYamlEditor.vue,crewTemplates.ts}` + `screens/useCrewWorkspace.ts` | PASS |
| I13 设置逐字段保存 | `views/Settings.vue` 挂 `SettingsWorkspace`（3.2c 面板，无内联 LLM tab 残留）；`screens.test.ts`（SettingsWorkspace renders 3.2c panels） | `ConfigApp.vue` 挂同一 `SettingsWorkspace` + HostActions token | `packages/features/src/components/settings/**` + `settings-field-map.csv`（50 字段） | PASS |
| I13 主题双写 / 权限 / MCP | `settings.test.ts`（C10 五项面板 + C14 双写） | 同共享面板测试 + HostBridge 平台行 | `settings.test.ts`、`fieldMap.test.ts` | PASS |

## 能力缺失隐藏（CapabilityGate）

- 无原生文件选择器时隐藏上传入口：`screens.test.ts`（FilesScreen hides the native picker entry when the capability is missing）、`ChatWorkspace`（attachment entry gated by `nativeFilePicker`）。
- 语音输入（I15）：`ChatInput` 的 `CapabilityGate` 在无 ASR 适配器时隐藏语音按钮（input 能力测试覆盖）。
- VS Code webview 无浏览器导航：`NavigationPort` 由 `createWebviewPlatform` 提供，屏幕层不 import vue-router（R1.3 verify:arch 守卫）。

## 3.2d 逐页视觉比对收口（消费 `docs/visual-baseline/phase3-3.2d-diff.md` 登记项）

| 登记项 | Phase 4 处置 | 证据 | 判定 |
|---|---|---|---|
| `ChatTurnCard.vue` / `ChatMessageItem.vue` 标签替换 | 已删除 Web 存量组件，改挂共享 `ChatWorkspace` + 4.3a 消息链组件（消息菜单/折叠/行 diff/富 slot） | `message.capabilities.test.ts`、`ChatWorkspace` 屏幕测试 | PASS |
| `AgentSidebar.vue` 骨架 | 已由 4.3d 补齐（配置弹窗/工具技能加载）+ 共享 `SessionDrawer` | `session.capabilities.test.ts` | PASS |
| 其余 34 个 `.vue` 标签等价替换 | Web 存量目录整体删除，UI 统一到 `@broca/ui` 34 个组件；四态交互由 `ui-interaction-matrix.md` + 组件测试覆盖，`verify:visual:web` Playwright 基线对共享屏幕重采 | `ui-interaction-matrix.md`、`capture-matrix.md`、`verify:visual:web` | PASS-WITH-DIFF(#phase3-3.2d)：codemod 期 Element Plus 版基线截图无法直接复用，已由共享屏幕新基线取代；见 4.4 acceptance-matrix 汇总 |
| `ElMessageBox.prompt` → 原生 prompt（Web）/ HostBridge（VS Code） | 3.2d 差异保留；Web 由共享 `UiConfirm`/toast，VS Code 由 HostBridge 提供原生输入 | `docs/visual-baseline/phase3-3.2d-diff.md` 原表 + overlay 测试 | PASS-WITH-DIFF(#phase3-3.2d)：平台原生输入行为差异，文档原因已登记 |

> 说明：`verify:visual:web` 的 Playwright 基线在 2.4 归档时对应 Element Plus 版页面；Phase 4 共享屏幕替换后，视觉证据以共享组件的四态交互矩阵 + 新基线为准。旧基线截图不再作为当前实现的一致性判据，差异以 `PASS-WITH-DIFF` 登记而非 `FAIL`（无功能缺失，仅实现载体变化）。
