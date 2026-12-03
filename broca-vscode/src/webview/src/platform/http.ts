/**
 * VS Code webview 侧的 `platform.http`（扩展"自己取自己的数据"的唯一出网端口）。
 *
 * 为什么不能像 Web 那样直接 `fetch`：webview 里**没有网络身份** —— Bearer 只存在于
 * extension host（`extension/api.ts` 的 axios 实例）里。所以这里只做一件事：把
 * `HostHttpRequest` 上行给宿主的 `httpRequest` 通道（`extension/bridge.ts::
 * handleHttpRequest`），宿主用自己的 axios 执行，并把结果**统一装成 `HttpWireResult`** 带回来。
 *
 * 判定逻辑两端只有一份：`readHttpWireResult`（`@broca/protocol`）。本适配器只负责把
 * messenger 的四种结局翻译成 `HttpError`：
 *
 *   · 通道成功 + wire            → `readHttpWireResult(wire)`（业务码/传输码都在 wire 里）
 *   · 宿主回 `VALIDATION_ERROR`  → `httpInvalidRequestError`（与 Web 逐字段相同的三元组）
 *   · 宿主回 `UNKNOWN_OP`        → 旧宿主没这个通道，文案必须点明"宿主版本过旧"
 *   · messenger 直接 reject      → `TIMEOUT` / `CANCELLED`：没有业务码可用 → `HttpError(0,0,msg)`
 *
 * 校验（`normalizeHostHttpRequest`）在**发出去之前**跑：非法 path 一个字节都不上行，且
 * 抛出的 message 与 Web 端逐字相同（两端共用同一个纯函数）。
 */
import {
  HttpError,
  hostHttpRequest,
  httpInvalidRequestError,
  normalizeHostHttpRequest,
  readHttpWireResult,
  webViewToExtensionChannels,
  type HostHttpRequest,
  type HttpMethod,
  type HttpOptions,
  type HttpPort,
  type HttpWireResult,
  type NormalizedHostHttpRequest,
  type ResponseEnvelope,
} from '@broca/protocol'
import { getMessenger, type Messenger } from './messenger'

/**
 * 宿主没有 `httpRequest` 通道（旧版扩展宿主 / 只装了新 webview）时的文案。
 *
 * 必须是"可操作"的一句：这种情况用户唯一能做的是升级扩展，而不是重试。
 */
export const STALE_HOST_HTTP_MESSAGE = '宿主版本过旧，未提供 httpRequest 通道，请升级 Broca 扩展后重试'

/** 通道名取自协议表 —— 手写 `'httpRequest'` 会与 `webViewToExtensionChannels` 漂移。 */
export const HTTP_REQUEST_CHANNEL = webViewToExtensionChannels.httpRequest.name

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createHttpPort(messenger: Messenger = getMessenger()): HttpPort {
  /** 校验 → 上行 → 判定。三步顺序固定（校验失败绝不发请求）。 */
  async function request<T>(input: HostHttpRequest): Promise<T> {
    let normalized: NormalizedHostHttpRequest
    try {
      normalized = normalizeHostHttpRequest(input)
    } catch (error) {
      // 与 Web 适配器同一个映射：`HttpError(400, 0, 'invalid http request: …')`。
      throw httpInvalidRequestError(error)
    }

    let response: ResponseEnvelope
    try {
      response = await messenger.call(HTTP_REQUEST_CHANNEL, normalized)
    } catch (error) {
      // 信封层的 deadline / cancel：没有 HTTP 状态可读 → 传输层失败（status 0）。
      // 报错原文带超时时长，直接透出比另造一句更有用。
      throw new HttpError(0, 0, messageOf(error))
    }

    if (!response.ok) {
      const { code, message } = response.error
      if (code === 'VALIDATION_ERROR') {
        // 宿主和 Web 端跑的是同一个 `normalizeHostHttpRequest` → message 逐字相同。
        throw httpInvalidRequestError(new Error(message))
      }
      if (code === 'UNKNOWN_OP') throw new HttpError(0, 0, STALE_HOST_HTTP_MESSAGE)
      // 其他宿主级错误（HOST_ERROR 等）：没有业务码，退化成传输层失败。
      throw new HttpError(0, 0, message)
    }

    return readHttpWireResult<T>(response.data as HttpWireResult)
  }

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
