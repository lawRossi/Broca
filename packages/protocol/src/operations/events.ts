// Task 1.2c — socket events + webview channels.
// Source of truth:
//   broca-vscode/src/extension/types.ts (ExtensionToWebView / WebViewToExtension unions)
//   broca-vscode/src/extension/chatWebView.ts (11 untyped literals + dispatch)
//   broca-web/frontend/src/api/brocaSocket.ts (socket events and dispatch)
// Canonical payload types come from ../types (Task 1.2a); no framework imports, no explicit any.

import type {
  Agent,
  CrewConfig,
  CrewConfigDetail,
  CrewEventData,
  CrewExecution,
  CrewListResponse,
  CrewSubmitRequest,
  CreateSessionParams,
  CreateSessionResponse,
  GeneralConfig,
  Job,
  JobExecution,
  JobDetail,
  JobsResponse,
  JobQueryParams,
  LLMModel,
  LLMProvider,
  LLMWireConfig,
  McpConfig,
  Message,
  MessageType,
  MessagesResponse,
  RequestResolvedData,
  RunnerStats,
  Session,
  SessionQueryParams,
  SessionStats,
  Task,
  TaskComment,
  TaskCreateRequest,
  TaskDetail,
  TaskQueryParams,
  TasksResponse,
  TaskUpdateRequest,
  ToolPermissionConfig,
  TurnsResponse,
} from '../types/index.ts'

// --- type helpers: a definition without a platform binding is a type error ---

export type EventDirection =
  'socket→app' | 'socket→extension→webview' | 'app→socket' | 'extension→webview' | 'webview→extension'

export interface EventBinding {
  readonly socket?: string
  readonly channel?: string
  readonly subscription?: string
  /** Where a socket event is observed when both socket and channel are bound. */
  readonly via?: 'message_type' | 'channel'
}

export type BoundEvent = (EventBinding & { readonly socket: string }) | (EventBinding & { readonly channel: string })

export interface EventDefinition<TPayload> {
  readonly name: string
  readonly direction: EventDirection
  readonly bindings: BoundEvent
  readonly semantics?: string
  readonly source?: string
  /** Phantom type carrier: never populated at runtime. */
  readonly payload?: TPayload
}

export function defineEvent<TPayload>(
  name: string,
  direction: EventDirection,
  bindings: BoundEvent,
  semantics?: string,
  source?: string,
): EventDefinition<TPayload> {
  return { name, direction, bindings, semantics, source }
}

// --- shared payload aliases (explicit types; no `any`) ---

export type NoPayload = null
export type JsonPayload = Readonly<Record<string, unknown>>
export type StringList = readonly string[]

export interface ErrorPayload {
  readonly message: string
  readonly code?: string
}

/**
 * Theme preference persisted by the host (`broca.theme`): `vscode-follow` / `light` /
 * `dark` (or a registered third-party theme id). It is the **preference**, never the
 * resolved IDE colour scheme — `vscode-follow` styles itself from `--vscode-*`.
 */
export interface ThemePreferencePayload {
  readonly theme: string
}
export interface IdPayload {
  readonly id?: string
  readonly sessionId?: string
  readonly executionId?: string
  readonly taskId?: string
  readonly jobId?: string
  readonly crewName?: string
  readonly [key: string]: unknown
}
export interface ConnectionStatus {
  readonly connected: boolean
  readonly sessionId?: string
}
export interface ActionResult {
  readonly ok: boolean
  readonly message?: string
  readonly [key: string]: unknown
}
export interface UploadedFile {
  readonly filePath: string
  readonly name?: string
  readonly url?: string
}
export interface CommandDescriptor {
  readonly command: string
  readonly title: string
  readonly description?: string
}
export interface AgentConfigPayload {
  readonly agent_id?: string
  readonly config_id?: string
  readonly config_content?: JsonPayload
  readonly [key: string]: unknown
}
export interface SearchFilters {
  readonly providers?: StringList
  readonly timeRanges?: StringList
  readonly [key: string]: unknown
}
export interface SearchMessagesPayload {
  readonly session_id?: string
  readonly sessionId?: string
  readonly keyword?: string
  readonly message_type?: string
  readonly sender_id?: string
  readonly tool_name?: string
  readonly order?: 'asc' | 'desc'
  readonly skip?: number
  readonly limit?: number
  readonly [key: string]: unknown
}
export interface FileDiffResult {
  readonly filePath: string
  readonly diff: string
}
export interface FilePathPayload {
  readonly path?: string
  readonly filePath?: string
  readonly sessionId?: string
  readonly crewName?: string
}
export interface RefreshSessionPayload {
  readonly sessionId?: string
  readonly reason?: string
}
export type AsrEventPayload =
  | { readonly type: 'status'; readonly state: 'loading' | 'ready' }
  | { readonly type: 'partial'; readonly text: string }
  | { readonly type: 'final'; readonly text: string }
  | { readonly type: 'error'; readonly message: string }
