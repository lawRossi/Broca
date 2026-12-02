// Canonical REST operation registry. Generated from broca-web/frontend/src/api/*.ts (Task 1.2b).
import type {
  Agent,
  CrewConfigFile,
  CreateSessionParams,
  CreateSessionResponse,
  CrewConfigDetail,
  CrewExecution,
  CrewListResponse,
  CrewSubmitRequest,
  CrewValidateRequest,
  CrewValidateResult,
  ExtensionConfigDocument,
  ExtensionConfigUpdateRequest,
  ExtensionConfigUpdateResult,
  ExtensionListResponse,
  ExtensionToggleRequest,
  ExtensionToggleResult,
  GeneralConfig,
  JobDetail,
  JobQueryParams,
  JobUpdateRequest,
  JobExecutionsResponse,
  JobsResponse,
  LLMModel,
  LLMProvider,
  LLMWireConfig,
  LoginForm,
  McpConfig,
  MessagesResponse,
  RunnerInfo,
  RunnerStats,
  Session,
  SessionQueryParams,
  SessionsResponse,
  SessionStats,
  TaskCreateRequest,
  TaskDetail,
  TaskChildrenResponse,
  TaskCommentsResponse,
  TaskQueryParams,
  TaskSearchParams,
  TaskUpdateRequest,
  TasksResponse,
  CommentCreateRequest,
  TurnsResponse,
  UpdateSessionParams,
  Task,
  TaskComment,
  UserInfo,
  AuthResult,
  ToolPermissionConfig,
} from '../types/index.ts'
import { webViewToExtensionChannels } from './events.ts'
import { ProtocolError } from '../ports/envelope.ts'

/**
 * Declares that a REST op is also served by a VS Code webview channel
 * (`webViewToExtensionChannels`). The name is compile-time checked as a key of
 * that table; `rest.test.ts` additionally asserts the value exists at runtime.
 */
const webViewChannel = (name: keyof typeof webViewToExtensionChannels): string =>
  webViewToExtensionChannels[name].bindings.channel ?? name

export interface RestBindings {
  readonly http: true
  /** Named webview↔host channel (declared in events.ts). */
  readonly channel?: string
  /** No named channel: webview sends the op name and host resolves it as a REST op. */
  readonly passthrough?: true
  /** Web-only op (auth/user bootstrap); no webview uplink by design. */
  readonly httpOnly?: true
}

export interface RestDescriptor {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  readonly path: string
  readonly silent: boolean
  readonly bindings: RestBindings
}

