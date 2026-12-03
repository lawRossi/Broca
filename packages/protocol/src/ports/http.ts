/**
 * `platform.http` — 扩展"自己取自己的数据"的**唯一**出网端口。
 *
 * 为什么需要它：扩展此前只有 `platform.apiClient.call('<op>')` 一条出网通道，而 op 表是
 * 宿主所有的**封闭注册表**（`packages/protocol/src/operations/rest.ts`）。扩展要取一个
 * 自己的数据（会话统计 / 消息搜索 / 保存文件），就必须改这张共享表 —— 于是一条扩展私有
 * 接口会膨胀成 7 处改动（rest + events + signals + types + 两份清单 + 文档）。
 *
 * 目的地在设计上被钉死为**宿主后端 `/api`**：Web 是 `/api`（axios baseURL），VS Code 是
 * `${serverUrl}/api`（由宿主代为执行，Bearer 只存在于宿主侧）。这不是安全边界 ——
 * 扩展仍是同源同权限代码，端口对宿主 `/api` **全量开放**（含 `DELETE /session/{id}` 这类
 * 破坏性端点）。它是**一致性 + 可审计的约定**：两端语义只有一份实现，且裸网络会被
 * `pnpm verify:arch` 拦下。
 *
 * 本文件必须保持**零依赖纯函数 + 类型**：`verify-arch` 禁止 `packages/protocol` import
 * axios / vue，而"两端为什么不会语义漂移"的唯一支点是 `readHttpWireResult` 只有这样
 * 一份实现。
 */
import { ProtocolError } from './envelope.ts'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** The only allowed destinations, kept in one list so both adapters validate identically. */
export const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/**
 * 默认超时，也是**上限**。
 *
 * 上限刻意小于 VS Code 的信封超时 15s（`ports/envelope.ts` 的 `EnvelopeDispatcher.request`
 * 默认 `timeoutMs = 15000`）。若允许 `timeoutMs >= 15000`，慢请求会同时踩到"宿主的 HTTP
 * 超时"和"信封超时"两条计时器，错误码在 `HttpError` 与 `TIMEOUT` 之间随机 —— 那是不可测的
 * flake。夹到 12000 让 HTTP 超时**永远先触发**。
 */
export const HTTP_TIMEOUT_MS = 12000
export const HTTP_TIMEOUT_MIN_MS = 1000

/** Business code used for requests rejected before they ever hit the transport. */
export const HTTP_INVALID_REQUEST_CODE = 400

export type HttpQueryValue = string | number | boolean | null | undefined

/** Options accepted by the convenience helpers (method / path / body are the positional args). */
export type HttpOptions = Omit<HostHttpRequest, 'method' | 'path' | 'body'>

/**
 * 扩展提出的一个请求。
 *
 * `path` 是**相对宿主后端的路径**（`/session/s1/stats` → Web `GET /api/session/s1/stats`），
 * 不接受绝对 URL。非法形态（绝对 URL / `//evil` / 含 `..` 段 / 含 `#`）由
 * `normalizeHostHttpRequest` 统一拒绝，两端同一条规则、同一段文案。
 */
export interface HostHttpRequest {
  readonly method: HttpMethod
  /** 必须以 `/` 开头；`//` 开头、含 scheme、含 `..` 段、含 `#` 一律拒绝。 */
  readonly path: string
  readonly query?: Readonly<Record<string, HttpQueryValue>>
  readonly body?: unknown
  /** 默认 12000，夹取到 [1000, 12000]；上限的理由见 `HTTP_TIMEOUT_MS`。 */
  readonly timeoutMs?: number
  /**
   * 失败不弹全局 toast（Web 生效；VS Code 无 toast，字段忽略 —— 与 `CallOptions.silent`
   * 同一约定）。
   */
  readonly silent?: boolean
}

/** 校验 + 归一后的请求：`query` 已全部转成字符串，`timeoutMs` 已夹取。 */
export interface NormalizedHostHttpRequest {
  readonly method: HttpMethod
  readonly path: string
  readonly query: Readonly<Record<string, string>>
  readonly body: unknown
  readonly timeoutMs: number
  readonly silent: boolean
}

export interface HttpPort {
  request<T = unknown>(request: HostHttpRequest): Promise<T>
  get<T = unknown>(path: string, options?: HttpOptions): Promise<T>
  post<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  put<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  patch<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  delete<T = unknown>(path: string, options?: HttpOptions): Promise<T>
}

/**
 * 非 2xx、或信封 `code !== 200` 时抛出。
 *
 * - `code` = 业务码（后端信封的 `code`；没有信封时退化为传输层 status）
 * - `status` = 传输层状态（`0` 表示请求根本没到后端：网络不可达 / 超时 / 被拒绝）
 *
 * 两端**必须**返回逐字段相同的三元组，所以构造它的地方只有 `readHttpWireResult` 一处。
 */
export class HttpError extends Error {
  readonly code: number
  readonly status: number

  constructor(code: number, status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.code = code
    this.status = status
  }
}

/**
 * 两端共用的 wire 形状。
 *
 * VS Code 一侧宿主处理器**始终**返回成功信封，载荷是这个对象；Web 一侧适配器把 axios 的
 * 结果/错误也组装成同一个形状。于是"判定逻辑只有一份代码"，两端不可能不同。
 */
export interface HttpWireResult {
  /** 业务码（后端信封 `code`），缺失时取传输层 status。 */
  readonly code: number
  /** 传输层状态；请求没到后端时为 `0`。 */
  readonly status: number
  readonly message: string
  readonly data: unknown
}