export interface MessageSendPayload {
  readonly content: string
  readonly receiverId?: string
  readonly room?: string
  readonly subscription?: string
  readonly files?: StringList
}
export interface PermissionResponsePayload {
  readonly granted: boolean
  readonly requestId?: string
  readonly sessionAction?: string
}
export interface UserAnswerPayload {
  readonly answer: string
  readonly requestId?: string
}
export interface CommandPayload {
  readonly command?: string
  readonly [key: string]: unknown
}
export interface UploadRequestPayload {
  readonly name: string
  readonly path: string
  readonly size?: number
}
export interface RunnerActionPayload {
  readonly action: string
  readonly sessionId?: string
}
export interface CrewConfigPayload {
  readonly name?: string
  readonly content?: string
  readonly config?: CrewConfig
}
export interface ProviderPayload {
  readonly provider: string
}
export interface FileQueryPayload {
  readonly sessionId?: string
  readonly pattern?: string
  readonly limit?: number
}
export interface OpenChatPayload {
  readonly sessionId: string
  readonly executionId?: string
  /**
   * 在**新面板**里打开（会话管理里双击卡片），而不是复用当前列换过去。
   *
   * 宿主据此把面板开成当前列的新 tab（不分屏）；两个会话于是各占一个 tab。
   */
  readonly newPanel?: boolean
}
/**
 * webview 上报「用户当前在看哪个会话」。
 *
 * 抽屉里切换会话只改 webview 本地状态，宿主需要这份上行才能把「上次打开的会话」
 * 写进 globalState（点 activity bar 图标时默认回到它）并同步面板标题。
 */
export interface SessionChangedPayload {
  readonly sessionId: string
}
export interface ConfirmActionPayload {
  readonly action: string
  readonly executionId?: string
  readonly message?: string
}
export interface ViewDiffPayload {
  readonly sessionId: string
  readonly turnId: string
  readonly filePath: string
}
export type SubscriptionPayload = { readonly subscription: string }

/** `crew:<session_id>` is a separate, refcounted subscription from the chat session channel. */
export const CREW_SUBSCRIPTION_PREFIX = 'crew:'
export function crewSubscription(sessionId: string): string {
  return `${CREW_SUBSCRIPTION_PREFIX}${sessionId}`
}

// --- socket events (server → app, and app → socket commands) ---

/**
 * All MessageType values observed by `brocaSocket.ts`: the client listens on
 * 'message' and additionally dispatches each message_type as its own event.
 */
export const MESSAGE_EVENT_NAMES = [
  'agent_system_message',
  'connect',
  'disconnect',
  'ping',
  'pong',
  'error',
  'user_message',
  'agent_response',
  'agent_error',
  'system_message',
  'tool_call',
  'task_start',
  'task_complete',
  'task_error',
  'turn_start',
  'turn_end',
  'step_start',
  'step_end',
  'reasoning_content',
  'subscribe',
  'unsubscribe',
  'broadcast',
  'command',
  'command_result',
  'permission_request',
  'permission_response',
  'agent_query',
  'user_answer',
  'agent_request',
  'agent_request_response',
  'agent_notify',
  'agent_delegate',
  'request_resolved',
] as const satisfies readonly MessageType[]

/** Compile-time exhaustiveness: adding a MessageType without a registry row breaks typecheck. */
export type MissingSocketEvent = Exclude<MessageType, (typeof MESSAGE_EVENT_NAMES)[number]>
const _messageTypesComplete: MissingSocketEvent extends never ? true : never = true
void _messageTypesComplete

/**
 * request_resolved is a server broadcast (not a request/response ack): every
 * endpoint subscribed to the session receives it after any one endpoint
 * answers. Consumers must close only the dialog whose `request_id` equals
 * `data.request_id`; local timeout/turn_end fallbacks must be idempotent.
 */
