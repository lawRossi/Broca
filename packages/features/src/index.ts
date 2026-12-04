// Task 3.6 — shared theme API. Keep these exports when adding store exports (Task 3.1).
export * from './themes/firstFrame'
export * from './themes/useTheme'
export * from './themes/ThemeProvider'
export { default as ThemeSelector } from './themes/ThemeSelector.vue'
// Task 3.7 — unified plugin contract and shared navigation.
export * from './navigation'
export * from './plugin'
// Task 1.2 — extension surface: contract, manifest validation, contribution registry
// and the three mount components (root outlet / named slot / whole screen).
export * from './extensions/contract'
export * from './extensions/manifest'
export * from './extensions/registry'
export * from './extensions/keys'
export * from './extensions/host'
// Task 5.1/5.2 — extension management state (backend truth + live lifecycle).
export * from './extensions/state'
// Boot-time enablement gate: the one `GET /api/extensions` both entries await *before*
// `createExtensionHost`, so a disabled built-in is never activated (no flash, no card).
export * from './extensions/enablement'
// Task 1.3 — the shared extension runtime contract (symbol name / shape / idempotency).
// Pure: hosts pass the object to publish to (`window`), so the kernel never touches DOM.
export * from './extensions/globals'
export { default as ExtensionOutlet } from './extensions/ExtensionOutlet.vue'
export { default as ExtensionSlot } from './extensions/ExtensionSlot.vue'
export { default as ExtensionScreen } from './extensions/ExtensionScreen.vue'
// Task 5.2 — the shared settings panel for enabling / disabling extensions.
export { default as ExtensionsPanel } from './components/settings/ExtensionsPanel.vue'
// Task 2.2 — 扩展配置文件编辑器（哑视图）+ 纯校验/格式化函数（单一来源，供 2.3 接线）。
export { default as ExtensionConfigDialog } from './components/settings/ExtensionConfigDialog.vue'
export { validateConfigText, formatConfigText } from './components/settings/extensionConfigText.ts'
export type { ExtensionConfigEditorState } from './components/settings/extensionConfigText.ts'
// Task 3.1/3.2 — shared stores, models and components (barrel for Phase 4)
export * from './stores/context'
export { useAgentStore } from './stores/agent'
export type { Agent, AgentConfig, AgentStatus, FetchAgentsOptions } from './stores/agent'
export { useChatStore } from './stores/chat'
export { useCrewStore } from './stores/crew'
export { useJobStore } from './stores/job'
export { usePermissionStore } from './stores/permission'
export { useRealtimeStore } from './stores/realtime'
export { useSessionStore } from './stores/session'
export { useTaskStore } from './stores/task'
export { useUserStore } from './stores/user'
export { useSettingsStore } from './stores/settings'
export type { DisplayMode } from './stores/preferences'
/**
 * C14 显示模式的键**必须**从这里导出：VS Code webview 的存储层要在面板重建后
 * 用 per-session 旧键做读取兜底（`broca-vscode/src/webview/src/platform/storage.ts`），
 * 键名写第二份就会在改键时静默失配（兜底读不到 → 又回到「刷新变简洁」）。
 */