/** wire → 数据 / 抛 `HttpError`。**两端唯一的判定点**。 */
export function readHttpWireResult<T = unknown>(wire: HttpWireResult): T {
  if (wire.status !== 0 && (wire.status < 200 || wire.status >= 300)) {
    throw new HttpError(wire.code, wire.status, wire.message)
  }
  if (wire.code !== 200) throw new HttpError(wire.code, wire.status, wire.message)
  return wire.data as T
}

/** `HTTP 500` 之类的确定性兜底文案：后端没给 `msg` 时两端仍必须给同一句。 */
export function httpStatusMessage(status: number): string {
  return status === 0 ? 'request failed before reaching the host' : `HTTP ${status}`
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * 后端响应（HTTP 状态 + 已解析 body）→ wire。
 *
 * 后端信封是 `{code, msg, data}` 且**允许 HTTP 200 + `code !== 200`**
 * （`broca-web/backend/app/schemas/schemas.py`），所以裸状态码不足以判定成功 —— 这正是
 * `code` 必须单独带回来的原因。
 */
export function httpWireFromEnvelope(status: number, body: unknown): HttpWireResult {
  const envelope = asRecord(body)
  const rawCode = envelope?.code
  const ok = status >= 200 && status < 300
  const hasCode = typeof rawCode === 'number'
  const code = hasCode ? rawCode : ok ? 200 : status
  const fallback = code === 200 ? httpStatusMessage(status) : `HTTP ${code}`
  const rawMessage = envelope?.msg ?? envelope?.message
  return {
    code,
    status,
    message: rawMessage === undefined || rawMessage === null ? fallback : String(rawMessage),
    // 有信封时数据在 `data`；没有信封（例如网关的 502 HTML）时 body 本身就是载荷。
    data: hasCode ? envelope?.data : body,
  }
}

/** 传输层没有拿到任何 HTTP 响应（网络不可达 / 超时 / 被 CORS 拦下）。 */
export function httpWireFromTransportFailure(message: string): HttpWireResult {
  return { code: 0, status: 0, message, data: undefined }
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/

function invalid(message: string, path: unknown): ProtocolError {
  // 文案里带上 path，便于门禁/日志定位；两端来自同一个函数 → 逐字相同。
  return new ProtocolError('VALIDATION_ERROR', `invalid http request: ${message} (path=${String(path)})`)
}

function normalizePath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) throw invalid('path must be a non-empty string', raw)
  // scheme 先判：`https://x` 也会命中 "must start with /"，但"含 scheme"是更准确的原因。
  if (SCHEME.test(raw)) throw invalid('path must not contain a scheme', raw)
  if (!raw.startsWith('/')) throw invalid('path must start with "/"', raw)
  if (raw.startsWith('//')) throw invalid('path must not start with "//"', raw)
  if (raw.includes('#')) throw invalid('path must not contain a fragment', raw)
  if (raw.split('/').includes('..')) throw invalid('path must not contain a ".." segment', raw)
  return raw
}

function normalizeMethod(raw: unknown): HttpMethod {
  if (typeof raw !== 'string') throw invalid('method must be a string', raw)
  const method = raw.toUpperCase()
  if (!(HTTP_METHODS as readonly string[]).includes(method)) {
    throw invalid(`unsupported method "${raw}"`, raw)
  }
  return method as HttpMethod
}

function normalizeTimeout(raw: unknown): number {
  if (raw === undefined || raw === null) return HTTP_TIMEOUT_MS
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw invalid(`timeoutMs must be a finite number, got ${String(raw)}`, raw)
  }
  return Math.min(HTTP_TIMEOUT_MS, Math.max(HTTP_TIMEOUT_MIN_MS, Math.round(raw)))
}

function normalizeQuery(raw: unknown): Readonly<Record<string, string>> {
  if (raw === undefined || raw === null) return {}
  const source = asRecord(raw)
  if (!source) throw invalid('query must be a plain object', raw)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    // `null` / `undefined` 表示"这个过滤器没选"—— 丢掉而不是发 `?k=null`。
    if (value === undefined || value === null) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value)
      continue
    }
    throw invalid(`query["${key}"] must be a string, number or boolean`, value)
  }
  return out
}

/**
 * 两端的**同一个**校验入口：Web 适配器发请求前调它，VS Code 宿主处理器收到通道参数后调它。
 *
 * 抛 `ProtocolError('VALIDATION_ERROR')`（而不是 `HttpError`），因为 VS Code 侧契约就是
 * "宿主对非法请求返回 `VALIDATION_ERROR` 且不调用 `api.client.request`"。两端适配器再把
 * 同一个 message 映射成 `HttpError(400, 0, message)`。
 */
export function normalizeHostHttpRequest(input: unknown): NormalizedHostHttpRequest {
  const source = asRecord(input)
  if (!source) throw invalid('request must be a plain object', input)
  const method = normalizeMethod(source.method)
  const path = normalizePath(source.path)
  const query = normalizeQuery(source.query)
  const timeoutMs = normalizeTimeout(source.timeoutMs)
  if (source.silent !== undefined && typeof source.silent !== 'boolean') {
    throw invalid('silent must be a boolean', source.silent)
  }
  return {
    method,
    path,
    query,
    body: source.body,
    timeoutMs,
    silent: source.silent === true,
  }
}

/** 校验失败统一映射成 `HttpError`（两端适配器共用这一句，保证三元组一致）。 */
export function httpInvalidRequestError(error: unknown): HttpError {
  const message = error instanceof Error ? error.message : String(error)
  return new HttpError(HTTP_INVALID_REQUEST_CODE, 0, message)
}

/** 便捷方法：把 `get('/x', {query})` 之类的调用折成统一的 `HostHttpRequest`。 */
export function hostHttpRequest(
  method: HttpMethod,
  path: string,
  body?: unknown,
  options?: HttpOptions,
): HostHttpRequest {
  return { ...options, method, path, body }
}