export const requestResolvedEvent = defineEvent<Message & { data: RequestResolvedData }>(
  'request_resolved',
  'socket→extension→webview',
  { socket: 'request_resolved', channel: 'message', via: 'message_type' },
  'broadcast to whole session subscription; close only matching data.request_id; idempotent with local timeout/turn_end fallback',
  'broca-web/frontend/src/stores/socket.ts:163; broca-vscode/src/webview/src/stores/chat.ts:530',
)

/** crew_event rides inside a system_message on the `crew:<session_id>` subscription. */
export const crewEvent = defineEvent<Message & { data: CrewEventData }>(
  'crew_event',
  'socket→extension→webview',
  {
    socket: 'system_message',
    channel: 'crewEvent',
    via: 'message_type',
    subscription: 'crew:<session_id>',
  },
  'crew subscription is isolated from chat session channel; refcounted subscribe/unsubscribe; only crew_event is forwarded to the crew panel',
  'broca-vscode/src/extension/socket.ts:170; broca-vscode/src/extension/chatWebView.ts:455',
)

/**
 * `data.crew_event` 的取值 —— 编排事件的子类型。
 *
 * 后端（`broca-web/backend/app/services/crew_service.py`）必须发同一组字符串：
 *   - `aborted` / `deleted` 是代码里的字面量，由 `crewEventNames.test.ts` 静态守卫
 *     （后端加了新字面量而前端不认识 → 红）；
 *   - `start` / `progress` / `complete` / `error` 由
 *     `IPCMessageType.value.replace('evt_crew_', '')` 推导，同一个守卫会扫描 Python
 *     枚举来核对。
 *
 * 前端只有 `deleted` 是**移除语义**，其余都是「按 execution_id 整行替换」。多端
 * （Web 多标签 / VS Code 面板）靠这一条保持一致，否则删除后别的端会留下一条点进去
 * 就 404 的僵尸行。
 */
export const crewEventNames = {
  start: 'start',
  progress: 'progress',
  complete: 'complete',
  error: 'error',
  aborted: 'aborted',
  /** 记录被删除；载荷是删除**前**的快照（只用到其中的 `execution_id`）。 */
  deleted: 'deleted',
} as const

export type CrewEventName = (typeof crewEventNames)[keyof typeof crewEventNames]

export const permissionRequestEvent = defineEvent<Message>(
  'permission_request',
  'socket→extension→webview',
  { socket: 'permission_request', channel: 'message', via: 'message_type' },
  'opens permission dialog keyed by data.request_id; answered via permission_response + request_resolved broadcast',
)
export const toolCallEvent = defineEvent<Message>(
  'tool_call',
  'socket→extension→webview',
  { socket: 'tool_call', channel: 'message', via: 'message_type' },
  'tool invocation display; no response ack from the webview',
)
export const messageEvent = defineEvent<Message>(
  'message',
  'socket→extension→webview',
  { socket: 'message', channel: 'message', via: 'channel' },
  'raw Message envelope; also the dispatch channel for message_type-specific events',
)

export const socketMessageEvents = Object.fromEntries(
  MESSAGE_EVENT_NAMES.map((name) => [
    name,
    defineEvent<Message>(name, 'socket→app', { socket: name, via: 'message_type' }),
  ]),
) as Record<MessageType, EventDefinition<Message>>

export const socketLifecycleEvents = {
  connect: defineEvent<JsonPayload>('connect', 'socket→app', { socket: 'connect' }),
  disconnect: defineEvent<string>('disconnect', 'socket→app', { socket: 'disconnect' }),
  connect_error: defineEvent<ErrorPayload>('connect_error', 'socket→app', {
    socket: 'connect_error',
  }),
  error: defineEvent<ErrorPayload>('error', 'socket→app', { socket: 'error' }),
  subscribe: defineEvent<SubscriptionPayload>('subscribe', 'app→socket', {
    socket: 'subscribe',
  }),
  unsubscribe: defineEvent<SubscriptionPayload>('unsubscribe', 'app→socket', {
    socket: 'unsubscribe',
  }),
}

// --- webview channels ---
// `downlink` = Extension Host → webview; `uplink` = webview → Extension Host.

