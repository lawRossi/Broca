// Task 1.2c — one-way notifications (no response, no request id).
// A signal may be delivered as a socket message_type or as a webview channel
// push; it never carries a `call` envelope and must not be awaited for a reply.

import type { Message, MessageType } from '../types/index.ts'
import {
  defineEvent,
  type BoundEvent,
  type EventDefinition,
  type ErrorPayload,
  type RefreshSessionPayload,
  type AsrEventPayload,
} from './events.ts'
import { crewSubscription } from './events.ts'

export type SignalDirection = 'socket→app' | 'extension→webview' | 'webview→extension'

export interface SignalDefinition<TPayload> extends EventDefinition<TPayload> {
  readonly kind: 'signal'
}

export function defineSignal<TPayload>(
  name: string,
  direction: SignalDirection,
  bindings: BoundEvent,
  semantics?: string,
): SignalDefinition<TPayload> {
  return { ...defineEvent<TPayload>(name, direction, bindings, semantics), kind: 'signal' }
}

/** MessageType values that are notifications rather than request/response pairs. */
export const SIGNAL_MESSAGE_TYPES = [
  'agent_system_message',
  'disconnect',
  'ping',
  'pong',
  'error',
  'agent_error',
  'system_message',
  'task_start',
  'task_complete',
  'task_error',
  'turn_start',
  'turn_end',
  'step_start',
  'step_end',
  'reasoning_content',
  'broadcast',
  'permission_response',
  'agent_request_response',
  'agent_notify',
  'agent_delegate',
  'user_answer',
  'request_resolved',
] as const satisfies readonly MessageType[]

export const socketSignals = Object.fromEntries(
  SIGNAL_MESSAGE_TYPES.map((name) => [
    name,
    defineSignal<Message>(name, 'socket→app', { socket: name, via: 'message_type' }),
  ]),
) as Record<(typeof SIGNAL_MESSAGE_TYPES)[number], SignalDefinition<Message>>

/** Crew events are one-way pushes on the isolated `crew:<session_id>` channel. */
export const crewEventSignal = defineSignal<unknown>(
  'crew_event',
  'socket→app',
  {
    socket: 'system_message',
    via: 'message_type',
    subscription: crewSubscription('<session_id>'),
  },
  'isolated crew subscription; refcounted; only crew_event is forwarded to the crew panel',
)

/** Webview channel pushes that carry no response (as opposed to typed request/reply channels). */
export const webviewSignals = {
  connected: defineSignal<unknown>('connected', 'extension→webview', { channel: 'connected' }),
  error: defineSignal<ErrorPayload>('error', 'extension→webview', {
    channel: 'error',
  }),
  runnerStatus: defineSignal<unknown>('runnerStatus', 'extension→webview', {
    channel: 'runnerStatus',
  }),
  sessionStats: defineSignal<unknown>('sessionStats', 'extension→webview', {
    channel: 'sessionStats',
  }),
  crewEvent: defineSignal<unknown>('crewEvent', 'extension→webview', {
    channel: 'crewEvent',
  }),
  asrEvent: defineSignal<AsrEventPayload>('asrEvent', 'extension→webview', {
    channel: 'asrEvent',
  }),
  voiceInputStopped: defineSignal<null>('voiceInputStopped', 'extension→webview', {
    channel: 'voiceInputStopped',
  }),
  refreshSession: defineSignal<RefreshSessionPayload>('refreshSession', 'extension→webview', {
    channel: 'refreshSession',
  }),
  ready: defineSignal<null>('ready', 'webview→extension', { channel: 'ready' }),
  openCrewPanel: defineSignal<null>('openCrewPanel', 'webview→extension', {
    channel: 'openCrewPanel',
  }),
  refreshChat: defineSignal<null>('refreshChat', 'webview→extension', {
    channel: 'refreshChat',
  }),
  cancel: defineSignal<null>('cancel', 'webview→extension', { channel: 'cancel' }),
} satisfies Readonly<Record<string, SignalDefinition<unknown>>>

export const allSignalDefinitions: Readonly<Record<string, SignalDefinition<unknown>>> = {
  ...socketSignals,
  crew_event: crewEventSignal,
  ...webviewSignals,
}
