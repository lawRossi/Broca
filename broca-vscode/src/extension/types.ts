// Shared types between Extension Host and WebView.
//
// Task 1.2a 建立了「协议为唯一事实源」的方向，M-5 完成去重：所有协议已导出的领域
// 类型一律从 `@broca/protocol` re-export，本文件只保留
//   ① VS Code 独有的传输层类型（WebViewMessage / ExtensionToWebView / WebViewToExtension）；
//   ② 协议尚未收录、且与协议同名类型语义不同的少量类型（见文末「本文件保留的本地类型」）。
// 注意：`ExtensionToWebView` / `WebViewToExtension` 的 channel 字面量联合是两端契约，
// 必须与 `packages/protocol/src/operations/events.ts` 及 `chatWebView.ts` 逐字一致，
// 不得因去重而增删（`operations/registry.test.ts` 断言的 60/60 依赖它）。
import type { Message } from '@broca/protocol'

export type {
  // ---- message ----
  Message,
  MessageData,
  MessageRole,
  MessageType,
  RequestResolvedData,
  CrewEventData,
  MessageChangedFiles,
  MessageFileRef,
  MessageAskUserOption,
  MessageCommandResult,
  // ---- session ----
  Session,
  Agent,
  SessionQueryParams,
  CreateSessionParams,
  UpdateSessionParams,
  SessionsResponse,
  CreateSessionResponse,
  SessionStats,
  MessagesResponse,
  TurnSummaryData,
  TurnsResponse,
  RunnerInfo,
  RunnerStats,
  // ---- config ----
  LLMProvider,
  LLMModel,
  LLMModelMeta,
  LLMModelConfig,
  FilesApiConfig,
  LLMProviderConfig,
  LLMDefaultConfig,
  LLMConfig,
  LLMWireConfig,
  StorageConfig,
  SearchConfig,
  GeneralConfig,
  ExecutionConfig,
  ToolPermissionConfig,
  PermissionValue,
  McpServerConfig,
  McpConfig,
  McpTransport,
  // ---- crew (orchestration) ----
  OrchestratorType,
  ExecutionStatus,
  PhaseResult,
  CrewExecution,
  CrewConfig,
  CrewConfigFile,
  CrewConfigDetail,
  CrewListResponse,
  CrewSubmitRequest,
  CrewValidateRequest,
  CrewValidateResult,
  // ---- 其余协议领域类型（Task 相关，供扩展直接复用，避免再复制一份）----
  Task,
  TaskCreateRequest,
  TaskUpdateRequest,
  TaskQueryParams,
  TaskSearchParams,
  TaskDetail,
  TaskCommentsResponse,
  TaskChildrenResponse,
  TaskComment,
  ChildTask,
  CommentCreateRequest,
  TaskPriority,
  TaskStatus,
  Job,
  JobDetail,
  JobExecution,
  JobQueryParams,
  JobUpdateRequest,
  JobExecutionsResponse,
  JobsResponse,
  JobStatus,
  JobType,
  TriggerType,
  TriggerConfig,
  UserInfo,
  AuthResult,
  LoginForm,
} from '@broca/protocol'

// 协议同时提供这些运行时字面量常量（原本在本文件重复定义，M-5 去重）。
export { LOG_LEVELS, MCP_TRANSPORTS, PERMISSION_VALUES } from '@broca/protocol'

// ============================================================================
// 以下为本文件保留的本地类型：协议未收录（SearchParams / SearchMessagesResponse /
// CommandInfo / CommandsResponse / AgentConfig / WebView* 视图类型）。
// ============================================================================

// ---- Session turn 视图 ----
// TurnSummaryData / TurnsResponse 用协议版本。扩展宿主只做「取回 → 原样转发」，
// 不读 turn 字段（webview 侧映射用的是 `(t: any)`），因此协议版本的字段集
// （无 current_tool / reasoning_content / is_active / total_duration）不影响编译；
// 这同时消除了一份已漂移的本地副本。
// ---- 搜索 ----
/**
 * 消息搜索的可用过滤项（`GET /session/${sessionId}/messages/search/filters` 的响应，
 * 与 Web 端 `api/session.ts` 的 `{ tool_names: string[] }` 一致）。
 *
 * 历史上协议侧有个同名但语义不同的 `SearchFilters`（webview 下行 channel `searchFilters`
 * 的 `{ providers?, timeRanges? }` payload），因此按 M-5 的「语义确实不同 → 改名」口径
 * 叫 `MessageSearchFilters`。Phase 3 / Task 3.5 删掉那条无人消费的下行 channel（连带
 * `SearchFilters` payload 与宿主的 `getSearchFilters()` 透传方法）之后，重名已不存在；
 * 名字保留是因为它就是 REST 响应的本名，不需要再改名或 re-export。
 */
export interface MessageSearchFilters {
  tool_names: string[]
}

export interface SearchParams {
  keyword?: string
  message_type?: string
  sender_id?: string
  tool_name?: string
  order?: 'desc' | 'asc'
  skip?: number
  limit?: number
}

export interface SearchMessagesResponse {
  messages: Message[]
  total: number
  skip: number
  limit: number
}

// ---- 斜杠命令（协议未收录）----
export interface CommandInfo {
  name: string
  description: string
  type: string
  argument_hint: string
}

export interface CommandsResponse {
  commands: CommandInfo[]
}

// ---- VS Code 独有 ----

// WebView ↔ Extension Host communication protocol
export interface WebViewMessage {
  type: string
  /** 保持 `any`：`chatWebView.ts` 的 dispatch 直接把 payload 解构传参（不在本任务写面内）。 */
  payload?: any
}

