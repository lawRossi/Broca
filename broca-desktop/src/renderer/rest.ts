/** 后端 REST 客户端（会话 / agent 查询）。响应信封：{ code, msg, data }，code=200 成功。 */

export interface SessionSummary {
  session_id: string
  description?: string
  runner_status?: string
  /** 会话工作目录（后端 model_dump 带出）；`#` 文件补全以此为 base。 */
  workspace?: string
}

export interface AgentSummary {
  agent_id: string
  name?: string
  role?: string
  agent_status?: string
  status?: string
  /** 最后一次 LLM 调用的上下文长度（token 数）；后端 Agent 表带出，可能为 null。 */
  last_context_length?: number | null
}

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '')
}

interface Envelope {
  code: number
  msg?: string
  data?: unknown
}

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface RawResponse {
  ok: boolean
  status: number
  body: string
  error?: string
}

/**
 * 取回原始响应。Electron 渲染进程里优先走主进程 IPC（主进程 fetch 无浏览器 CORS 限制，
 * 否则 app://bundle origin 会被后端 CORS 白名单拦成 Failed to fetch）；否则回退到渲染进程
 * global fetch（浏览器 / vitest 单测）。
 */
async function rawRequest(method: string, url: string, body?: unknown): Promise<RawResponse> {
  const api = (
    globalThis as {
      window?: {
        voiceApi?: {
          restGet?: (u: string) => Promise<RawResponse>
          restRequest?: (m: string, u: string, b?: unknown) => Promise<RawResponse>
        }
      }
    }
  ).window?.voiceApi
  const m = method.toUpperCase()
  if (api) {
    try {
      if (m === 'GET' && typeof api.restGet === 'function') return await api.restGet(url)
      if (typeof api.restRequest === 'function') return await api.restRequest(m, url, body)
    } catch (e) {
      throw new HttpError(0, `无法连接后端：${(e as Error).message}`)
    }
  }
  try {
    const init: RequestInit = { method: m }
    if (body !== undefined && body !== null && m !== 'GET' && m !== 'HEAD') {
      init.body = JSON.stringify(body)
      init.headers = { 'content-type': 'application/json' }
    }
    const res = await fetch(url, init)
    return { ok: res.ok, status: res.status, body: await res.text() }
  } catch (e) {
    throw new HttpError(0, `无法连接后端：${(e as Error).message}`)
  }
}

async function parseEnvelope(raw: RawResponse): Promise<Envelope> {
  if (raw.error) throw new HttpError(0, `无法连接后端：${raw.error}`)
  let body: Envelope | null = null
  try {
    body = JSON.parse(raw.body) as Envelope
  } catch {
    body = null
  }
  if (!raw.ok) {
    throw new HttpError(raw.status, body?.msg || `HTTP ${raw.status}`)
  }
  if (!body || typeof body.code !== 'number') {
    throw new HttpError(raw.status, '响应格式错误')
  }
  if (body.code !== 200) {
    throw new HttpError(body.code, body.msg || `业务错误 code=${body.code}`)
  }
  return body
}

async function getJson(url: string): Promise<Envelope> {
  return parseEnvelope(await rawRequest('GET', url))
}

async function requestJson(method: string, url: string, body?: unknown): Promise<Envelope> {
  return parseEnvelope(await rawRequest(method, url, body))
}

export interface SessionsPage {
  sessions: SessionSummary[]
  total: number
  skip: number
  limit: number
}

export async function fetchSessions(
  baseUrl: string,
  opts: { skip?: number; limit?: number; keyword?: string } = {},
): Promise<SessionsPage> {
  const skip = opts.skip ?? 0
  const limit = opts.limit ?? 20
  const url = new URL('/api/session/sessions', trimSlash(baseUrl))
  url.searchParams.set('skip', String(skip))
  url.searchParams.set('limit', String(limit))
  if (opts.keyword) url.searchParams.set('keyword', opts.keyword)
  const body = await getJson(url.toString())
  const data = (body.data ?? {}) as Partial<SessionsPage>
  return {
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    total: typeof data.total === 'number' ? data.total : 0,
    skip: typeof data.skip === 'number' ? data.skip : skip,
    limit: typeof data.limit === 'number' ? data.limit : limit,
  }
}

