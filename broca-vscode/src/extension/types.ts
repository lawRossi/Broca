// Shared types between Extension Host and WebView.
//
// Task 1.2a 建立了「协议为唯一事实源」的方向，M-5 完成去重：所有协议已导出的领域
// 类型一律从 `@broca/protocol` re-export，本文件只保留
//   ① VS Code 独有的下行传输层契约（`ExtensionToWebView`）；
//   ② 协议尚未收录、且与协议同名类型语义不同的少量类型（`CommandInfo` / `AgentConfig`）。
//
// 死代码清理（本次）：删掉了 60 个零引用的协议 re-export、3 个零引用的运行时常量
// re-export（`LOG_LEVELS` / `MCP_TRANSPORTS` / `PERMISSION_VALUES`），以及 6 个零引用的
// 本地 interface（`MessageSearchFilters` / `SearchParams` / `SearchMessagesResponse` /
// `CommandsResponse` / `WebViewMessage` / `WebViewToExtension`）。
// 现在下面这 19 个 re-export **每一个都有真实 import 方**（`api.ts` / `socket.ts` /
// `sessionLanding.ts` / `activation.ts`）—— 加新的之前请先确认有人用：每多一条无人消费
// 的 re-export，就多一份「看起来是契约、其实没人校验」的漂移面。需要协议类型时直接从
// `@broca/protocol` import 即可。
//
// 注意：`ExtensionToWebView` 的 channel 字面量联合是两端契约，必须与
// `packages/protocol/src/operations/events.ts` 的 `extensionToWebViewChannels` 逐字一致
// （`operations/registry.test.ts` 断言的 60/60 依赖协议侧那张表，不依赖本文件）。
export type {
  // ---- message ----
  Message,
  // ---- session ----
  Session,
  Agent,
  CreateSessionParams,
  UpdateSessionParams,
  SessionsResponse,
  CreateSessionResponse,
  MessagesResponse,
  TurnsResponse,
  RunnerInfo,
  // ---- config ----
  LLMProvider,
  LLMModel,
  LLMConfig,
  GeneralConfig,
  ToolPermissionConfig,
  McpConfig,
  // ---- crew (orchestration) ----
  CrewExecution,
  CrewConfigFile,
  CrewConfigDetail,
} from '@broca/protocol'

// ============================================================================
// 以下为本文件保留的本地类型：协议未收录。
// ============================================================================

// ---- 斜杠命令（协议未收录：协议里 `commands` 只有 `getCommands` 通道名，
//      没有命令元信息结构）----
export interface CommandInfo {
  name: string
  description: string
  type: string
  argument_hint: string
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

// ---- VS Code 独有 ----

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

// ============================================================================
// 文末说明
// ----------------------------------------------------------------------------
// 1. `payload` 仍为 `any`：`chatWebView.ts`（约 40 处）与 webview 侧都直接解构 payload，
//    收窄为 `unknown` 会在这两处产生大量（且不在本任务写面内的）编译错误；收窄应随
//    逐 channel 的 typed envelope 一起做。
// 2. 上行（WebView → Extension）的 channel 契约**只**由协议侧
//    `webViewToExtensionChannels` 维护 —— 本文件不再保留一份零引用的镜像联合，
//    避免与协议表漂移。
// 3. `TurnSummaryData` / `TurnsResponse` 用协议版本（扩展宿主只转发、不读字段）。
// ============================================================================
