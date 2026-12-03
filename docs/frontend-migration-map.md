# 前端迁移对照表（Task 5.3）

> **Phase 3 之后的归属变化**：截图 / 消息搜索 / 文件预览页三项功能已从 `@broca/features`
> 进一步迁入 `extensions/{screenshot,message-search,file-preview}/`（内置扩展、默认启用逻辑 = 设置页
> 「扩展」开关）。本表是迁移当时的 D 记录，凡涉及这三个功能的行，**最终归属以
> [§1.0 扩展归属](#10-三项功能的最终归属phase-3-之后)为准**。
>
> 事实源：计划 §文件所有权矩阵 / §现有 API 模块处置表 / §契约清单；`docs/inventory/protocol-ops.csv`、
> `settings-field-map.csv`（`el-to-ui-map.csv` 已随 Element Plus 移除退役）；以及工作树 `git status --short` 的 D 记录
> （Web 67 + VS Code 41，含 3 个旧 lockfile/workspace 文件）。本表只做索引，不改任何源码。

## 1. 全量删除文件 → 新归属（108/108）

所有 D 条目逐条映射；`平台` 指对应 app 的 `platform/**` 适配层，`共享` 指三层包中的唯一实现。

| # | 旧路径（已删除） | 新归属 | 说明 |
|---:|---|---|---|
| 1 | `broca-vscode/package-lock.json` | 根 `pnpm-lock.yaml` | 单一 lockfile |
| 2 | `broca-vscode/src/webview/src/api/vscode.ts` | `broca-vscode/src/webview/src/platform/apiClient.ts` + `messenger.ts` | 15 个旧调用点改为平台上下文 |
| 3 | `broca-vscode/src/webview/src/components/AgentQueryDialog.vue` | `@broca/features` AgentQueryDialog | 4.2 删除 webview 组件副本 |
| 4 | `broca-vscode/src/webview/src/components/AgentSidebar.vue` | `@broca/features` AgentSidebar | 4.2 删除 webview 组件副本 |
| 5 | `broca-vscode/src/webview/src/components/ChatInfoSidebar.vue` | `@broca/features` ChatInfoSidebar | 4.2 删除 webview 组件副本 |
| 6 | `broca-vscode/src/webview/src/components/ChatInput.vue` | `@broca/features` ChatInput | 4.2 删除 webview 组件副本 |
| 7 | `broca-vscode/src/webview/src/components/ChatMessageItem.vue` | `@broca/features` MessageItem | 4.2 删除 webview 组件副本 |
| 8 | `broca-vscode/src/webview/src/components/ChatMessageList.vue` | `@broca/features` MessageList | 4.2 删除 webview 组件副本 |
| 9 | `broca-vscode/src/webview/src/components/ChatSearchDialog.vue` | `extensions/message-search`（经 `@broca/features` 插槽渲染） | 4.2 删除 webview 组件副本；Phase 3 起本体在扩展内（见 §1.0） |
| 10 | `broca-vscode/src/webview/src/components/ChatTurnCard.vue` | `@broca/features` TurnCard | 4.2 删除 webview 组件副本 |
| 11 | `broca-vscode/src/webview/src/components/ErrorToast.vue` | `@broca/ui` UiToastHost + `platform/feedback.ts` | 4.2 删除 webview 组件副本 |
| 12 | `broca-vscode/src/webview/src/components/FilePreview.vue` | `extensions/file-preview`（`screen('files')`）+ `platform/hostBridge.ts` | 4.2 删除 webview 组件副本；Phase 3 起本体在扩展内（见 §1.0） |
| 13 | `broca-vscode/src/webview/src/components/JobPage.vue` | `@broca/features` JobListScreen | 4.2 删除 webview 组件副本 |
| 14 | `broca-vscode/src/webview/src/components/LoadingOverlay.vue` | `@broca/ui` UiProgress / 共享屏幕 loading 态 | 4.2 删除 webview 组件副本 |
| 15 | `broca-vscode/src/webview/src/components/MultiSelect.vue` | `UiSelect` + `@broca/protocol` `multiSelect` 逻辑（C11） | 4.2 删除 webview 组件副本；共享 `MultiSelect.vue` 于收尾清理中一并退役（无产品调用点） |
| 16 | `broca-vscode/src/webview/src/components/PermissionDialog.vue` | `@broca/features` PermissionDialog | 4.2 删除 webview 组件副本 |
| 17 | `broca-vscode/src/webview/src/components/RunnerStatusBar.vue` | `@broca/features` ChatWorkspace + `platform/realtime.ts` | 4.2 删除 webview 组件副本 |
| 18 | `broca-vscode/src/webview/src/components/TaskPage.vue` | `@broca/features` TaskListScreen | 4.2 删除 webview 组件副本 |
| 19 | `broca-vscode/src/webview/src/components/settings/ClientConfigPanel.vue` | `@broca/features/src/components/settings/ClientConfigPanel.vue` | 3.2c 共享面板替代 |
| 20 | `broca-vscode/src/webview/src/components/settings/GeneralConfigPanel.vue` | `@broca/features/src/components/settings/GeneralConfigPanel.vue` | 3.2c 共享面板替代 |
| 21 | `broca-vscode/src/webview/src/components/settings/LLMConfigPanel.vue` | `@broca/features/src/components/settings/LLMConfigPanel.vue` | 3.2c 共享面板替代 |
| 22 | `broca-vscode/src/webview/src/components/settings/McpConfigPanel.vue` | `@broca/features/src/components/settings/McpConfigPanel.vue` | 3.2c 共享面板替代 |
| 23 | `broca-vscode/src/webview/src/components/settings/ToolPermissionPanel.vue` | `@broca/features/src/components/settings/ToolPermissionPanel.vue` | 3.2c 共享面板替代 |
| 24 | `broca-vscode/src/webview/src/components/settings/settings.css` | `tokens.css` + 组件内自带的 reset（Web 端的 `web-base.css` 是 Web-only，不进 webview） | 共享 token 单一来源，样式层按端维护 |
| 25 | `broca-vscode/src/webview/src/stores/chat.ts` | `@broca/features/src/stores/` 领域切片 | 1657 行 god store 删除 |
| 26 | `broca-vscode/src/webview/src/types.ts` | `@broca/protocol` types | 类型单一事实源 |
| 27 | `broca-vscode/src/webview/src/utils/agentStatus.test.ts` | `packages/protocol/src/logic/agentStatus.test.ts` | 断言描述保留 |
| 28 | `broca-vscode/src/webview/src/utils/agentStatus.ts` | `packages/protocol/src/logic/agentStatus.ts` | C03/C09–C13 |
| 29 | `broca-vscode/src/webview/src/utils/api.ts` | `broca-vscode/src/webview/src/platform/apiClient.ts` | request-id pendingMap 迁入平台 |
| 30 | `broca-vscode/src/webview/src/utils/historyMerge.test.ts` | `packages/protocol/src/logic/historyMerge.test.ts` | 断言描述保留 |
| 31 | `broca-vscode/src/webview/src/utils/historyMerge.ts` | `packages/protocol/src/logic/historyMerge.ts` | C03/C09–C13 |
| 32 | `broca-vscode/src/webview/src/utils/llmWireConfig.test.ts` | `packages/protocol/src/logic/llmWireConfig.test.ts` | 断言描述保留 |
| 33 | `broca-vscode/src/webview/src/utils/llmWireConfig.ts` | `packages/protocol/src/logic/llmWireConfig.ts` | C03/C09–C13 |
| 34 | `broca-vscode/src/webview/src/utils/multiSelect.test.ts` | `packages/protocol/src/logic/multiSelect.test.ts` | 断言描述保留 |
| 35 | `broca-vscode/src/webview/src/utils/multiSelect.ts` | `packages/protocol/src/logic/multiSelect.ts` | C03/C09–C13 |
| 36 | `broca-vscode/src/webview/src/utils/theme.ts` | `broca-vscode/src/webview/src/platform/theme.ts` | vscode-follow 注册/IDE 主题监听 |
| 37 | `broca-vscode/src/webview/src/utils/turnStatus.test.ts` | `packages/protocol/src/logic/turnStatus.test.ts` | 断言描述保留 |
| 38 | `broca-vscode/src/webview/src/utils/turnStatus.ts` | `packages/protocol/src/logic/turnStatus.ts` | C03/C09–C13 |
| 39 | `broca-vscode/src/webview/src/utils/turnUserMessages.test.ts` | `packages/protocol/src/logic/turnUserMessages.test.ts` | 断言描述保留 |
| 40 | `broca-vscode/src/webview/src/utils/turnUserMessages.ts` | `packages/protocol/src/logic/turnUserMessages.ts` | C03/C09–C13 |
| 41 | `broca-vscode/src/webview/src/utils/upload.ts` | `broca-vscode/src/webview/src/platform/hostBridge.ts` | uploadFile op |
| 42 | `broca-web/frontend/pnpm-lock.yaml` | 根 `pnpm-lock.yaml` | 单一 lockfile |
| 43 | `broca-web/frontend/pnpm-workspace.yaml` | 根 `pnpm-workspace.yaml` | 单一 workspace |
| 44 | `broca-web/frontend/src/api/agent.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 45 | `broca-web/frontend/src/api/brocaSocket.ts` | `broca-web/frontend/src/platform/realtime.ts` / `realtimeAdapter.ts` | socket 事件订阅/引用计数/重连迁入平台层 |
| 46 | `broca-web/frontend/src/api/commands.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 47 | `broca-web/frontend/src/api/config.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 48 | `broca-web/frontend/src/api/crew.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 49 | `broca-web/frontend/src/api/files.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 50 | `broca-web/frontend/src/api/index.ts` | `broca-web/frontend/src/platform/index.ts` | 统一 PlatformContext 出口 |
| 51 | `broca-web/frontend/src/api/job.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 52 | `broca-web/frontend/src/api/session.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 53 | `broca-web/frontend/src/api/task.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 54 | `broca-web/frontend/src/api/types.ts` | `@broca/protocol` types | 类型单一事实源 |
| 55 | `broca-web/frontend/src/api/user.ts` | `@broca/protocol` 操作表 + `broca-web/frontend/src/platform/apiClient.ts` | 旧 12 个 api 模块统一替换为 `apiClient.call(op, params)`；op 见 protocol-ops.csv |
| 56 | `broca-web/frontend/src/components/AgentQueryDialog.vue` | `@broca/features` AgentQueryDialog | 旧 view/component 删除，改挂共享实现 |
| 57 | `broca-web/frontend/src/components/AgentSidebar.vue` | `@broca/features` AgentSidebar | 旧 view/component 删除，改挂共享实现 |
| 58 | `broca-web/frontend/src/components/ChatHeader.vue` | `@broca/features` ChatWorkspace 内建 header | 旧 view/component 删除，改挂共享实现 |
| 59 | `broca-web/frontend/src/components/ChatInfoSidebar.vue` | `@broca/features` ChatInfoSidebar | 旧 view/component 删除，改挂共享实现 |
| 60 | `broca-web/frontend/src/components/ChatInput.vue` | `@broca/features` ChatInput（C01） | 旧 view/component 删除，改挂共享实现 |
| 61 | `broca-web/frontend/src/components/ChatMessageItem.vue` | `@broca/features` MessageItem | 旧 view/component 删除，改挂共享实现 |
| 62 | `broca-web/frontend/src/components/ChatMessageList.vue` | `@broca/features` MessageList | 旧 view/component 删除，改挂共享实现 |
| 63 | `broca-web/frontend/src/components/ChatSearchDialog.vue` | `extensions/message-search`（I09，`dialogs` 槽） | 旧 view/component 删除；Phase 3 起本体在扩展内（见 §1.0） |
| 64 | `broca-web/frontend/src/components/ChatTurnCard.vue` | `@broca/features` TurnCard（C02） | 旧 view/component 删除，改挂共享实现 |
| 65 | `broca-web/frontend/src/components/CreateSessionDialog.vue` | `@broca/features` SessionDrawer / ChatWorkspace 创建会话分支 | 旧 view/component 删除，改挂共享实现 |
| 66 | `broca-web/frontend/src/components/CrewProgressDag.vue` | `@broca/features` CrewDagCanvas | 旧 view/component 删除，改挂共享实现 |
| 67 | `broca-web/frontend/src/components/CrewYamlEditor.vue` | `@broca/features` CrewYamlEditor | 旧 view/component 删除，改挂共享实现 |
| 68 | `broca-web/frontend/src/components/FileBrowser.vue` | `extensions/file-preview`（`screen('files')`） | 旧 view/component 删除；Phase 3 起本体在扩展内（见 §1.0） |
| 69 | `broca-web/frontend/src/components/FilePreview.vue` | `extensions/file-preview` + `platform/hostBridge`（无独立同组件） | 旧 view/component 删除；Phase 3 起本体在扩展内（见 §1.0） |
| 70 | `broca-web/frontend/src/components/JobDetail.vue` | `@broca/features` JobListScreen（详情内联） | 旧 view/component 删除，改挂共享实现 |
| 71 | `broca-web/frontend/src/components/JobList.vue` | `@broca/features` JobListScreen | 旧 view/component 删除，改挂共享实现 |
| 72 | `broca-web/frontend/src/components/LoadingOverlay.vue` | `@broca/ui` UiProgress / UiDialog loading 态（无独立同组件） | 旧 view/component 删除，改挂共享实现 |
| 73 | `broca-web/frontend/src/components/PermissionDialog.vue` | `@broca/features` PermissionDialog（C04） | 旧 view/component 删除，改挂共享实现 |
| 74 | `broca-web/frontend/src/components/SessionActions.vue` | `@broca/features` SessionCard / SessionDrawer | 旧 view/component 删除，改挂共享实现 |
| 75 | `broca-web/frontend/src/components/SessionCard.vue` | `@broca/features` SessionCard | 旧 view/component 删除，改挂共享实现 |
| 76 | `broca-web/frontend/src/components/SessionList.vue` | `@broca/features` SessionList | 旧 view/component 删除，改挂共享实现 |
| 77 | `broca-web/frontend/src/components/SessionSearchFilter.vue` | `@broca/features` SessionSearchFilter | 旧 view/component 删除，改挂共享实现 |
| 78 | `broca-web/frontend/src/components/TaskDetail.vue` | `@broca/features` TaskListScreen（详情内联） | 旧 view/component 删除，改挂共享实现 |
| 79 | `broca-web/frontend/src/components/TaskList.vue` | `@broca/features` TaskListScreen | 旧 view/component 删除，改挂共享实现 |
| 80 | `broca-web/frontend/src/components/WorkspacePicker.vue` | `hostBridge.browseWorkspace` + `@broca/features` SettingsPanels | 旧 view/component 删除，改挂共享实现 |
| 81 | `broca-web/frontend/src/components/__tests__/AgentSidebar.iosFont.test.ts` | `packages/features/src/components/input/chatInput.test.ts` | 断言描述保留，见 5.1 C-ID 索引 |
| 82 | `broca-web/frontend/src/components/__tests__/ChatTurnCard.nonBlocking.test.ts` | `packages/protocol/src/logic/c02-turn-interaction.test.ts` | 断言描述保留，见 5.1 C-ID 索引 |
| 83 | `broca-web/frontend/src/services/asrClient.ts` | `extensions/voice-input/src/frontend/asrClient.ts`（Phase 3 二次迁移：原落点 `platform/asrClient.ts` 已删） | I15 |
| 84 | `broca-web/frontend/src/services/audioRecorder.ts` | `extensions/voice-input/src/frontend/audioRecorder.ts`（同上；worklet 源码内联为 Blob URL） | I15 |
| 85 | `broca-web/frontend/src/services/audioWorkletProcessor.js` | 已内联进 `extensions/voice-input/src/frontend/audioRecorder.ts` 的 `WORKLET_SOURCE`（无独立文件） | 语音输入改由扩展拥有 |
| 86 | `broca-web/frontend/src/stores/__tests__/agent.statusMerge.test.ts` | `packages/protocol/src/logic/agentStatus.test.ts` | C03 |
| 87 | `broca-web/frontend/src/stores/__tests__/chat.requestResolved.test.ts` | `packages/features/src/stores/c04-request-resolved.test.ts` | C04 |
| 88 | `broca-web/frontend/src/stores/agent.ts` | `@broca/features/src/stores/agent.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 89 | `broca-web/frontend/src/stores/chat.ts` | `@broca/features/src/stores/chat.ts` / `chatSlice.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 90 | `broca-web/frontend/src/stores/crew.ts` | `@broca/features/src/stores/crew.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 91 | `broca-web/frontend/src/stores/index.ts` | `packages/features/src/index.ts` barrel | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 92 | `broca-web/frontend/src/stores/job.ts` | `@broca/features/src/stores/job.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 93 | `broca-web/frontend/src/stores/session.ts` | `@broca/features/src/stores/session.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 94 | `broca-web/frontend/src/stores/socket.ts` | `@broca/features/src/stores/realtime.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 95 | `broca-web/frontend/src/stores/task.ts` | `@broca/features/src/stores/task.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 96 | `broca-web/frontend/src/stores/user.ts` | `@broca/features/src/stores/user.ts` | 9 文件旧 store 删除，共享领域切片唯一实现 |
| 97 | `broca-web/frontend/src/utils/__tests__/media.test.ts` | `broca-web/frontend/src/platform/__tests__/media.test.ts` | C05 测试随平台层保留 |
| 98 | `broca-web/frontend/src/utils/__tests__/upload.test.ts` | `broca-web/frontend/src/platform/__tests__/upload.test.ts` | C07 测试随平台层保留 |
| 99 | `broca-web/frontend/src/utils/markdown.ts` | `packages/protocol/src/logic/markdown.ts` | C02 纯逻辑 |
| 100 | `broca-web/frontend/src/utils/media.ts` | `broca-web/frontend/src/platform/media.ts` | C05 |
| 101 | `broca-web/frontend/src/utils/pageRefresh.ts` | `broca-web/frontend/src/platform/pageRefresh.ts` | C06 |
| 102 | `broca-web/frontend/src/utils/request.ts` | `broca-web/frontend/src/platform/http.ts` + `apiClient.ts` | 统一 HTTP 适配 |
| 103 | `broca-web/frontend/src/utils/time.ts` | `packages/protocol/src/logic/time.ts` | 格式化逻辑 |
| 104 | `broca-web/frontend/src/utils/upload.ts` | `broca-web/frontend/src/platform/upload.ts` | C07 |
| 105 | `broca-web/frontend/src/views/Sessions.vue` | `@broca/features` SessionDrawer screen | I02/I03 |
| 106 | `broca-web/frontend/src/views/settings/GeneralConfigPanel.vue` | `@broca/features/src/components/settings/GeneralConfigPanel.vue` | C10 配置面板共享 |
| 107 | `broca-web/frontend/src/views/settings/McpConfigPanel.vue` | `@broca/features/src/components/settings/McpConfigPanel.vue` | C10 配置面板共享 |
| 108 | `broca-web/frontend/src/views/settings/ToolPermissionPanel.vue` | `@broca/features/src/components/settings/ToolPermissionPanel.vue` | C10 配置面板共享 |

### 1.0 四项功能的最终归属（Phase 3 之后 + 消息统计抽取）

| 功能 | 迁移前 | 迁移中（R3 系列） | **最终归属** |
|---|---|---|---|
| 对话页框选截图（`Ctrl/Cmd+Shift+X`） | `@broca/features` 的 `components/screenshot/` | 同上 | `extensions/screenshot/`（`loading: builtin`，贡献 `root` 遮罩 + 快捷键；`requires: ["clipboard", "screenCapture"]`） |
| 消息搜索弹窗（头部 🔍） | `packages/features/src/components/ChatSearchDialog.vue` + `ChatWorkspace` 里的按钮 | `@broca/features` 共享弹窗 | `extensions/message-search/`（贡献 `dialogs` 槽 + `header-actions` 的 🔍 + `chatAction('search')`；后端 `/api/session/{id}/messages/search`） |
| 文件浏览/预览页（`/files`） | `broca-web/frontend/src/views/Files.vue` → `packages/features/src/screens/FilesScreen.vue` | 同上 | `extensions/file-preview/`（贡献 `screen('files')` + `header-actions` 的 📂；后端 `/api/files/{info,preview,edit}`） |
| 右侧栏消息统计卡片 | `packages/features/src/components/session/ChatInfoSidebar.vue` 的「Message Statistics」面板 | 同上 | `extensions/message-stats/`（贡献 `right` 槽；后端 `GET /api/session/{id}/stats` 也在扩展的 `backend/extension.py` 里，核心 session router 不再拥有 `/stats`）。**面板形态（`.broca-chat-info__panel` / `__panel-title` / `__panel-body`）已收敛进 `@broca/ui` 的 `UiPanel`**（`--broca-panel-*`）：三块侧栏面板现在由同一个原语渲染，扩展只留自己的内容样式（见 [前端扩展开发指南](frontend-extension-development.md#4-新增组件--修改-token)） |

四者的共同点：核心 `@broca/features` / app 里只剩**插槽与渲染位**，功能本体与后端路由都在扩展目录内，
因此「停用扩展」能真的让入口、弹窗、整页与后端路由一起消失（设置 → 扩展）。
完整契约见 [扩展开发指南](extensions-development.md)。

### 1.1 组件 / 屏幕高频映射摘要

| 旧组件族 | 新组件 / 屏幕 |
|---|---|
| `ChatInput`（两端）、`ChatMessageItem/List`、`ChatTurnCard` | `@broca/features` `ChatInput` / `MessageItem` / `MessageList` / `TurnCard` |
| `AgentSidebar`、`AgentQueryDialog`、`ChatInfoSidebar`、`PermissionDialog` | `@broca/features` 同名共享组件 |
| `ChatSearchDialog` | `extensions/message-search`（`@broca/features` 只提供 `dialogs` 插槽） |
| `SessionList/Card/SearchFilter/Actions`、`views/Sessions.vue` | `@broca/features` `SessionDrawer` 屏幕 + 同名会话组件 |
| `TaskList/TaskDetail`、`JobList/JobDetail` | `@broca/features` `TaskListScreen` / `JobListScreen` |
| `FileBrowser/FilePreview` | `extensions/file-preview` 的 `FilesScreen`（贡献 `screen('files')`） |
| `CrewProgressDag`、`CrewYamlEditor` | `@broca/features` `CrewDagCanvas` / `CrewYamlEditor` |
| 三端 settings 面板（Web 3 + VS Code 5） | `@broca/features/src/components/settings/*` 五面板 + `SettingsPanels` |
| `LoadingOverlay`、`ErrorToast`、`settings.css` | `@broca/ui` `UiProgress`/`UiToastHost` + `tokens.css`（Web 基础层 `web-base.css` 仅 Web） |

### 1.2 store / API / 工具映射摘要

| 旧模块族 | 新归属 |
|---|---|
| Web `stores/**`（9）、VS Code `stores/chat.ts`（1657 行 god store） | `@broca/features/src/stores/*` 领域切片（唯一实现） |
| Web `api/**`（12）、`utils/request.ts`、VS Code `utils/api.ts`、`api/vscode.ts` | `@broca/protocol` 操作表 + 两端 `platform/apiClient.ts` / `messenger.ts` |
| `utils/{agentStatus,historyMerge,llmWireConfig,multiSelect,turnStatus,turnUserMessages}.ts` + 6 测试 | `packages/protocol/src/logic/*.ts` + 同名测试（断言描述保留） |
| Web `utils/{markdown,time}.ts` | `packages/protocol/src/logic/{markdown,time}.ts` |
| Web `utils/{media,upload,pageRefresh}.ts`、`services/*`、VS Code `utils/{theme,upload}.ts` | 两端 `platform/**` 与 `hostBridge` 能力 |
| 3 个旧 lockfile / workspace 文件 | 根 `pnpm-lock.yaml` + `pnpm-workspace.yaml`（单一 lockfile） |

## 2. 旧 channel → 新 op / 事件（129/129）

所有名称来自 `protocol-ops.csv` 的 `channel` 行（129 条：128 个 `allChannelDefinitions` + 1 个 `crew:<session_id>` 订阅）。
「新承载」一列给出当前唯一注册位置：REST op（`apiClient.call(op)`）、协议事件信封（`Envelope`，`kind=event`）或宿主 panel handler（`HostOverrides`）。
op 名 + channel 名都可作为信封名；绑定解析见 `packages/protocol/src/operations/rest.ts`。

### 2.0 谁在应答这些 channel（代表性 handler 位置）

下表的「新承载」只是**协议层**形状；真正处理请求/推送的代码在这两处，排查时先看它们：

| 层 | 代表符号（文件:行） | 职责 |
|---|---|---|
| 协议绑定/解析 | `resolveChannel()` — `broca-vscode/src/extension/bridge.ts:114`；`declaredChannelHandlers()` — 同文件 `:150` | channel 名 → 方向绑定 + 处理器描述；未登记名直接抛 `UNKNOWN_OP` |
| 信封路由 | `createHostMessageRouter()` — `bridge.ts:544`；`createHostCallHandler()` — `bridge.ts:485` | 收到 `{kind:'call'}` 信封后走真实 `ApiClient`/`HostOverrides`，并以 `{kind:'call', ok}` 回执；`event/signal` 为下行推送 |
| 面板级接线 | `ChatWebViewManager.createPanelRouter()` — `broca-vscode/src/extension/chatWebView.ts:106`（调用 `createHostMessageRouter`，无 overrides 即直达 `api.ts`） | 每个 panel 先走信封路由，返回 `'legacy'` 才落到历史 `{ type, payload }` switch |
| 旧 switch（待彻底淘汰） | `chatWebView.ts:724`（创建会话面板 `getProviders`/`getModels`/`createSession`/`cancel`/`browseWorkspace`）与 `chatWebView.ts:985`（内联页面的 `providers`/`models`/`sessionCreated`/`workspacePath`/`error`） | Phase 3 遗留路径；R1.2 之后仅在 legacy 消息时命中 |
| Web 侧对应实现 | `createWebRealtime().subscribe()`/`emit()` — `broca-web/frontend/src/platform/realtimeAdapter.ts` | Web 没有 Extension Host，channel 由 `BrocaSocketClient` + 适配器分发，语义与 webview 信封一致 |

> 阅读顺序建议：`bridge.ts` 的绑定表 → `createHostMessageRouter()` → 具体 panel 的 `overrides` → 最后才是 `chatWebView.ts` 的 legacy switch。

| 旧 channel 名 | 方向 | 新承载 | 新 op / HTTP | 载荷类型 |
|---|---|---|---|---|
| `connected` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ConnectionStatus` |
| `message` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Message` |
| `historyLoaded` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `MessagesResponse` |
| `runnerStatus` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `RunnerStats` |
| `sessionStats` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `SessionStats` |
| `session` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Session` |
| `sessionCreated` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `CreateSessionResponse` |
| `error` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ErrorPayload` |
| `config` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `JsonPayload` |
| `providers` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `readonly LLMProvider[]` |
| `models` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `readonly LLMModel[]` |
| `saved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `NoPayload` |
| `agents` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `readonly Agent[]` |
| `runnerActionResult` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ActionResult` |
| `fileUploaded` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `UploadedFile` |
| `commands` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `readonly CommandDescriptor[]` |
| `tasks` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `TasksResponse` |
| `taskDetail` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `TaskDetail` |
| `taskCreated` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Task` |
| `taskUpdated` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Task` |
| `taskDeleted` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `IdPayload` |
| `taskCommentAdded` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `TaskComment` |
| `jobs` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `JobsResponse` |
| `jobDetail` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `JobDetail` |
| `jobExecuted` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `JobExecution` |
| `jobPaused` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Job` |
| `jobResumed` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `Job` |
| `jobDeleted` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `IdPayload` |
| `crewExecutions` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `CrewListResponse` |
| `crewDetail` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `CrewExecution` |
| `crewEvent` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `CrewEventData` |
| `crewConfigs` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `readonly CrewConfig[]` |
| `crewConfigDetail` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `CrewConfigDetail` |
| `agentConfig` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `AgentConfigPayload` |
| `agentConfigSaved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `AgentConfigPayload` |
| `availableTools` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `StringList` |
| `availableSkills` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `StringList` |
| `turnsData` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `TurnsResponse` |
| `searchMessages` | webview→extension | `apiClient.call(searchSessionMessages)` / `HostCallHandler` | `searchSessionMessages` · `GET /session/${sessionId}/messages/search` | `SearchMessagesPayload` |
| `searchFilters` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `SearchFilters` |
| `fileDiffResult` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `FileDiffResult` |
| `workspacePath` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `string` |
| `refreshSession` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `RefreshSessionPayload` |
| `files` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `StringList` |
| `asrEvent` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `AsrEventPayload` |
| `voiceInputStopped` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `NoPayload` |
| `voiceInputSupported` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `boolean` |
| `generalConfig` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `GeneralConfig` |
| `generalConfigSaved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `GeneralConfig` |
| `generalConfigError` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ErrorPayload` |
| `llmConfig` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `LLMWireConfig` |
| `llmConfigSaved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `LLMWireConfig` |
| `llmConfigError` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ErrorPayload` |
| `toolPermission` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ToolPermissionConfig` |
| `toolPermissionSaved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ToolPermissionConfig` |
| `toolPermissionError` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ErrorPayload` |
| `mcpConfig` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `McpConfig` |
| `mcpSaved` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `McpConfig` |
| `mcpError` | extension→webview | 协议事件信封 `Envelope`（`kind=event`） | — | `ErrorPayload` |
| `ready` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `getConfig` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `sendMessage` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `MessageSendPayload` |
| `loadHistory` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `SessionQueryParams` |
| `respondPermission` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `PermissionResponsePayload` |
| `respondAgentQuery` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `UserAnswerPayload` |
| `redo` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `CommandPayload` |
| `abort` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `CommandPayload` |
| `undo` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `CommandPayload` |
| `uploadFile` | webview→extension | `apiClient.call(uploadFile)` / `HostCallHandler` | `uploadFile` · `POST /files/upload` | `UploadRequestPayload` |
| `runnerAction` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `RunnerActionPayload` |
| `fetchRunnerStatus` | webview→extension | `apiClient.call(getRunnerStatus)` / `HostCallHandler` | `getRunnerStatus` · `GET /session/${sessionId}/runner/status` | `NoPayload` |
| `fetchSessionStats` | webview→extension | `apiClient.call(getSessionStats)` / `HostCallHandler` | `getSessionStats` · `GET /session/${sessionId}/stats`（路由已随卡片迁入 `extensions/message-stats/backend/`，URL 不变） | `NoPayload` |
| `getSession` | webview→extension | `apiClient.call(getSession)` / `HostCallHandler` | `getSession` · `GET /session/${sessionId}` | `NoPayload` |
| `fetchAgents` | webview→extension | `apiClient.call(getSessionAgents)` / `HostCallHandler` | `getSessionAgents` · `GET /session/${sessionId}/agents` | `NoPayload` |
| `openFile` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `FilePathPayload` |
| `fetchCommands` | webview→extension | `apiClient.call(getCommands)` / `HostCallHandler` | `getCommands` · `GET /commands` | `NoPayload` |
| `fetchTasks` | webview→extension | `apiClient.call(getTasks)` / `HostCallHandler` | `getTasks` · `GET /task/tasks` | `TaskQueryParams` |
| `fetchTaskDetail` | webview→extension | `apiClient.call(getTaskDetail)` / `HostCallHandler` | `getTaskDetail` · `GET /task/${taskId}` | `IdPayload` |
| `createTask` | webview→extension | `apiClient.call(createTask)` / `HostCallHandler` | `createTask` · `POST /task/` | `TaskCreateRequest` |
| `updateTask` | webview→extension | `apiClient.call(updateTask)` / `HostCallHandler` | `updateTask` · `PUT /task/${taskId}` | `TaskUpdateRequest` |
| `deleteTask` | webview→extension | `apiClient.call(deleteTask)` / `HostCallHandler` | `deleteTask` · `DELETE /task/${taskId}` | `IdPayload` |
| `addTaskComment` | webview→extension | `apiClient.call(addTaskComment)` / `HostCallHandler` | `addTaskComment` · `POST /task/${taskId}/comments` | `TaskComment` |
| `fetchJobs` | webview→extension | `apiClient.call(getJobs)` / `HostCallHandler` | `getJobs` · `GET /job/jobs` | `JobQueryParams` |
| `fetchJobDetail` | webview→extension | `apiClient.call(getJobDetail)` / `HostCallHandler` | `getJobDetail` · `GET /job/${jobId}` | `IdPayload` |
| `executeJob` | webview→extension | `apiClient.call(executeJobNow)` / `HostCallHandler` | `executeJobNow` · `POST /job/${jobId}/execute` | `IdPayload` |
| `pauseJob` | webview→extension | `apiClient.call(pauseJob)` / `HostCallHandler` | `pauseJob` · `POST /job/${jobId}/pause` | `IdPayload` |
| `resumeJob` | webview→extension | `apiClient.call(resumeJob)` / `HostCallHandler` | `resumeJob` · `POST /job/${jobId}/resume` | `IdPayload` |
| `deleteJob` | webview→extension | `apiClient.call(deleteJob)` / `HostCallHandler` | `deleteJob` · `DELETE /job/${jobId}` | `IdPayload` |
| `fetchCrewExecutions` | webview→extension | `apiClient.call(list)` / `HostCallHandler` | `list` · `GET /crews` | `NoPayload` |
| `fetchCrewDetail` | webview→extension | `apiClient.call(getDetail)` / `HostCallHandler` | `getDetail` · `GET /crews/${executionId}` | `IdPayload` |
| `submitCrew` | webview→extension | `apiClient.call(submit)` / `HostCallHandler` | `submit` · `POST /crews` | `CrewSubmitRequest` |
| `abortCrew` | webview→extension | `apiClient.call(abort)` / `HostCallHandler` | `abort` · `POST /crews/${executionId}/abort` | `IdPayload` |
| `deleteCrew` | webview→extension | `apiClient.call(delete)` / `HostCallHandler` | `delete` · `DELETE /crews/${executionId}` | `IdPayload` |
| `fetchCrewConfigs` | webview→extension | `apiClient.call(listConfigs)` / `HostCallHandler` | `listConfigs` · `GET /crews/configs` | `NoPayload` |
| `fetchCrewConfigDetail` | webview→extension | `apiClient.call(getConfigDetail)` / `HostCallHandler` | `getConfigDetail` · `GET /crews/configs/${encodeURIComponent(filename)}` | `FilePathPayload` |
| `saveCrewConfig` | webview→extension | `apiClient.call(saveConfig)` / `HostCallHandler` | `saveConfig` · `PUT /crews/configs/${encodeURIComponent(filename)}` | `CrewConfigPayload` |
| `openCrewConfigFile` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `FilePathPayload` |
| `fetchAgentConfig` | webview→extension | `apiClient.call(getAgentConfig)` / `HostCallHandler` | `getAgentConfig` · `GET /session/${sessionId}/agents/${agentId}/config` | `IdPayload` |
| `updateAgentConfig` | webview→extension | `apiClient.call(updateAgentConfig)` / `HostCallHandler` | `updateAgentConfig` · `PUT /session/${sessionId}/agents/${agentId}/config` | `AgentConfigPayload` |
| `fetchLLMProviders` | webview→extension | `apiClient.call(getLLMProviders)` / `HostCallHandler` | `getLLMProviders` · `GET /config/llm/providers` | `NoPayload` |
| `fetchLLMModels` | webview→extension | `apiClient.call(getLLMModels)` / `HostCallHandler` | `getLLMModels` · `GET /config/llm/models/${provider}` | `ProviderPayload` |
| `fetchAvailableTools` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `fetchAvailableSkills` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `fetchTurns` | webview→extension | `apiClient.call(getSessionTurns)` / `HostCallHandler` | `getSessionTurns` · `GET /session/${sessionId}/turns` | `IdPayload` |
| `getSearchFilters` | webview→extension | `apiClient.call(getSearchFilters)` / `HostCallHandler` | `getSearchFilters` · `GET /session/${sessionId}/messages/search/filters` | `NoPayload` |
| `listFiles` | webview→extension | `apiClient.call(listFiles)` / `HostCallHandler` | `listFiles` · `GET /files` | `FileQueryPayload` |
| `startVoiceInput` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `stopVoiceInput` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `checkVoiceInput` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `getGeneralConfig` | webview→extension | `apiClient.call(getGeneralConfig)` / `HostCallHandler` | `getGeneralConfig` · `GET /config/general` | `NoPayload` |
| `saveGeneralConfig` | webview→extension | `apiClient.call(saveGeneralConfig)` / `HostCallHandler` | `saveGeneralConfig` · `PUT /config/general` | `GeneralConfig` |
| `getLLMConfig` | webview→extension | `apiClient.call(getLLMConfig)` / `HostCallHandler` | `getLLMConfig` · `GET /config/llm` | `NoPayload` |
| `saveLLMConfig` | webview→extension | `apiClient.call(saveLLMConfig)` / `HostCallHandler` | `saveLLMConfig` · `PUT /config/llm` | `LLMWireConfig` |
| `getToolPermissionConfig` | webview→extension | `apiClient.call(getToolPermissionConfig)` / `HostCallHandler` | `getToolPermissionConfig` · `GET /config/tool-permission` | `NoPayload` |
| `saveToolPermissionConfig` | webview→extension | `apiClient.call(saveToolPermissionConfig)` / `HostCallHandler` | `saveToolPermissionConfig` · `PUT /config/tool-permission` | `ToolPermissionConfig` |
| `getMcpConfig` | webview→extension | `apiClient.call(getMcpConfig)` / `HostCallHandler` | `getMcpConfig` · `GET /config/mcp` | `NoPayload` |
| `saveMcpConfig` | webview→extension | `apiClient.call(saveMcpConfig)` / `HostCallHandler` | `saveMcpConfig` · `PUT /config/mcp` | `McpConfig` |
| `openChat` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `OpenChatPayload` |
| `openCrewPanel` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `refreshChat` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `confirmAction` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `ConfirmActionPayload` |
| `viewDiff` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `ViewDiffPayload` |
| `saveConfig` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `JsonPayload` |
| `getProviders` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `getModels` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `ProviderPayload` |
| `createSession` | webview→extension | `apiClient.call(createSession)` / `HostCallHandler` | `createSession` · `POST /session/sessions` | `CreateSessionParams` |
| `cancel` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `browseWorkspace` | webview→extension | 宿主 `HostOverrides` / 平台桥事件 | — | `NoPayload` |
| `crew:&lt;session_id&gt;` | subscription | `ChannelBridge.subscribe` 引用计数 | — | `CrewEventData` |

## 3. 契约 ID 索引（C01–C14 / I01–I16）

| ID | 契约 | 回归用例（根 `pnpm verify:test` 一次运行） |
|---|---|---|
| C01 | iOS 输入框 16px 防缩放 | `packages/features/src/components/input/chatInput.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C02 | turn 卡片非阻塞/终态交互 | `packages/protocol/src/logic/c02-turn-interaction.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C03 | Agent 状态合并 | `packages/protocol/src/logic/agentStatus.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C04 | request_resolved 关闭权限弹窗 | `packages/features/src/stores/c04-request-resolved.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C05 | 媒体引用物化 | `broca-web/frontend/src/platform/__tests__/media.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C06 | 页面刷新恢复 | `broca-web/frontend/src/platform/__tests__/pageRefresh.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C07 | 上传 sha256/S3 | `broca-web/frontend/src/platform/__tests__/upload.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C08 | workspace 路径处理 | `broca-vscode/src/extension/workspace.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C09 | 撤销后历史合并 | `packages/protocol/src/logic/historyMerge.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C10 | LLM 配置序列化 | `packages/protocol/src/logic/llmWireConfig.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C11 | 多选交互 | `packages/protocol/src/logic/multiSelect.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C12 | turn 终态守卫 | `packages/protocol/src/logic/turnStatus.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C13 | 用户消息去重 | `packages/protocol/src/logic/turnUserMessages.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |
| C14 | 持久化偏好保留 | `packages/features/src/stores/c14-preferences.test.ts`；索引断言 `scripts/frontend/__tests__/contract-ids.test.mjs` |

| ID | 交互 | 主要证据 |
|---|---|---|
| I01 | 登录/初始化 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I02 | 会话抽屉开关与焦点 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I03 | 创建/切换/删除会话 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I04 | 发送消息与停止 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I05 | 工具调用展示 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I06 | 权限确认与 `request_resolved` | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I07 | Agent 问答 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I08 | 撤销/重做 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I09 | 消息搜索 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I10 | Diff 查看 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I11 | Task/Job 列表与详情 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I12 | Crew DAG 与 YAML | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I13 | 设置保存 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I14 | 主题切换与跟随 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I15 | 语音输入 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |
| I16 | 文件上传/预览 | `docs/visual-baseline/acceptance-matrix.md` 对应行；`packages/features/src/screens/screens.test.ts` 等 vitest 用例 |

## 4. 扩展点 / 能力位清单

| 类型 | 允许值 | 选择规则 |
|---|---|---|
| 组件注册表 token（6） | `DiffViewer` / `AudioInput` / `FilePicker` / `Feedback` / `SessionPanel` / `HostActions` | **平台原生能力**用注册表；只能在 `createBrocaPlugin({ components })` / `createUIPlugin({ components })` 注册，token 列表不可私增 |
| 固定 slot（8）+ 动态 `tool-*` | `header` / `banner` / `left` / `right` / `dialogs` / `message-actions` / `turn-footer` / `diff-viewer`，`tool-${name}` | **布局/展示差异**用 slot；屏幕 emit `navigate`，不在 app 内复制屏幕 |
| Capability（6） | `nativeAudio` / `nativeFilePicker` / `treeView` / `diffEditor` / `clipboard` / `screenCapture` | **能力有无**用 `CapabilityGate` + `PlatformContext.capabilities`，Web `false,false,false,false,true,getDisplayMedia 是否存在`；VS Code webview 前五项 `true`、`screenCapture` `false` |
| 通用 UI | `@broca/ui` 全部 `Ui*` + `TOKEN_NAMES` | 通用控件直接用，不新增本地副本、不写 Element Plus |

## 5. 字段 / 标签迁移分母

- `el-*` → `Ui*` 映射表已随 Element Plus 移除退役；当前 apps 的 `el-tags` / `el-message` / `element-plus-import` 计数为 0，由 `verify:arch` 严格守卫（非零即失败）。
- `docs/inventory/settings-field-map.csv`：50 个字段，全部由五面板共享实现渲染。
- `docs/inventory/protocol-ops.csv`：281 行（含表头），73 REST op + 129 channel + 40 event + 35 signal + 1 subscription + 3 type。

详细扩展步骤见 [前端扩展开发指南](frontend-extension-development.md)；命令与回滚口径见 [客户端文档](clients.md)。
