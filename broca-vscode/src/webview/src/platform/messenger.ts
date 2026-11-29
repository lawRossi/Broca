/**
 * Task 3.5b — webview ↔ Extension Host envelope messenger.
 *
 * Uses the JSON envelope contract from @broca/protocol (Task 3.5a bridge).
 * request-id correlation replaces the old `pendingMap` keyed by responseType,
 * which caused concurrent same-type requests to cross-talk.
 */
import {
  EnvelopeDispatcher,
  extensionToWebViewChannels,
  nextRequestId,
  requestEnvelope,
  type Envelope,
  type PushEnvelope,
  type RequestEnvelope,
  type ResponseEnvelope,
} from '@broca/protocol'
import { getVSCodeAPI, onMessage } from './vscodeApi'

type PushHandler = (envelope: PushEnvelope) => void

/** All downlink names, derived from the single protocol table (no hand-maintained list). */
const DOWNLINK_NAMES: ReadonlySet<string> = new Set(Object.keys(extensionToWebViewChannels))

export interface Messenger {
  /** Send a call request and await the correlated response. */
  call(name: string, params: unknown): Promise<ResponseEnvelope>
  /** Emit a legacy `{ type, payload }` message for the existing dispatch switch. */
  postLegacy(type: string, payload?: unknown): void
  /** Subscribe to downlink push envelopes (event/signal). */
  onPush(handler: PushHandler): () => void
  /** Subscribe to legacy `{ type, payload }` downlink messages. */
  onLegacy(handler: (message: { type: string; payload?: unknown }) => void): () => void
}

export function createMessenger(timeoutMs = 15000): Messenger {
  const dispatcher = new EnvelopeDispatcher()
  const api = getVSCodeAPI()
  const pushHandlers = new Set<PushHandler>()
  const legacyHandlers = new Set<(message: { type: string; payload?: unknown }) => void>()

  onMessage((data: unknown) => {
    if (!data || typeof data !== 'object') return
    const envelope = data as Partial<Envelope> & { type?: string; payload?: unknown }
    if (envelope.kind === 'call' && 'ok' in envelope) {
      dispatcher.settle(envelope.id as string, envelope as ResponseEnvelope)
      return
    }
    if (envelope.kind === 'event' || envelope.kind === 'signal') {
      for (const handler of pushHandlers) handler(envelope as PushEnvelope)
      return
    }
    // Legacy message: adapt `{ type, payload }` to a push envelope for the bridge,
    // and notify legacy listeners (existing webview dispatch during Phase 3).
    if (typeof envelope.type === 'string') {
      const message = { type: envelope.type, payload: envelope.payload }
      for (const handler of legacyHandlers) handler(message)
      if (DOWNLINK_NAMES.has(message.type)) {
        const push: PushEnvelope = {
          id: nextRequestId('push'),
          kind: 'event',
          name: message.type,
          payload: message.payload ?? null,
        }
        for (const handler of pushHandlers) handler(push)
      }
    }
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
    postLegacy(type, payload) {
      api.postMessage({ type, payload })
    },
    onPush(handler) {
      pushHandlers.add(handler)
      return () => pushHandlers.delete(handler)
    },
    onLegacy(handler) {
      legacyHandlers.add(handler)
      return () => legacyHandlers.delete(handler)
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
