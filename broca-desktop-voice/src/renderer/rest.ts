/** 后端 REST 客户端（会话 / agent 查询）。响应信封：{ code, msg, data }，code=200 成功。 */

export interface SessionSummary {
  session_id: string
  description?: string
  runner_status?: string
}

export interface AgentSummary {
  agent_id: string
  name?: string
  role?: string
  agent_status?: string
  status?: string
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
