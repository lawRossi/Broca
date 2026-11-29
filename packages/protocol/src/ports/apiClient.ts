import type { RestOpName, RestParams, RestResponse } from '../operations/rest.ts'

export interface CallOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

/** Every platform call goes through the typed operation table; no endpoint literals in apps. */
export interface ApiClient {
  call<N extends RestOpName>(name: N, params: RestParams<N>, options?: CallOptions): Promise<RestResponse<N>>
}