export { DISPLAY_MODE_KEY, displayModeLegacyKey } from './stores/preferences'
export {
  LAST_SESSION_KEY,
  clearLastSessionId,
  decideSessionLanding,
  readLastSessionId,
  resolveSessionLanding,
  writeLastSessionId,
  type ResolveSessionLandingInput,
  type SessionLanding,
  type SessionLandingInput,
} from './stores/sessionLanding'
export { default as DiffDialog } from './components/message/DiffDialog.vue'
export { default as MessageList } from './components/message/MessageList.vue'
export { default as TurnCard } from './components/message/TurnCard.vue'
export { default as MessageItem } from './components/message/MessageItem.vue'
// 图片放大预览（共享唯一实现；消息组件内部已使用，宿主也可单独复用）
export { default as ImageLightbox } from './components/message/ImageLightbox.vue'
// 文件内容预览（预览弹窗 + 预览状态机）已随 Task 3.5 迁入 `@broca/ext-file-preview`：
// 宿主不再有这份实现，`features` 也不反向依赖扩展。`DiffDialog` 唯一需要的那点路径
// 处理留在 `components/message/pathUtil.ts`。
export { imageGallery, isImageAttachment } from './components/message/imageGallery.ts'
export type { GalleryImage, LightboxImage } from './components/message/imageGallery.ts'
export type {
  MessageAction,
  CollapseMode,
  ToolDisplayOptions,
  ToolCallStatus,
  DiffLine,
  ToolDiff,
} from './components/message/messageModel.ts'
export { default as ChatInput } from './components/input/ChatInput.vue'
export type { AsrAdapter, AsrAdapterEvent, AttachmentAdapter, UploadedFileData } from './components/input/attachment.ts'
export type { CompletionSource, CompletionOption, CompletionTrigger } from './components/input/completion.ts'
export { useChatCompletionSources } from './components/input/completionSources.ts'
export type { ChatCompletionSourcesOptions } from './components/input/completionSources.ts'
// 截图（hotkey → crop overlay → 剪贴板）已随 Task 3.5 整体迁入
// `@broca/ext-screenshot`；宿主侧不再导出任何截图符号。
export { default as PermissionDialog } from './components/dialog/PermissionDialog.vue'
export { default as AgentQueryDialog } from './components/dialog/AgentQueryDialog.vue'
export { default as SessionList } from './components/session/SessionList.vue'
export { default as SessionDrawer } from './components/session/SessionDrawer.vue'
export { default as AgentSidebar } from './components/session/AgentSidebar.vue'
export { default as ChatInfoSidebar } from './components/session/ChatInfoSidebar.vue'
export { default as SessionCard } from './components/session/SessionCard.vue'
export { default as SessionSearchFilter } from './components/session/SessionSearchFilter.vue'
export { default as AgentConfigDialog } from './components/session/AgentConfigDialog.vue'
export type { AgentConfigForm } from './components/session/AgentConfigDialog.vue'
export { default as CreateSessionDialog } from './components/session/CreateSessionDialog.vue'
export { default as WorkspacePickerDialog } from './components/session/WorkspacePickerDialog.vue'
export { default as CreateTaskDialog } from './components/task/CreateTaskDialog.vue'
export { default as ListPagination } from './components/common/ListPagination.vue'
export {
  CrewConfigList,
  CrewDetailDrawer,
  CrewExecutionCard,
  CrewExecutionList,
  CrewProgressDag,
  CrewYamlEditor,
} from './components/crew'
export type { CrewSessionOption, CrewYamlSavePayload, CrewYamlSubmitPayload } from './components/crew'
export { CREW_TEMPLATES, DEFAULT_CREW_FILENAME, isValidCrewFilename, type CrewTemplate } from './components/crew'
export {
  crewStatusMeta,
  executionDuration,
  executionProgress,
  executionProgress as crewExecutionProgress,
  formatDateTime as formatCrewDateTime,
  orchestratorLabel,
  phaseStatusMeta,
  phaseStepLabel,
  progressStatus,
  shortId,
  type CrewStatusMeta,
  type CrewTone,
} from './components/crew'
export { default as ClientConfigPanel } from './components/settings/ClientConfigPanel.vue'
export { default as GeneralConfigPanel } from './components/settings/GeneralConfigPanel.vue'
export { default as LLMConfigPanel } from './components/settings/LLMConfigPanel.vue'
export { default as McpConfigPanel } from './components/settings/McpConfigPanel.vue'
export { default as ToolPermissionPanel } from './components/settings/ToolPermissionPanel.vue'
export { default as SettingsPanels } from './components/settings/SettingsPanels.vue'
export type { ClientPreferences } from './components/settings/clientPreferences.ts'
export { SERVER_SETTINGS_PANELS } from './components/settings/panels.ts'
export type { ServerSettingsPanel, SettingsPanel } from './components/settings/panels.ts'
// Task 3.3 — shared screens + screen-level navigation helper.
export * from './screens/navigation'
export * from './screens/routes'
export { default as ChatWorkspace } from './screens/ChatWorkspace.vue'
export { default as SessionDrawerScreen } from './screens/SessionDrawer.vue'
export { default as SettingsWorkspace } from './screens/SettingsWorkspace.vue'
export { default as CrewWorkspace } from './screens/CrewWorkspace.vue'
export { useChatShell } from './screens/useChatShell.ts'
export { useSessionDeletion } from './screens/useSessionDeletion.ts'
export type { SessionDeletionOptions } from './screens/useSessionDeletion.ts'
export type {
  ChatShellBinding,
  ChatWorkspaceHandlers,
  ChatWorkspaceProps,
  UseChatShellOptions,
} from './screens/useChatShell.ts'
export { useCrewWorkspace, resolveSessionWorkspace } from './screens/useCrewWorkspace.ts'
export type {
  CrewTab,
  CrewWorkspaceBinding,
  CrewWorkspaceHandlers,
  CrewWorkspaceProps,
  UseCrewWorkspaceOptions,
} from './screens/useCrewWorkspace.ts'
export { resolveWorkspaceScope, workspaceScopeKey } from './screens/workspaceScope.ts'
export type { WorkspaceScope, WorkspaceScopeOptions, WorkspaceScopeParams } from './screens/workspaceScope.ts'
export { useTaskWorkspace } from './screens/useTaskWorkspace.ts'
export type {
  TaskDetailHandlers,
  TaskDetailProps,
  TaskListHandlers,
  TaskListProps,
  TaskWorkspaceBinding,
  UseTaskWorkspaceOptions,
} from './screens/useTaskWorkspace.ts'
export { useJobWorkspace } from './screens/useJobWorkspace.ts'
export type {
  JobDetailHandlers,
  JobDetailProps,
  JobListHandlers,
  JobListProps,
  JobWorkspaceBinding,
  UseJobWorkspaceOptions,
} from './screens/useJobWorkspace.ts'
export { useSettingsWorkspace } from './screens/useSettingsWorkspace.ts'
export type {
  SettingsWorkspaceBinding,
  SettingsWorkspaceHandlers,
  SettingsWorkspaceProps,
  UseSettingsWorkspaceOptions,
} from './screens/useSettingsWorkspace.ts'
export { default as TaskListScreen } from './screens/TaskListScreen.vue'
export { default as JobListScreen } from './screens/JobListScreen.vue'
// R3.2 — detail screens declared by `ScreenName` (taskDetail/jobDetail).
export { default as TaskDetailScreen } from './screens/TaskDetailScreen.vue'
export { default as JobDetailScreen } from './screens/JobDetailScreen.vue'
