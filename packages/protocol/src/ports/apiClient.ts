import type { RestOpName, RestParams, RestResponse } from '../operations/rest.ts'

export interface CallOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  /**
   * 失败不要弹全局 toast —— 调用方自己把错误就地显示。
   *
   * 由传输层实现：Web `platform/apiClient.ts` 会把它落到 axios 的 `config.silent`
   * （`platform/http.ts` 据此跳过响应拦截器里的 toast）；VS Code webview 客户端
   * 走 passthrough，没有 toast 也没有这个字段，直接忽略。
   */
  readonly silent?: boolean
}

/** Every platform call goes through the typed operation table; no endpoint literals in apps. */
export interface ApiClient {
  call<N extends RestOpName>(name: N, params: RestParams<N>, options?: CallOptions): Promise<RestResponse<N>>
}
