/**
 * webview ↔ Extension Host envelope messenger.
 *
 * One IPC channel (`acquireVsCodeApi().postMessage`) and one wire format:
 * `{ id, kind, name, params|data|payload }` from @broca/protocol. Request ids
 * replace the old `pendingMap` keyed by responseType, which cross-talked on
 * concurrent same-type calls.
 */
import {
  EnvelopeDispatcher,
  nextRequestId,
  requestEnvelope,
  type Envelope,
  type PushEnvelope,
  type RequestEnvelope,
  type ResponseEnvelope,
} from '@broca/protocol'
import { getVSCodeAPI, onMessage } from './vscodeApi'

type PushHandler = (envelope: PushEnvelope) => void
type DownlinkHandler = (payload: unknown) => void

export interface Messenger {
  /** Send a call request and await the correlated response. */
  call(name: string, params: unknown): Promise<ResponseEnvelope>
  /** Fire-and-forget call: same envelope wire format, no pending request. */
  notify(name: string, params: unknown): void
  /** Subscribe to downlink pushes by channel name. */
  onDownlink(name: string, handler: DownlinkHandler): () => void
  /** Subscribe to every push envelope (event/signal). */
  onPush(handler: PushHandler): () => void
}

export function createMessenger(timeoutMs = 15000): Messenger {
  const dispatcher = new EnvelopeDispatcher()
  const api = getVSCodeAPI()
  const pushHandlers = new Set<PushHandler>()
  const downlinkHandlers = new Map<string, Set<DownlinkHandler>>()

  onMessage((data: unknown) => {
    if (!data || typeof data !== 'object') return
    const envelope = data as Envelope
    if (envelope.kind === 'call') {
      if ('ok' in envelope) dispatcher.settle(envelope.id, envelope as ResponseEnvelope)
      return
    }
    for (const handler of pushHandlers) handler(envelope)
    const handlers = downlinkHandlers.get(envelope.name)
    if (handlers) for (const handler of handlers) handler(envelope.payload)
  })

  return {
    async call(name, params) {
      const request: RequestEnvelope = requestEnvelope(nextRequestId(), name, params)
      return await dispatcher.request(
        request,
        async (envelope) => {
          api.postMessage(envelope)
          return await new Promise<ResponseEnvelope>(() => {
            /* resolved by dispatcher.settle() when the host responds */
          })
        },
        timeoutMs,
      )
    },
    notify(name, params) {
      api.postMessage(requestEnvelope(nextRequestId(), name, params))
    },
    onDownlink(name, handler) {
      let handlers = downlinkHandlers.get(name)
      if (!handlers) {
        handlers = new Set()
        downlinkHandlers.set(name, handlers)
      }
      handlers.add(handler)
      return () => {
        handlers!.delete(handler)
        if (handlers!.size === 0) downlinkHandlers.delete(name)
      }
    },
    onPush(handler) {
      pushHandlers.add(handler)
      return () => pushHandlers.delete(handler)
    },
  }
}

/** Singleton messenger for the current single-webview adapters. */
let instance: Messenger | undefined
export function getMessenger(): Messenger {
  if (!instance) instance = createMessenger()
  return instance
}
export function resetMessengerForTests(): void {
  instance = undefined
}