export const restOperations = {
  getSessions: { method: 'GET', path: '/session/sessions', silent: false, bindings: { http: true, passthrough: true } },
  getSession: {
    method: 'GET',
    path: '/session/${sessionId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getSession') },
  },
  getSessionAgents: {
    method: 'GET',
    path: '/session/${sessionId}/agents',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchAgents') },
  },
  getSessionMessages: {
    method: 'GET',
    path: '/session/${sessionId}/messages',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  searchSessionMessages: {
    method: 'GET',
    path: '/session/${sessionId}/messages/search',
    silent: false,
    bindings: { http: true, channel: webViewChannel('searchMessages') },
  },
  getSearchFilters: {
    method: 'GET',
    path: '/session/${sessionId}/messages/search/filters',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getSearchFilters') },
  },
  createSession: {
    method: 'POST',
    path: '/session/sessions',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  updateSession: {
    method: 'PUT',
    path: '/session/${sessionId}',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  deleteSession: {
    method: 'DELETE',
    path: '/session/${sessionId}',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  deleteSessions: {
    method: 'DELETE',
    path: '/session/sessions',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  getSessionStats: {
    method: 'GET',
    path: '/session/${sessionId}/stats',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchSessionStats') },
  },
  getSessionTurns: {
    method: 'GET',
    path: '/session/${sessionId}/turns',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchTurns') },
  },
  getFileDiff: {
    method: 'GET',
    path: '/session/${sessionId}/turns/${turnId}/file-diff',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  getRunners: { method: 'GET', path: '/session/runners', silent: false, bindings: { http: true, passthrough: true } },
  getRunnerStats: {
    method: 'GET',
    path: '/session/runners/stats',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  getRunnerStatus: {
    method: 'GET',
    path: '/session/${sessionId}/runner/status',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchRunnerStatus') },
  },
  restartRunner: {
    method: 'POST',
    path: '/session/${sessionId}/runner/restart',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  stopRunner: {
    method: 'POST',
    path: '/session/${sessionId}/runner/stop',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  submit: {
    method: 'POST',
    path: '/crews',
    silent: false,
    bindings: { http: true, channel: webViewChannel('submitCrew') },
  },
  validate: { method: 'POST', path: '/crews/validate', silent: false, bindings: { http: true, passthrough: true } },
  list: {
    method: 'GET',
    path: '/crews',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchCrewExecutions') },
  },
  getDetail: {
    method: 'GET',
    path: '/crews/${executionId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchCrewDetail') },
  },
  abort: {
    method: 'POST',
    path: '/crews/${executionId}/abort',
    silent: false,
    bindings: { http: true, channel: webViewChannel('abortCrew') },
  },
  delete: {
    method: 'DELETE',
    path: '/crews/${executionId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('deleteCrew') },
  },
  listConfigs: {
    method: 'GET',
    path: '/crews/configs',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchCrewConfigs') },
  },
  getConfigDetail: {
    method: 'GET',
    path: '/crews/configs/${encodeURIComponent(filename)}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchCrewConfigDetail') },
  },
  saveConfig: {
    method: 'PUT',
    path: '/crews/configs/${encodeURIComponent(filename)}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('saveCrewConfig') },
  },
  getLLMProviders: {
    method: 'GET',
    path: '/config/llm/providers',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchLLMProviders') },
  },
  getLLMModels: {
    method: 'GET',
    path: '/config/llm/models/${provider}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchLLMModels') },
  },
  getLLMConfig: {
    method: 'GET',
    path: '/config/llm',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getLLMConfig') },
  },
  saveLLMConfig: {
    method: 'PUT',
    path: '/config/llm',
    silent: false,
    bindings: { http: true, channel: webViewChannel('saveLLMConfig') },
  },
  getGeneralConfig: {
    method: 'GET',
    path: '/config/general',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getGeneralConfig') },
  },
  saveGeneralConfig: {
    method: 'PUT',
    path: '/config/general',
    silent: false,
    bindings: { http: true, channel: webViewChannel('saveGeneralConfig') },
  },
  getToolPermissionConfig: {
    method: 'GET',
    path: '/config/tool-permission',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getToolPermissionConfig') },
  },
  saveToolPermissionConfig: {
    method: 'PUT',
    path: '/config/tool-permission',
    silent: false,
    bindings: { http: true, channel: webViewChannel('saveToolPermissionConfig') },
  },
  getMcpConfig: {
    method: 'GET',
    path: '/config/mcp',
    silent: false,
    bindings: { http: true, channel: webViewChannel('getMcpConfig') },
  },
  saveMcpConfig: {
    method: 'PUT',
    path: '/config/mcp',
    silent: false,
    bindings: { http: true, channel: webViewChannel('saveMcpConfig') },
  },
  getAgentConfig: {
    method: 'GET',
    path: '/session/${sessionId}/agents/${agentId}/config',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchAgentConfig') },
  },
  updateAgentStatus: {
    method: 'PUT',
    path: '/session/${sessionId}/agents/${agentId}/status',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  updateAgentConfig: {
    method: 'PUT',
    path: '/session/${sessionId}/agents/${agentId}/config',
    silent: false,
    bindings: { http: true, channel: webViewChannel('updateAgentConfig') },
  },
  getAgentConfigs: {
    method: 'GET',
    path: '/agent/configs',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  getCommands: {
    method: 'GET',
    path: '/commands',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchCommands') },
  },
  getCommand: { method: 'GET', path: '/commands/${name}', silent: false, bindings: { http: true, passthrough: true } },
  uploadFile: {
    method: 'POST',
    path: '/files/upload',
    silent: false,
    bindings: { http: true, channel: webViewChannel('uploadFile') },
  },
  listFiles: {
    method: 'GET',
    path: '/files',
    silent: false,
    bindings: { http: true, channel: webViewChannel('listFiles') },
  },
  completeFiles: { method: 'GET', path: '/files/complete', silent: false, bindings: { http: true, passthrough: true } },
  getFileInfo: { method: 'GET', path: '/files/info', silent: false, bindings: { http: true, passthrough: true } },
  previewFile: { method: 'GET', path: '/files/preview', silent: false, bindings: { http: true, passthrough: true } },
  getHomeDirectory: { method: 'GET', path: '/files/home', silent: false, bindings: { http: true, passthrough: true } },
  getJobs: {
    method: 'GET',
    path: '/job/jobs',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchJobs') },
  },
  getJobDetail: {
    method: 'GET',
    path: '/job/${jobId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchJobDetail') },
  },
  getJobExecutions: {
    method: 'GET',
    path: '/job/${jobId}/executions',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  executeJobNow: {
    method: 'POST',
    path: '/job/${jobId}/execute',
    silent: false,
    bindings: { http: true, channel: webViewChannel('executeJob') },
  },
  updateJob: { method: 'PUT', path: '/job/${jobId}', silent: false, bindings: { http: true, passthrough: true } },
  deleteJob: {
    method: 'DELETE',
    path: '/job/${jobId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('deleteJob') },
  },
  pauseJob: {
    method: 'POST',
    path: '/job/${jobId}/pause',
    silent: false,
    bindings: { http: true, channel: webViewChannel('pauseJob') },
  },
  resumeJob: {
    method: 'POST',
    path: '/job/${jobId}/resume',
    silent: false,
    bindings: { http: true, channel: webViewChannel('resumeJob') },
  },
  getTasks: {
    method: 'GET',
    path: '/task/tasks',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchTasks') },
  },
  getTaskDetail: {
    method: 'GET',
    path: '/task/${taskId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('fetchTaskDetail') },
  },
  createTask: {
    method: 'POST',
    path: '/task/',
    silent: false,
    bindings: { http: true, channel: webViewChannel('createTask') },
  },
  updateTask: {
    method: 'PUT',
    path: '/task/${taskId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('updateTask') },
  },
  deleteTask: {
    method: 'DELETE',
    path: '/task/${taskId}',
    silent: false,
    bindings: { http: true, channel: webViewChannel('deleteTask') },
  },
  getTaskComments: {
    method: 'GET',
    path: '/task/${taskId}/comments',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  addTaskComment: {
    method: 'POST',
    path: '/task/${taskId}/comments',
    silent: false,
    bindings: { http: true, channel: webViewChannel('addTaskComment') },
  },
  getTaskChildren: {
    method: 'GET',
    path: '/task/${taskId}/children',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  searchTasks: { method: 'GET', path: '/task/search', silent: false, bindings: { http: true, passthrough: true } },
  login: { method: 'POST', path: '/auth/login', silent: false, bindings: { http: true, httpOnly: true } },
  getUserInfo: { method: 'GET', path: '/user/info', silent: false, bindings: { http: true, httpOnly: true } },
  addUserInfo: { method: 'POST', path: '/user/add_info', silent: false, bindings: { http: true, httpOnly: true } },
  localLogin: { method: 'POST', path: '/auth/local-login', silent: false, bindings: { http: true, httpOnly: true } },
  // `/files/edit` 把路径放在 query（`PUT /files/edit?path=…` + body `{content}`）。PUT 没有
  // 「非 body 参数」的传输通道，路径必须写进本表，否则 `path` 会被当成 body 字段而丢失
  // （后端 422）。这曾是「编辑能力回退」之外的一处暗坑：op 存在但从来没人调过。
  editFile: {
    method: 'PUT',
    path: '/files/edit?path=${encodeURIComponent(path)}',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  // Phase 3 / Task 3.4 补齐：Web 端 api/agent.ts 实际调用、但 1.2b 首批登记遗漏的
  // 两个「只读列表」端点（此前仅在 rest.test.ts 的 KNOWN_UNREGISTERED 白名单中）。
  getAvailableTools: { method: 'GET', path: '/tools', silent: false, bindings: { http: true, passthrough: true } },
  getAvailableSkills: { method: 'GET', path: '/skills', silent: false, bindings: { http: true, passthrough: true } },
  // Phase 2 / Task 2.2 — 扩展管理面（不属于任何扩展，永远注册）。
  // 两个 op 都是 passthrough：VS Code webview 发 op 名，宿主用 buildRestRequest
  // 从本表自动转 HTTP，宿主侧不需要任何额外代码。
  listExtensions: { method: 'GET', path: '/extensions', silent: false, bindings: { http: true, passthrough: true } },
  setExtensionEnabled: {
    method: 'PUT',
    path: '/extensions/${extensionId}',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  // 扩展配置文件的原文读写（设置页的 JSON 编辑器）。路径占位符必须叫
  // `extensionId`：VS Code 宿主用 `buildRestRequest` 把同名字段填进路径、其余字段
  // 进 body，名字不一致会把 extensionId 当 body 字段、路径变空 → 404。
  getExtensionConfig: {
    method: 'GET',
    path: '/extensions/${extensionId}/config',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
  saveExtensionConfig: {
    method: 'PUT',
    path: '/extensions/${extensionId}/config',
    silent: false,
    bindings: { http: true, passthrough: true },
  },
} as const satisfies Record<string, RestDescriptor>

export type RestOpName = keyof typeof restOperations

/** Bindings read through the descriptor interface (not the literal `as const` view). */
export function restOpBindings(op: RestOpName): RestBindings {
  // 运行时可能收到协议表之外的 op 名（如外部构造的 envelope），此时上游访问
  // `.bindings` 会抛 TypeError，错误类型不稳定且上层难归类。统一抛 ProtocolError
  // （R3 整改 O-2），与 ports 层的 UNKNOWN_OP 语义一致。
  const descriptor = restOperations[op]
  if (!descriptor) {
    throw new ProtocolError('UNKNOWN_OP', `Unknown REST op: ${String(op)}`)
  }
  return descriptor.bindings as RestBindings
}

/**
 * The name a webview sends in an envelope for a REST op:
 * named channel when declared, otherwise the op name itself (host passthrough).
 * Returns `undefined` only for web-only ops (auth bootstrap).
 */
export function restUplinkName(op: RestOpName): string | undefined {
  const bindings = restOpBindings(op)
  return bindings.channel ?? (bindings.passthrough ? op : undefined)
}

/** All REST op names the VS Code host may receive, derived solely from this table. */
export const restUplinkNames: readonly string[] = (Object.keys(restOperations) as RestOpName[])
  .filter((op) => restUplinkName(op) !== undefined)
  .map((op) => restUplinkName(op) as string)

export function isWebOnlyRestOp(op: RestOpName): boolean {
  return restOpBindings(op).httpOnly === true
}

export interface RestParamsMap {
  getSessions: SessionQueryParams
  getSession: { session_id: string }
  getSessionAgents: { session_id: string }
  getSessionMessages: { session_id: string; skip?: number; limit?: number }
  /**
   * Same server-side filters the `main`-branch Web dialog sends: keyword +
   * message_type / sender_id / tool_name, newest-or-oldest ordering, and
   * skip/limit pagination. Extra keys become the GET query string on both hosts.
   */
  searchSessionMessages: {
    session_id: string
    keyword?: string
    message_type?: string
    sender_id?: string
    tool_name?: string
    order?: 'asc' | 'desc'
    skip?: number
    limit?: number
  }
  getSearchFilters: { session_id: string }
  createSession: CreateSessionParams
  updateSession: UpdateSessionParams & { session_id: string }
  deleteSession: { session_id: string }
  deleteSessions: { session_ids: string[] }
  getSessionStats: { session_id: string }
  getSessionTurns: { session_id: string; skip?: number; limit?: number }
  getFileDiff: { session_id: string; turn_id: string; path: string }
  getRunners: undefined
  getRunnerStats: undefined
  getRunnerStatus: { session_id: string }
  restartRunner: { session_id: string }
  stopRunner: { session_id: string }
  submit: CrewSubmitRequest
  validate: CrewValidateRequest
  list: { workspace?: string; status?: string }
  getDetail: { execution_id: string }
  abort: { execution_id: string }
  delete: { execution_id: string }
  listConfigs: { workspace: string }
  getConfigDetail: { filename: string; workspace?: string }
  saveConfig: { filename: string; content: string; workspace?: string }
  getLLMProviders: undefined
  getLLMModels: { provider: string }
  getLLMConfig: undefined
  saveLLMConfig: { config: LLMWireConfig }
  getGeneralConfig: undefined
  saveGeneralConfig: { config: GeneralConfig }
  getToolPermissionConfig: undefined
  saveToolPermissionConfig: { config: ToolPermissionConfig }
  getMcpConfig: undefined
  saveMcpConfig: { config: McpConfig }
  getAgentConfig: { session_id: string; agent_id: string }
  updateAgentStatus: { session_id: string; agent_id: string; status: string }
  updateAgentConfig: { session_id: string; agent_id: string; config_content: Record<string, unknown> }
  getAgentConfigs: undefined
  getCommands: undefined
  getCommand: { name: string }
  /** multipart 上传：api 侧传 FormData（协议 types/ 无 DOM 类型，故以自由记录表达） */
  uploadFile: Record<string, unknown>
  /**
   * `path` 缺省 / `'.'` 表示「没指定具体目录」：带 `session_id` 时后端回落到该会话的
   * workspace（文件浏览页从聊天页 📂 进来要落在项目目录上），否则回落到后端进程 cwd。
   */
  listFiles: { path?: string; session_id?: string }
  completeFiles: { base?: string; prefix?: string }
  getFileInfo: { path: string; session_id?: string }
  /**
   * `session_id` 只做**会话工作区边界**：带了就要求 `path` 落在该会话 workspace 内（403 越界），
   * 不带则与改造前一致（消息附件预览走的就是这条不带会话的路径）。
   */
  previewFile: { path: string; encoding?: 'text' | 'base64'; session_id?: string }
  getHomeDirectory: undefined
  getJobs: JobQueryParams
  getJobDetail: { job_id: string }
  getJobExecutions: { job_id: string; skip?: number; limit?: number }
  executeJobNow: { job_id: string }
  updateJob: JobUpdateRequest & { job_id: string }
  deleteJob: { job_id: string }
  pauseJob: { job_id: string }
  resumeJob: { job_id: string }
  getTasks: TaskQueryParams
  getTaskDetail: { task_id: string }
  createTask: TaskCreateRequest
  updateTask: TaskUpdateRequest & { task_id: string }
  deleteTask: { task_id: string }
  getTaskComments: { task_id: string }
  addTaskComment: CommentCreateRequest & { task_id: string }
  getTaskChildren: { task_id: string }
  searchTasks: TaskSearchParams
  login: LoginForm
  getUserInfo: undefined
  addUserInfo: UserInfo
  localLogin: undefined
  editFile: { content: string; path: string; session_id?: string }
  getAvailableTools: undefined
  getAvailableSkills: undefined
  listExtensions: undefined
  setExtensionEnabled: { extensionId: string } & ExtensionToggleRequest
  getExtensionConfig: { extensionId: string }
  saveExtensionConfig: { extensionId: string } & ExtensionConfigUpdateRequest
}

/**
 * Files / Commands / Agent config 的响应形状：来源 `broca-web/frontend/src/api/{files,commands,agent}.ts`。
 * 协议 `types/` 尚未收录这些结构（评审 M-2），先以本模块私有接口登记，避免 `unknown` 静默弱化；
 * 收敛到 `types/` 后可整体删除（对外不可见，不影响协议 API）。
 */
interface FileEntry {
  name: string
  path: string
  is_dir: boolean
  size?: number
  modified_time: number
  permissions: string
  readable: boolean
}

interface FileListResponse {
  current_path: string
  parent_path?: string
  /** 浏览边界（带 `session_id` 时为会话 workspace）：面包屑据此裁掉边界以上的祖先目录。 */
  root_path?: string | null
  files: FileEntry[]
  total: number
}

interface FileCompleteEntry {
  name: string
  path: string
  is_dir: boolean
}

interface FileCompleteResponse {
  base: string
  prefix: string
  completions: FileCompleteEntry[]
  total: number
  truncated?: boolean
}

interface FileInfoResponse extends FileEntry {
  created_time: number
  accessed_time: number
  writable: boolean
  executable: boolean
  inode: number
  device: number
  hard_links: number
  uid: number
  gid: number
}

interface FilePreviewResponse {
  path: string
  size: number
  preview?: string
  /** `encoding=base64` 时的二进制内容（前端拼 `data:<mime>;base64,…`）。 */
  content_base64?: string
  /** 后端按扩展名猜出的 MIME（老版本后端不返回，前端可回退到扩展名判断）。 */
  mime_type?: string
  message?: string
  truncated: boolean
  total_lines?: number
}

interface FileEditResponse {
  path: string
  size: number
  modified_time: number
  backup_created: boolean
  backup_path?: string
}

interface UploadResponse {
  name: string
  url: string
  path: string
  local_path: string
  size: number
  type: string
  sha256: string
}

interface CommandInfoResponse {
  name: string
  description: string
  short_description: string
  type: string
  argument_hint: string
}

interface CommandsResponse {
  commands: CommandInfoResponse[]
}

interface AgentConfigResponse {
  config_id: string
  agent_name: string
  agent_role: string
  config_content: {
    name: string
    role: string
    llm_config_name?: string
    tools?: string[]
    workspace?: string
    [key: string]: unknown
  }
  created_at: string
  updated_at: string
}

export interface RestResponseMap {
  getSessions: SessionsResponse
  getSession: Session
  getSessionAgents: Agent[]
  getSessionMessages: MessagesResponse
  searchSessionMessages: MessagesResponse
  getSearchFilters: { tool_names: string[] }
  createSession: CreateSessionResponse
  updateSession: Session
  deleteSession: void
  deleteSessions: void
  getSessionStats: SessionStats
  getSessionTurns: TurnsResponse
  getFileDiff: { diff: string; file_path: string }
  getRunners: RunnerInfo[]
  getRunnerStats: RunnerStats
  getRunnerStatus: RunnerInfo
  restartRunner: { session_id: string; pid: number; status: string }
  stopRunner: void
  submit: CrewExecution
  validate: CrewValidateResult
  list: CrewListResponse
  getDetail: CrewExecution
  abort: { execution_id: string }
  delete: { execution_id: string }
  listConfigs: { configs: CrewConfigFile[] }
  getConfigDetail: CrewConfigDetail
  saveConfig: CrewConfigFile
  getLLMProviders: LLMProvider[]
  getLLMModels: LLMModel[]
  getLLMConfig: LLMWireConfig
  saveLLMConfig: void
  getGeneralConfig: GeneralConfig
  saveGeneralConfig: void
  getToolPermissionConfig: ToolPermissionConfig
  saveToolPermissionConfig: void
  getMcpConfig: McpConfig
  saveMcpConfig: void
  getAgentConfig: AgentConfigResponse
  updateAgentStatus: void
  updateAgentConfig: AgentConfigResponse
  getAgentConfigs: AgentConfigResponse[]
  getCommands: CommandsResponse
  getCommand: CommandInfoResponse
  uploadFile: UploadResponse
  listFiles: FileListResponse
  completeFiles: FileCompleteResponse
  getFileInfo: FileInfoResponse
  previewFile: FilePreviewResponse
  getHomeDirectory: { home_dir: string }
  getJobs: JobsResponse
  getJobDetail: JobDetail
  getJobExecutions: JobExecutionsResponse
  executeJobNow: void
  updateJob: void
  deleteJob: void
  pauseJob: void
  resumeJob: void
  getTasks: TasksResponse
  getTaskDetail: TaskDetail
  createTask: { task: Task }
  updateTask: void
  deleteTask: void
  getTaskComments: TaskCommentsResponse
  addTaskComment: { comment: TaskComment }
  getTaskChildren: TaskChildrenResponse
  searchTasks: TasksResponse
  login: AuthResult
  getUserInfo: UserInfo
  addUserInfo: UserInfo
  localLogin: AuthResult
  editFile: FileEditResponse
  getAvailableTools: { tools: string[] }
  getAvailableSkills: { skills: string[] }
  listExtensions: ExtensionListResponse
  setExtensionEnabled: ExtensionToggleResult
  getExtensionConfig: ExtensionConfigDocument
  saveExtensionConfig: ExtensionConfigUpdateResult
}

/**
 * WebSocket 端点路径（非 REST op，无 request.* 调用点）。供 Web 平台 hostBridge
 * 以协议单一事实源拼装 ws/wss URL，避免应用写入面出现 `/asr/stream` 字面量。
 */
export const ASR_STREAM_PATH = '/asr/stream'

export type RestParams<N extends RestOpName> = RestParamsMap[N]
export type RestResponse<N extends RestOpName> = RestResponseMap[N]
export type Assert<T extends true> = T
export type AllOpsMapped = Assert<RestOpName extends keyof RestParamsMap & keyof RestResponseMap ? true : false>
export type NoExtraOps = Assert<
  Exclude<keyof RestParamsMap | keyof RestResponseMap, RestOpName> extends never ? true : false
>
