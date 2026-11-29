/**
 * Task 3.5b — webview ApiClient over the envelope messenger.
 * All calls go through the typed protocol operation table; no channel literals
 * that aren't already declared in @broca/protocol.
 */
import type { ApiClient, CallOptions, RestOpName, RestParams, RestResponse } from '@broca/protocol'
import { isWebOnlyRestOp, ProtocolError, restUplinkName } from '@broca/protocol'
import { getMessenger, type Messenger } from './messenger'

/**
 * Resolve the uplink name for an op from the protocol table: named channel when
 * declared, otherwise the op name itself (host HTTP passthrough). Web-only ops
 * (auth bootstrap) have no webview uplink.
 */
export function uplinkChannelFor(op: RestOpName): string | undefined {
  return restUplinkName(op)
}

export function createApiClient(messenger: Messenger = getMessenger()): ApiClient {
  return {
    async call<N extends RestOpName>(name: N, params: RestParams<N>, options?: CallOptions): Promise<RestResponse<N>> {
      void options
      const channel = uplinkChannelFor(name)
      if (!channel) {
        if (isWebOnlyRestOp(name)) {
          throw new ProtocolError('UNKNOWN_OP', `REST op ${name} is web-only (auth bootstrap)`)
        }
        throw new ProtocolError('UNKNOWN_OP', `REST op ${name} has no webview uplink`)
      }
      const response = await messenger.call(channel, params)
      if (response.ok) return response.data as RestResponse<N>
      throw new ProtocolError(response.error.code, response.error.message)
    },
  }
}