function downlink<TPayload>(name: string, semantics?: string, source?: string): EventDefinition<TPayload> {
  return defineEvent<TPayload>(name, 'extension→webview', { channel: name }, semantics, source)
}

function uplink<TPayload>(name: string, semantics?: string, source?: string): EventDefinition<TPayload> {
  return defineEvent<TPayload>(name, 'webview→extension', { channel: name }, semantics, source)
}

/** The 60 names in ExtensionToWebView (broca-vscode/src/extension/types.ts). */
export const extensionToWebViewChannels = {
  connected: downlink<ConnectionStatus>('connected'),
  message: downlink<Message>('message'),
  historyLoaded: downlink<MessagesResponse>('historyLoaded'),
  runnerStatus: downlink<RunnerStats>('runnerStatus'),
  sessionStats: downlink<SessionStats>('sessionStats'),
  session: downlink<Session>('session'),
  sessionCreated: downlink<CreateSessionResponse>('sessionCreated'),
  error: downlink<ErrorPayload>('error'),
  config: downlink<JsonPayload>('config'),
  providers: downlink<readonly LLMProvider[]>('providers'),
  models: downlink<readonly LLMModel[]>('models'),
  saved: downlink<NoPayload>('saved'),
  agents: downlink<readonly Agent[]>('agents'),
  runnerActionResult: downlink<ActionResult>('runnerActionResult'),
  fileUploaded: downlink<UploadedFile>('fileUploaded'),
  commands: downlink<readonly CommandDescriptor[]>('commands'),
  tasks: downlink<TasksResponse>('tasks'),
  taskDetail: downlink<TaskDetail>('taskDetail'),
  taskCreated: downlink<Task>('taskCreated'),
  taskUpdated: downlink<Task>('taskUpdated'),
  taskDeleted: downlink<IdPayload>('taskDeleted'),
  taskCommentAdded: downlink<TaskComment>('taskCommentAdded'),
  jobs: downlink<JobsResponse>('jobs'),
  jobDetail: downlink<JobDetail>('jobDetail'),
  jobExecuted: downlink<JobExecution>('jobExecuted'),
  jobPaused: downlink<Job>('jobPaused'),
  jobResumed: downlink<Job>('jobResumed'),
  jobDeleted: downlink<IdPayload>('jobDeleted'),
  crewExecutions: downlink<CrewListResponse>('crewExecutions'),
  crewDetail: downlink<CrewExecution>('crewDetail'),
  crewEvent: downlink<CrewEventData>('crewEvent', 'payload carried by crew_event socket event'),
  crewConfigs: downlink<readonly CrewConfig[]>('crewConfigs'),
  crewConfigDetail: downlink<CrewConfigDetail>('crewConfigDetail'),
  agentConfig: downlink<AgentConfigPayload>('agentConfig'),
  agentConfigSaved: downlink<AgentConfigPayload>('agentConfigSaved'),
  availableTools: downlink<StringList>('availableTools'),
  availableSkills: downlink<StringList>('availableSkills'),
  turnsData: downlink<TurnsResponse>('turnsData'),
  searchMessages: downlink<MessagesResponse>('searchMessages'),
  searchFilters: downlink<SearchFilters>('searchFilters'),
  fileDiffResult: downlink<FileDiffResult>('fileDiffResult'),
  workspacePath: downlink<string>('workspacePath'),
  refreshSession: downlink<RefreshSessionPayload>('refreshSession'),
  files: downlink<StringList>('files'),
  asrEvent: downlink<AsrEventPayload>('asrEvent'),
  voiceInputStopped: downlink<NoPayload>('voiceInputStopped'),
  voiceInputSupported: downlink<boolean>('voiceInputSupported'),
  generalConfig: downlink<GeneralConfig>('generalConfig'),
  generalConfigSaved: downlink<GeneralConfig>('generalConfigSaved'),
  generalConfigError: downlink<ErrorPayload>('generalConfigError'),
  llmConfig: downlink<LLMWireConfig>('llmConfig'),
  llmConfigSaved: downlink<LLMWireConfig>('llmConfigSaved'),
  llmConfigError: downlink<ErrorPayload>('llmConfigError'),
  toolPermission: downlink<ToolPermissionConfig>('toolPermission'),
  toolPermissionSaved: downlink<ToolPermissionConfig>('toolPermissionSaved'),
  toolPermissionError: downlink<ErrorPayload>('toolPermissionError'),
  mcpConfig: downlink<McpConfig>('mcpConfig'),
  mcpSaved: downlink<McpConfig>('mcpSaved'),
  mcpError: downlink<ErrorPayload>('mcpError'),
  themeChanged: downlink<ThemePreferencePayload>(
    'themeChanged',
    'theme preference changed in any panel (or via IDE settings); broadcast by the host so every webview stays in sync',
  ),
} satisfies Readonly<Record<string, EventDefinition<unknown>>>