/** 会话无 agent 时后端返回 404 —— 视为空列表（G2/F11）。 */
export async function fetchAgents(baseUrl: string, sessionId: string): Promise<AgentSummary[]> {
  const url = `${trimSlash(baseUrl)}/api/session/${encodeURIComponent(sessionId)}/agents`
  try {
    const body = await getJson(url)
    return Array.isArray(body.data) ? (body.data as AgentSummary[]) : []
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return []
    throw e
  }
}

/** 启动（或重启）某会话的 Runner 进程（后端异步 starting，立即返回）。 */
export async function restartRunner(baseUrl: string, sessionId: string): Promise<void> {
  const url = `${trimSlash(baseUrl)}/api/session/${encodeURIComponent(sessionId)}/runner/restart`
  await requestJson('POST', url)
}

/** 停止某会话的 Runner 进程（后端异步 stopping，立即返回）。 */
export async function stopRunner(baseUrl: string, sessionId: string): Promise<void> {
  const url = `${trimSlash(baseUrl)}/api/session/${encodeURIComponent(sessionId)}/runner/stop`
  await requestJson('POST', url)
}

/** 删除会话（后端会先停 Runner，再删数据库记录并清理残留资源）。 */
export async function deleteSession(baseUrl: string, sessionId: string): Promise<void> {
  const url = `${trimSlash(baseUrl)}/api/session/${encodeURIComponent(sessionId)}`
  await requestJson('DELETE', url)
}

/** 创建会话的请求体（对齐后端 CreateSessionRequest / web 端 CreateSessionParams）。 */
export interface CreateSessionParams {
  description?: string
  workspace?: string
  provider?: string
  model?: string
  category?: string
}

export interface CreateSessionResult {
  session_id: string
  workspace?: string
  agent_id?: string
  description?: string
  provider?: string
  model?: string
}

/** 创建新会话（后端在独立进程中初始化 Agent 并后台启动 Runner）。 */
export async function createSession(
  baseUrl: string,
  params: CreateSessionParams,
): Promise<CreateSessionResult> {
  const url = `${trimSlash(baseUrl)}/api/session/sessions`
  const body = await requestJson('POST', url, params)
  return (body.data ?? {}) as CreateSessionResult
}

export interface LlmProvider {
  id: string
  name: string
}

export interface LlmModel {
  id: string
  name: string
}

/** 拉取可用的 LLM 提供商列表（来自后端 llm_config.json）。 */
export async function fetchLLMProviders(baseUrl: string): Promise<LlmProvider[]> {
  const url = `${trimSlash(baseUrl)}/api/config/llm/providers`
  const body = await getJson(url)
  return Array.isArray(body.data) ? (body.data as LlmProvider[]) : []
}

/** 拉取指定 LLM 提供商下的模型列表。 */
export async function fetchLLMModels(baseUrl: string, provider: string): Promise<LlmModel[]> {
  const url = `${trimSlash(baseUrl)}/api/config/llm/models/${encodeURIComponent(provider)}`
  const body = await getJson(url)
  return Array.isArray(body.data) ? (body.data as LlmModel[]) : []
}

export interface FileListEntry {
  name: string
  path: string
  is_dir: boolean
}

export interface FileListResult {
  current_path: string
  parent_path: string | null
  root_path?: string | null
  files: FileListEntry[]
}

