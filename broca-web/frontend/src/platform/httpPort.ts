/**
 * Web 适配器：`platform.http`（扩展"自己取自己的数据"的唯一出网端口）。
 *
 * 为什么是"复用 `http` 实例 + 信封开关"，而不是新开一个 axios：Bearer 注入、401 的
 * 「清 token + 跳登录」、session-expired 的静默窗口全都已经在这条链上（`./http.ts`）。
 * 重写一遍必然三处语义漂移，而**扩展代码两端同一份**，漂移会直接变成"Web 能用、VS Code
 * 不行"。
 *
 * 判定逻辑只有一处：`readHttpWireResult`（`@broca/protocol`）。本文件只负责把 axios 的
 * 三种结局翻译成同一个 `HttpWireResult`：
 *
 *   · 拿到 HTTP 响应（2xx 且带信封）      → `httpWireFromEnvelope(status, body)`
 *   · 拿到 HTTP 响应但 axios 判为失败(4xx/5xx) → `httpWireFromEnvelope(status, data)`
 *   · 根本没拿到响应（网络 / 超时 / CORS）  → `httpWireFromTransportFailure(message)`
 *
 * 401 是唯一的例外：它必须继续走 `http.ts` 既有链路（清 token + 跳登录），所以
 * `ProtocolError('UNAUTHORIZED')` 直接映射成 `HttpError(401, 401, msg)` —— 不绕
 * `readHttpWireResult`，因为状态码里没有业务码可读。
 */
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { toast } from '@broca/ui'
import {
  HttpError,
  ProtocolError,
  hostHttpRequest,
  httpInvalidRequestError,
  httpWireFromEnvelope,
  httpWireFromTransportFailure,
  normalizeHostHttpRequest,
  readHttpWireResult,
  type HostHttpRequest,
  type HttpMethod,
  type HttpOptions,
  type HttpPort,
  type HttpWireResult,
  type NormalizedHostHttpRequest,
} from '@broca/protocol'
import { http } from './http'

/** axios 错误里我们真正在意的两处（有 `response` 就说明传输层通了）。 */
interface AxiosLikeError {
  readonly message?: unknown
  readonly response?: { readonly status?: unknown; readonly data?: unknown }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 发一个已经校验过的请求，返回 wire（**永不 resolve 数据**：数据由 `readHttpWireResult` 取）。
 *
 * 为什么 toast 在这里：`http.ts` 在 `envelope` 模式下故意不解包也不 toast —— 业务码
 * （`code != 200`）只有拿到整信封才看得见，而 axios 认为那是成功。所以"业务失败要不要
 * 打扰用户"由端口按 `silent` 决定。传输层失败（4xx/5xx/网络）仍由 `http.ts` 的错误拦截器
 * 按既有文案 toast，这里**不重复弹**。
 */
async function sendWire(request: NormalizedHostHttpRequest): Promise<HttpWireResult> {
  try {
    const response = (await http.request({
      url: request.path,
      method: request.method,
      params: request.query,
      data: request.body,
      timeout: request.timeoutMs,
      silent: request.silent,
      envelope: true,
    } as InternalAxiosRequestConfig)) as unknown as AxiosResponse
    const wire = httpWireFromEnvelope(response.status ?? 200, response.data)
    if (wire.code !== 200 && !request.silent) toast.error(wire.message)
    return wire
  } catch (error) {
    // 401 / 登录失效：保留 `http.ts` 的既有语义（清凭证 + 跳登录），只翻译错误形状。
    if (error instanceof ProtocolError) {
      if (error.code === 'UNAUTHORIZED') throw new HttpError(401, 401, error.message)
      // 其它协议错误（理论上不会到这里）当作传输层失败，别把它们伪装成业务码。
      return httpWireFromTransportFailure(error.message)
    }
    const failure = error as AxiosLikeError
    const status = failure?.response?.status
    if (typeof status === 'number') {
      // 传输层通了：后端信封里的业务码（可能仍是 `code != status`）必须原样带回。
      return httpWireFromEnvelope(status, failure.response?.data)
    }
    // 网络不可达 / 客户端超时：`status: 0`（两端同一条映射）。
    return httpWireFromTransportFailure(messageOf(error))
  }
}

/** 校验 → 发送 → 判定。三步顺序固定：非法 path 必须先被拒（一个字节都不许发出去）。 */
async function request<T>(input: HostHttpRequest): Promise<T> {
  let normalized: NormalizedHostHttpRequest
  try {
    normalized = normalizeHostHttpRequest(input)
  } catch (error) {
    // 与 `normalizeHostHttpRequest` 的两端同一条规则：`HttpError(400, 0, …)`。
    throw httpInvalidRequestError(error)
  }
  return readHttpWireResult<T>(await sendWire(normalized))
}

/**
 * Web 侧 `HttpPort`。方法语义与 `@broca/protocol` 的 `HttpPort` 一一对应，全部折成
 * 同一个 `request()`，保证判定与 toast 只有一份实现。
 */
export function createWebHttpPort(): HttpPort {
  const call = <T>(method: HttpMethod, path: string, body: unknown, options?: HttpOptions): Promise<T> =>
    request<T>(hostHttpRequest(method, path, body, options))

  return {
    request,
    get: (path, options) => call('GET', path, undefined, options),
    post: (path, body, options) => call('POST', path, body, options),
    put: (path, body, options) => call('PUT', path, body, options),
    patch: (path, body, options) => call('PATCH', path, body, options),
    delete: (path, options) => call('DELETE', path, undefined, options),
  }
}

/** 进程内单例（与 `webStorage` / `webFeedback` 同约定：端口实例无状态）。 */
export const webHttpPort: HttpPort = createWebHttpPort()