/** The 60 names in WebViewToExtension (broca-vscode/src/extension/types.ts). */
export const webViewToExtensionChannels = {
  ready: uplink<NoPayload>('ready'),
  getConfig: uplink<NoPayload>('getConfig'),
  sendMessage: uplink<MessageSendPayload>('sendMessage'),
  loadHistory: uplink<SessionQueryParams>('loadHistory'),
  respondPermission: uplink<PermissionResponsePayload>('respondPermission'),
  respondAgentQuery: uplink<UserAnswerPayload>('respondAgentQuery'),
  redo: uplink<CommandPayload>('redo'),
  abort: uplink<CommandPayload>('abort'),
  undo: uplink<CommandPayload>('undo'),
  uploadFile: uplink<UploadRequestPayload>('uploadFile'),
  runnerAction: uplink<RunnerActionPayload>('runnerAction'),
  fetchRunnerStatus: uplink<NoPayload>('fetchRunnerStatus'),
  fetchSessionStats: uplink<NoPayload>('fetchSessionStats'),
  getSession: uplink<NoPayload>('getSession'),
  sessionChanged: uplink<SessionChangedPayload>(
    'sessionChanged',
    'webview reports the session the user is viewing so the host can remember it (globalState) and retitle the panel; panels stay 1:1 with sessions',
    'broca-vscode/src/webview/src/App.vue:48',
  ),
  fetchAgents: uplink<NoPayload>('fetchAgents'),
  openFile: uplink<FilePathPayload>('openFile'),
  fetchCommands: uplink<NoPayload>('fetchCommands'),
  fetchTasks: uplink<TaskQueryParams>('fetchTasks'),
  fetchTaskDetail: uplink<IdPayload>('fetchTaskDetail'),
  createTask: uplink<TaskCreateRequest>('createTask'),
  updateTask: uplink<TaskUpdateRequest>('updateTask'),
  deleteTask: uplink<IdPayload>('deleteTask'),
  addTaskComment: uplink<TaskComment>('addTaskComment'),
  fetchJobs: uplink<JobQueryParams>('fetchJobs'),
  fetchJobDetail: uplink<IdPayload>('fetchJobDetail'),
  executeJob: uplink<IdPayload>('executeJob'),
  pauseJob: uplink<IdPayload>('pauseJob'),
  resumeJob: uplink<IdPayload>('resumeJob'),
  deleteJob: uplink<IdPayload>('deleteJob'),
  fetchCrewExecutions: uplink<NoPayload>('fetchCrewExecutions'),
  fetchCrewDetail: uplink<IdPayload>('fetchCrewDetail'),
  submitCrew: uplink<CrewSubmitRequest>('submitCrew'),
  abortCrew: uplink<IdPayload>('abortCrew'),
  deleteCrew: uplink<IdPayload>('deleteCrew'),
  fetchCrewConfigs: uplink<NoPayload>('fetchCrewConfigs'),
  fetchCrewConfigDetail: uplink<FilePathPayload>('fetchCrewConfigDetail'),
  saveCrewConfig: uplink<CrewConfigPayload>('saveCrewConfig'),
  openCrewConfigFile: uplink<FilePathPayload>('openCrewConfigFile'),
  fetchAgentConfig: uplink<IdPayload>('fetchAgentConfig'),
  updateAgentConfig: uplink<AgentConfigPayload>('updateAgentConfig'),
  fetchLLMProviders: uplink<NoPayload>('fetchLLMProviders'),
  fetchLLMModels: uplink<ProviderPayload>('fetchLLMModels'),
  fetchAvailableTools: uplink<NoPayload>('fetchAvailableTools'),
  fetchAvailableSkills: uplink<NoPayload>('fetchAvailableSkills'),
  fetchTurns: uplink<IdPayload>('fetchTurns'),
  searchMessages: uplink<SearchMessagesPayload>('searchMessages'),
  getSearchFilters: uplink<NoPayload>('getSearchFilters'),
  listFiles: uplink<FileQueryPayload>('listFiles'),
  startVoiceInput: uplink<NoPayload>('startVoiceInput'),
  stopVoiceInput: uplink<NoPayload>('stopVoiceInput'),
  checkVoiceInput: uplink<NoPayload>('checkVoiceInput'),
  getGeneralConfig: uplink<NoPayload>('getGeneralConfig'),
  saveGeneralConfig: uplink<GeneralConfig>('saveGeneralConfig'),
  getLLMConfig: uplink<NoPayload>('getLLMConfig'),
  saveLLMConfig: uplink<LLMWireConfig>('saveLLMConfig'),
  getToolPermissionConfig: uplink<NoPayload>('getToolPermissionConfig'),
  saveToolPermissionConfig: uplink<ToolPermissionConfig>('saveToolPermissionConfig'),
  getMcpConfig: uplink<NoPayload>('getMcpConfig'),
  saveMcpConfig: uplink<McpConfig>('saveMcpConfig'),
  setTheme: uplink<ThemePreferencePayload>(
    'setTheme',
    'persist the theme preference in the host config (broca.theme) so it survives Reload Window; answered by themeChanged broadcast',
  ),
} satisfies Readonly<Record<string, EventDefinition<unknown>>>