/** 列出目录内容（工作目录选择器用；只取目录项）。不给 path 时后端回落到 cwd。 */
export async function listFiles(baseUrl: string, path?: string): Promise<FileListResult> {
  const url = new URL('/api/files', trimSlash(baseUrl))
  if (path) url.searchParams.set('path', path)
  const body = await getJson(url.toString())
  const data = (body.data ?? {}) as Partial<FileListResult>
  return {
    current_path: typeof data.current_path === 'string' ? data.current_path : path ?? '',
    parent_path: typeof data.parent_path === 'string' ? data.parent_path : null,
    root_path: typeof data.root_path === 'string' ? data.root_path : null,
    files: Array.isArray(data.files) ? (data.files as FileListEntry[]) : [],
  }
}

/** 取后端主目录（工作目录选择器的起浏览点）。后端返回 `{ home_dir }`。 */
export async function getHomeDirectory(baseUrl: string): Promise<string> {
  const url = `${trimSlash(baseUrl)}/api/files/home`
  const body = await getJson(url)
  const data = body.data as unknown
  if (typeof data === 'string') return data
  if (data && typeof data === 'object') {
    const obj = data as { home_dir?: unknown; path?: unknown }
    if (typeof obj.home_dir === 'string') return obj.home_dir
    if (typeof obj.path === 'string') return obj.path
  }
  return ''
}

// ---------- 输入框补全 / 文件上传 ----------

export interface CommandInfo {
  name: string
  description?: string
  short_description?: string
}

/** 拉取 `/` 命令列表（后端 get_commands）。 */
export async function fetchCommands(baseUrl: string): Promise<CommandInfo[]> {
  const url = `${trimSlash(baseUrl)}/api/commands`
  const body = await getJson(url)
  const data = body.data as { commands?: CommandInfo[] } | CommandInfo[] | undefined
  if (Array.isArray(data)) return data
  return data && Array.isArray(data.commands) ? data.commands : []
}

export interface FileCompletion {
  name: string
  path: string
  is_dir?: boolean
}

/** `#` 文件路径补全（base = 会话 workspace；prefix 为相对路径前缀）。 */
export async function completeFiles(
  baseUrl: string,
  opts: { base?: string; prefix?: string } = {},
): Promise<FileCompletion[]> {
  const url = new URL('/api/files/complete', trimSlash(baseUrl))
  if (opts.base) url.searchParams.set('base', opts.base)
  if (opts.prefix) url.searchParams.set('prefix', opts.prefix)
  const body = await getJson(url.toString())
  const data = body.data as { completions?: FileCompletion[] } | undefined
  return data && Array.isArray(data.completions) ? data.completions : []
}

export interface UploadedFileData {
  name: string
  url?: string
  path: string
  size?: number
  type?: string
  local_path?: string
  sha256?: string
  storage_key?: string
  upload_time?: string
}

/**
 * 上传单个文件（POST /api/files/upload，multipart）。
 * Electron 渲染进程里走主进程 IPC 代理（restUpload，绕开 CORS）；否则回退到浏览器 fetch。
 */
export async function uploadFile(baseUrl: string, file: File): Promise<UploadedFileData> {
  const url = `${trimSlash(baseUrl)}/api/files/upload`
  const api = (
    globalThis as {
      window?: {
        voiceApi?: {
          restUpload?: (
            url: string,
            name: string,
            contentType: string,
            bytes: Uint8Array,
          ) => Promise<RawResponse>
        }
      }
    }
  ).window?.voiceApi
  if (api && typeof api.restUpload === 'function') {
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch (e) {
      throw new HttpError(0, `读取文件失败：${(e as Error).message}`)
    }
    const raw = await api.restUpload(url, file.name, file.type || 'application/octet-stream', bytes)
    const body = await parseEnvelope(raw)
    return (body.data ?? {}) as UploadedFileData
  }
  try {
    const form = new FormData()
    form.append('file', file, file.name)
    const res = await fetch(url, { method: 'POST', body: form })
    const body = await parseEnvelope({ ok: res.ok, status: res.status, body: await res.text() })
    return (body.data ?? {}) as UploadedFileData
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(0, `无法连接后端：${(e as Error).message}`)
  }
}