// Agent Config（Extension Host 的 agent 配置响应，协议未收录）
export interface AgentConfig {
  agent_id: string
  agent_name: string
  agent_role: string
  config_id: string
  config_name: string
  config_content: Record<string, any>
  created_at?: string
}

// Extension → WebView messages
export interface ExtensionToWebView {
  type:
    | 'connected'
    | 'message'
    | 'historyLoaded'
    | 'runnerStatus'
    | 'session'
    | 'sessionCreated'
    | 'error'
    | 'config'
    | 'providers'
    | 'models'
    | 'saved'
    | 'agents'
    | 'runnerActionResult'
    | 'fileUploaded'
    | 'commands'
    | 'tasks'
    | 'taskDetail'
    | 'taskCreated'
    | 'taskUpdated'
    | 'taskDeleted'
    | 'taskCommentAdded'
    | 'jobs'
    | 'jobDetail'
    | 'jobExecuted'
    | 'jobPaused'
    | 'jobResumed'
    | 'jobDeleted'
    | 'crewExecutions'
    | 'crewDetail'
    | 'crewEvent'
    | 'crewConfigs'
    | 'crewConfigDetail'
    | 'agentConfig'
    | 'agentConfigSaved'
    | 'availableTools'
    | 'availableSkills'
    | 'turnsData'
    | 'fileDiffResult'
    | 'workspacePath'
    | 'refreshSession'
    | 'files'
    | 'asrEvent'
    | 'voiceInputStopped'
    | 'voiceInputSupported'
    | 'generalConfig'
    | 'generalConfigSaved'
    | 'generalConfigError'
    | 'llmConfig'
    | 'llmConfigSaved'
    | 'llmConfigError'
    | 'toolPermission'
    | 'toolPermissionSaved'
    | 'toolPermissionError'
    | 'mcpConfig'
    | 'mcpSaved'
    | 'mcpError'
    | 'themeChanged'
  /** 保持 `any`：webview 侧按消息类型解构 payload（类型在 `webview/src/**`，不在本任务写面内）。 */
  payload?: any
}

// WebView → Extension messages
export interface WebViewToExtension {
  type:
    | 'ready'
    | 'getConfig'
    | 'sendMessage'
    | 'loadHistory'
    | 'respondPermission'
    | 'respondAgentQuery'
    | 'redo'
    | 'abort'
    | 'undo'
    | 'uploadFile'
    | 'runnerAction'
    | 'fetchRunnerStatus'
    | 'getSession'
    | 'sessionChanged'
    | 'fetchAgents'
    | 'openFile'
    | 'fetchCommands'
    | 'fetchTasks'
    | 'fetchTaskDetail'
    | 'createTask'
    | 'updateTask'
    | 'deleteTask'
    | 'addTaskComment'
    | 'fetchJobs'
    | 'fetchJobDetail'
    | 'executeJob'
    | 'pauseJob'
    | 'resumeJob'
    | 'deleteJob'
    | 'fetchCrewExecutions'
    | 'fetchCrewDetail'
    | 'submitCrew'
    | 'abortCrew'
    | 'deleteCrew'
    | 'fetchCrewConfigs'
    | 'fetchCrewConfigDetail'
    | 'saveCrewConfig'
    | 'openCrewConfigFile'
    | 'fetchAgentConfig'
    | 'updateAgentConfig'
    | 'fetchLLMProviders'
    | 'fetchLLMModels'
    | 'fetchAvailableTools'
    | 'fetchAvailableSkills'
    | 'fetchTurns'
    | 'listFiles'
    | 'startVoiceInput'
    | 'stopVoiceInput'
    | 'checkVoiceInput'
    | 'getGeneralConfig'
    | 'saveGeneralConfig'
    | 'getLLMConfig'
    | 'saveLLMConfig'
    | 'getToolPermissionConfig'
    | 'saveToolPermissionConfig'
    | 'getMcpConfig'
    | 'saveMcpConfig'
    | 'setTheme'
  /** 保持 `any`：`chatWebView.ts` 的 dispatch 直接解构后传参（不在本任务写面内）。 */
  payload?: any
}

// ============================================================================
// 文末说明（R-C / 评审 M-5）
// ----------------------------------------------------------------------------
// 1. 已从 @broca/protocol re-export 的领域类型：session / message / config / crew /
//    task / job / user 共 60+ 个（见文件头部的 `export type { … }`），以及
//    `LOG_LEVELS` / `MCP_TRANSPORTS` / `PERMISSION_VALUES` 三个运行时常量。
// 2. 仍留在本文件的类型及原因：
//    - `MessageSearchFilters`：消息搜索筛选器 REST 响应的本名（协议侧那条同名 channel
//      payload 已在 Phase 3 / Task 3.5 随死链一起删除，见其注释）。
//    - `SearchParams` / `SearchMessagesResponse` / `CommandInfo` / `CommandsResponse` /
//      `AgentConfig`：协议尚未收录（协议里 `commands` 只有 `getCommands` 通道名，
//      没有命令元信息结构）。
//    - `WebViewMessage` / `ExtensionToWebView` / `WebViewToExtension`：VS Code 传输层
//      契约，协议用 `operations/events.ts` 的 `*Channels` 表表达同一契约（59/59 双向），
//      但这两端的 `type` 字面量联合仍由本文件维护，必须与之逐字一致。
// 3. `payload` 仍为 `any`：`chatWebView.ts`（约 40 处）与 webview 侧都直接解构 payload，
//    收窄为 `unknown` 会在这两处产生大量（且不在本任务写面内的）编译错误；收窄应随
//    逐 channel 的 typed envelope 一起做（计划 Task 1.3 的后续接线）。
// 4. `TurnSummaryData` / `TurnsResponse` 已改用协议版本（扩展宿主只转发、不读字段）。