/** The 11 previously untyped literals found in chatWebView.ts / webview components. */
export const untypedLiteralChannels = {
  openChat: uplink<OpenChatPayload>(
    'openChat',
    'open a chat panel for a session (or a crew execution); `newPanel` opens it beside instead of switching',
    'broca-vscode/src/extension/chatWebView.ts:890,894',
  ),
  openCrewPanel: uplink<NoPayload>(
    'openCrewPanel',
    'open crew panel for the active session',
    'broca-vscode/src/extension/chatWebView.ts:890',
  ),
  refreshChat: uplink<NoPayload>(
    'refreshChat',
    'reload active chat view',
    'broca-vscode/src/extension/chatWebView.ts:926',
  ),
  confirmAction: uplink<ConfirmActionPayload>(
    'confirmAction',
    'show native confirmation before the named extension action',
    'broca-vscode/src/extension/chatWebView.ts:1015',
  ),
  viewDiff: uplink<ViewDiffPayload>(
    'viewDiff',
    'request file diff; answered by the fileDiffResult channel',
    'broca-vscode/src/extension/chatWebView.ts:1069',
  ),
  saveConfig: uplink<JsonPayload>(
    'saveConfig',
    'create-session panel config save; answered by saved/error channels',
    'broca-vscode/src/extension/chatWebView.ts:228',
  ),
  // `getProviders` / `getModels`：旧内联创建弹窗的 legacy 上行（已被共享 Vue 界面取代）。
  // 保留声明是为了已发版的 webview 包仍能被宿主回答；新代码走 REST op
  // `getLLMProviders` / `getLLMModels`（channel `fetchLLMProviders` / `fetchLLMModels`）。
  getProviders: uplink<NoPayload>(
    'getProviders',
    'legacy create-session panel provider list request; answered by providers channel',
    'broca-vscode/src/extension/chatWebView.ts:244,506',
  ),
  getModels: uplink<ProviderPayload>(
    'getModels',
    'legacy create-session panel model list request; answered by models channel',
    'broca-vscode/src/extension/chatWebView.ts:257,518',
  ),
  createSession: uplink<CreateSessionParams>(
    'createSession',
    'create-session panel submit; host creates the session, disposes the panel and reports failures on the error channel',
    'broca-vscode/src/extension/chatWebView.ts:530',
  ),
  cancel: uplink<NoPayload>('cancel', 'dismiss create-session panel', 'broca-vscode/src/extension/chatWebView.ts:545'),
  browseWorkspace: uplink<NoPayload>(
    'browseWorkspace',
    'native folder picker; answered by workspacePath channel',
    'broca-vscode/src/extension/chatWebView.ts:549',
  ),
} satisfies Readonly<Record<string, EventDefinition<unknown>>>

export const allChannelDefinitions: Readonly<Record<string, EventDefinition<unknown>>> = {
  ...extensionToWebViewChannels,
  ...webViewToExtensionChannels,
  ...untypedLiteralChannels,
}
