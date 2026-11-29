/**
 * Task 3.5a / R1.2 — VS Code Extension Host bridge + panel message router.
 *
 * Single envelope-routing entry point for every webview channel + socket event.
 * Platform-agnostic (no `vscode` import): the host wires the real `api.ts` client
 * (and `chatWebView.ts` panel overrides) through `createHostMessageRouter`, which
 * keeps the bridge testable under plain `node --test` (no Electron / no real ports).
 *
 * Contract boundary with Task 3.5b is the JSON envelope from `@broca/protocol`:
 *   webview → host : RequestEnvelope  { id, kind:'call', name, params }
 *   host → webview : ResponseEnvelope { id, kind:'call', ok, data | error }
 *                  | PushEnvelope      { id, kind:'event'|'signal', name, payload }
 *
 * Critical #1: before this change the webview already sent envelopes but
 * the host still dispatched on `message.type`, so task/job/search/session calls hit
 * the 15s timeout. `createHostMessageRouter().handleMessage()` is now the first call
 * in all four `onDidReceiveMessage` entries; legacy `{ type, payload }` messages are
 * reported back as `'legacy'` and keep the existing switch (two explicit paths).
 */
import {
  EnvelopeDispatcher,
  ProtocolError,
  defineEvent,
  errorEnvelope,
  nextRequestId,
  requestEnvelope,
  successEnvelope,
  serializeError,
  allChannelDefinitions,
  allSignalDefinitions,
  crewSubscription,
  extensionToWebViewChannels,
  requestResolvedEvent,
  restOpBindings,
  restOperations,
  restUplinkName,
  restUplinkNames,
  webViewToExtensionChannels,
  type Envelope,
  type PushEnvelope,
  type RequestEnvelope,
  type ResponseEnvelope,
  type RestOpName,
} from '@broca/protocol'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface BridgeContext {
  /** Session this message belongs to; used for `crew:<session_id>` isolation. */
  readonly sessionId?: string
}

export type CallHandler = (name: string, params: unknown, ctx: BridgeContext) => Promise<unknown> | unknown

export interface BridgeOptions {
  /** Deliver a response/push envelope to the webview panel. */
  readonly post: (envelope: Envelope) => void
  /** Resolve a `call` name to its implementation (api.ts / socket.ts / capability). */
  readonly callHandler: CallHandler
  readonly timeoutMs?: number
}

export interface ChannelHandlerInfo {
  readonly name: string
  readonly direction: string
  readonly transport: 'channel' | 'socket'
  readonly subscription?: string
  readonly bound: boolean
}

// ---------------------------------------------------------------------------
// Name resolution — every op/channel from the single protocol table
// ---------------------------------------------------------------------------

/** Channel-bound REST ops (op name → channel name), derived from the protocol table. */
const REST_CHANNEL_OPS = new Map<string, string>()
for (const name of Object.keys(restOperations) as RestOpName[]) {
  const channel = restOpBindings(name).channel
  if (channel) REST_CHANNEL_OPS.set(name, channel)
}

/** Lookup set for O(1) registration checks (rebuilt only once at module load). */
const INCOMING_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(webViewToExtensionChannels),
  ...restUplinkNames,
  ...Object.entries(allChannelDefinitions)
    .filter(([, definition]) => definition.direction === 'webview→extension')
    .map(([name]) => name),
])

/** All names the host may receive, derived solely from the protocol tables. */
export const incomingChannelNames: readonly string[] = [...INCOMING_NAMES]

/**
 * REST op name → op, for ops that declare a named channel binding. The op name
 * itself stays a legal envelope name (alias of the bound channel), which is how
 * `getTasks`/`getJobs` style calls from the webview keep working.
 */
const CHANNEL_BOUND_OPS: ReadonlySet<string> = new Set(REST_CHANNEL_OPS.keys())

/** All names the host may push to the webview. */
export const outgoingChannelNames: readonly string[] = Object.keys(extensionToWebViewChannels)

/**
 * Resolve a name to its channel definition. Throws a structured `UNKNOWN_OP`
 * error for names absent from the single protocol table.
 */
export function resolveChannel(name: string) {
  const definition = allChannelDefinitions[name]
  if (definition) return definition
  const binding = REST_CHANNEL_OPS.get(name)
  if (binding) return allChannelDefinitions[binding]
  const restOp = name as RestOpName
  if (Object.prototype.hasOwnProperty.call(restOperations, restOp) && restOpBindings(restOp).passthrough) {
    // Host HTTP passthrough: the op name itself is the envelope name.
    return defineEvent(name, 'webview→extension', { channel: name }, 'REST op host passthrough')
  }
  const signal = allSignalDefinitions[name]
  if (signal) return signal
  throw new ProtocolError('UNKNOWN_OP', `unknown channel/op: ${name}`)
}

/** Is `name` a legal incoming message name? (used by the unregistered-literal guard) */
export function isRegisteredIncomingName(name: string): boolean {
  return INCOMING_NAMES.has(name)
}

/**
 * Can the host answer a `call` envelope with this name?
 *
 * Canonical incoming names (channels + passthrough op names) plus the op-name
 * alias of channel-bound REST ops (`getTasks` → channel `fetchTasks`). Keeping the
 * alias here means the host never silently drops a well-formed REST op call.
 */
export function isHostHandleableName(name: string): boolean {
  return INCOMING_NAMES.has(name) || CHANNEL_BOUND_OPS.has(name)
}

/**
 * Enumerate expected host handlers for the AC "every channel-bound op has a handler".
 * This reports the full declared set from the protocol table so tests can assert
 * parity without scanning source text.
 */
export function declaredChannelHandlers(): readonly ChannelHandlerInfo[] {
  const infos: ChannelHandlerInfo[] = []
  for (const [name, definition] of Object.entries(allChannelDefinitions)) {
    const bindings = definition.bindings as { channel?: string; socket?: string; subscription?: string }
    const transport = bindings.channel ? 'channel' : 'socket'
    const bound =
      transport === 'channel'
        ? incomingChannelNames.includes(name) || outgoingChannelNames.includes(name)
        : Boolean(bindings.socket)
    infos.push({
      name,
      direction: definition.direction,
      transport,
      subscription: bindings.subscription,
      bound,
    })
  }
  return infos
}

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

export class ChannelBridge {
  private readonly dispatcher = new EnvelopeDispatcher()
  private readonly timeoutMs: number
  private readonly post: BridgeOptions['post']
  private readonly callHandler: CallHandler
  /** id → transport resolver for host-initiated calls awaiting webview response. */
  private readonly awaiting = new Map<string, (response: ResponseEnvelope) => void>()
  /** name → { count, unsubscribe }; refcounted (`crew:<session_id>` isolated). */
  private readonly subscriptions = new Map<string, { count: number; unsubscribe: () => void }>()

  constructor(options: BridgeOptions) {
    this.post = options.post
    this.callHandler = options.callHandler
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  get pendingCount(): number {
    return this.dispatcher.size
  }

  /** Build a request envelope; the host sends it to the webview via `post`. */
  createRequest(name: string, params: unknown): RequestEnvelope {
    resolveChannel(name)
    return requestEnvelope(nextRequestId(), name, params)
  }

  /**
   * Send a call request and await its correlated response. Correlation, timeout,
   * cancellation and concurrent-id isolation are owned by `EnvelopeDispatcher`.
   */
  request(name: string, params: unknown, ctx: BridgeContext = {}): Promise<ResponseEnvelope> {
    void ctx
    const request = this.createRequest(name, params)
    const promise = this.dispatcher.request(
      request,
      async (envelope) =>
        await new Promise<ResponseEnvelope>((resolve) => {
          this.awaiting.set(envelope.id, resolve)
          this.post(envelope)
        }),
      this.timeoutMs,
    )
    // Cleanup waiter without creating an unhandled derived rejection: the caller
    // consumes `promise` itself; the finally-chain swallows its own copy.
    void promise.finally(() => this.awaiting.delete(request.id)).catch(() => undefined)
    return promise
  }

  /**
   * Handle an incoming JSON envelope. Legacy `{ type, payload }` messages are
   * adapted to envelopes by the caller (`chatWebView.ts`) so the existing switch
   * can be migrated incrementally in Phase 4.
   */
  async handleIncoming(message: Envelope, ctx: BridgeContext = {}): Promise<void> {
    if (message.kind === 'call') {
      if ('ok' in message) {
        // response — resolve the matching transport waiter (unknown id ignored)
        const resolve = this.awaiting.get(message.id)
        if (resolve) resolve(message)
        return
      }
      await this.handleCall(message, ctx)
      return
    }
    // event / signal push from the webview (rare; still validate the name)
    resolveChannel(message.name)
  }

  private async handleCall(envelope: RequestEnvelope, ctx: BridgeContext): Promise<void> {
    let response: ResponseEnvelope
    try {
      resolveChannel(envelope.name)
      if (!isHostHandleableName(envelope.name)) {
        throw new ProtocolError(
          'UNKNOWN_OP',
          `channel ${envelope.name} is outgoing-only; host cannot handle it as a call`,
        )
      }
      const data = await this.callHandler(envelope.name, envelope.params, ctx)
      response = successEnvelope(envelope.id, data ?? null)
    } catch (error) {
      const shape = serializeError(error)
      response = errorEnvelope(envelope.id, shape.code, shape.message)
    }
    this.post(response)
  }

  /** Push an event/signal to the webview (response-less, no pending id). */
  push(name: string, payload: unknown, id = nextRequestId('push')): PushEnvelope {
    resolveChannel(name)
    const envelope: PushEnvelope = { id, kind: 'event', name, payload }
    this.post(envelope)
    return envelope
  }

  /**
   * Forward `request_resolved` broadcast: only closes the dialog whose
   * `data.request_id` matches, and is idempotent with local timeout/turn_end.
   */
  isRequestResolved(payload: unknown, resolvedIds: ReadonlySet<string>): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined
    const data = (payload as { data?: unknown }).data
    if (!data || typeof data !== 'object') return undefined
    const id = (data as { request_id?: unknown }).request_id
    if (typeof id !== 'string') return undefined
    if (requestResolvedEvent.name !== 'request_resolved') return undefined
    return resolvedIds.has(id) ? id : undefined
  }

  /** Refcounted subscription to a socket channel. `crew:<session_id>` stays isolated. */
  subscribe(target: string, runSubscribe: (target: string) => () => void): () => void {
    let entry = this.subscriptions.get(target)
    if (!entry) {
      entry = { count: 0, unsubscribe: runSubscribe(target) }
      this.subscriptions.set(target, entry)
    }
    entry.count += 1
    let released = false
    return () => {
      if (released) return
      released = true
      entry!.count -= 1
      if (entry!.count === 0) {
        entry!.unsubscribe()
        this.subscriptions.delete(target)
      }
    }
  }

  get subscriptionCount(): number {
    return this.subscriptions.size
  }

  /** Cancel a pending call (used by host abort / panel close). */
  cancel(id: string): boolean {
    return this.dispatcher.cancel(id)
  }

  cancelAll(): void {
    this.dispatcher.cancelAll()
  }
}

/** Build the isolated crew subscription name for a session (from protocol table). */
export function crewTarget(sessionId: string): string {
  return crewSubscription(sessionId)
}

// ---------------------------------------------------------------------------
// Real host handler (api.ts) + per-panel message router
// ---------------------------------------------------------------------------
//
// Before R1.2 the webview already sent `{ id, kind:'call', name, params }`
// envelopes but every `onDidReceiveMessage` entry in `chatWebView.ts` dispatched on
// `message.type`, so envelopes fell through the legacy switch and the webview
// waited for the 15s timeout. This section is the production consumer:
//
//   panel.webview.onDidReceiveMessage → router.handleMessage()
//     ├─ envelope  → ChannelBridge.handleIncoming() → callHandler → api.ts (HTTP)
//     │                └─ post(response envelope) → panel.webview.postMessage
//     └─ legacy {type,payload} → 'legacy' → the existing switch keeps working
//
// The `callHandler` is generated from the protocol table (not hand-listed), so a
// new REST op needs no host-side edit, and panel-scoped channels get explicit
// overrides from `chatWebView.ts`.

/** Minimal HTTP request shape accepted by `ApiClient.client` (axios compatible). */
export interface HostHttpRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  readonly url: string
  readonly params?: Record<string, unknown>
  readonly data?: unknown
}

/** Structural view of the axios instance exposed by `api.ts`. */
export interface HostHttpClient {
  request(config: HostHttpRequest): Promise<{ data: unknown }>
}

/** Structural view of `api.ts`'s `ApiClient` — keeps the bridge free of `vscode`. */
export interface HostApiLike {
  readonly client: HostHttpClient
}

/** Panel/native channel implementation supplied by `chatWebView.ts`. */
export type HostOverrideHandler = (params: unknown, ctx: BridgeContext) => Promise<unknown> | unknown

/** Panel-scoped channels (ready / sendMessage / openFile / …) keyed by envelope name. */
export type HostOverrides = Readonly<Record<string, HostOverrideHandler>>

/** Path placeholders in the protocol table → acceptable envelope param keys. */
const PATH_PARAM_ALIASES: Readonly<Record<string, readonly string[]>> = {
  sessionId: ['sessionId', 'session_id'],
  taskId: ['taskId', 'task_id'],
  jobId: ['jobId', 'job_id'],
  executionId: ['executionId', 'execution_id'],
  agentId: ['agentId', 'agent_id'],
  turnId: ['turnId', 'turn_id'],
  filename: ['filename', 'file_name', 'name'],
  provider: ['provider'],
  name: ['name'],
}

function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

/** envelope uplink name → REST op (identity mappings win over channel aliases). */
const UPLINK_TO_OP: ReadonlyMap<string, RestOpName> = (() => {
  const map = new Map<string, RestOpName>()
  const ops = Object.keys(restOperations) as RestOpName[]
  for (const op of ops) if (restUplinkName(op) === op) map.set(op, op)
  for (const op of ops) {
    const name = restUplinkName(op)
    if (name && !map.has(name)) map.set(name, op)
  }
  return map
})()

/** The REST op an envelope name resolves to (`fetchTasks` → `getTasks`, `getSessions` → itself). */
export function restOpForEnvelopeName(name: string): RestOpName | undefined {
  const uplink = UPLINK_TO_OP.get(name)
  if (uplink) return uplink
  // A declared non-REST channel keeps its own meaning even when an unrelated REST
  // op shares the name (chat `abort` vs. `POST /crews/:id/abort`).
  if (INCOMING_NAMES.has(name)) return undefined
  const direct = name as RestOpName
  return Object.prototype.hasOwnProperty.call(restOperations, direct) ? direct : undefined
}

/**
 * Build the HTTP request for a REST op from its protocol descriptor.
 * Path placeholders accept camelCase and snake_case params; leftovers become the
 * query string for GET and the JSON body for POST/PUT/DELETE.
 */
export function buildRestRequest(op: RestOpName, params: unknown): HostHttpRequest {
  const descriptor = restOperations[op]
  const source: Record<string, unknown> =
    params && typeof params === 'object' ? { ...(params as Record<string, unknown>) } : {}
  const consumed = new Set<string>()

  const url = descriptor.path.replace(/\$\{([^}]+)\}/g, (_match, expression: string) => {
    const encode = /^encodeURIComponent\(/.test(expression.trim())
    const placeholder = expression
      .trim()
      .replace(/^encodeURIComponent\(/, '')
      .replace(/\)$/, '')
    const aliases = PATH_PARAM_ALIASES[placeholder] ?? [placeholder, snakeCase(placeholder)]
    const key = aliases.find((alias) => source[alias] !== undefined && source[alias] !== null)
    if (!key) {
      throw new ProtocolError('VALIDATION_ERROR', `op ${op} is missing path parameter "${placeholder}"`)
    }
    consumed.add(key)
    const value = String(source[key])
    return encode ? encodeURIComponent(value) : value
  })

  const rest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (consumed.has(key) || value === undefined) continue
    rest[key] = value
  }

  if (descriptor.method === 'GET') {
    return { method: 'GET', url, params: rest }
  }
  return { method: descriptor.method, url, data: rest }
}

/** Which channels the host can answer with this override set (used by tests/gates). */
export interface HostHandlerCoverage {
  /** Names answered through `api.ts` (REST ops + channel-bound ops). */
  readonly rest: readonly string[]
  /** Names answered by panel/native overrides from `chatWebView.ts`. */
  readonly panel: readonly string[]
  /** Declared incoming names with neither a REST route nor an override. */
  readonly unwired: readonly string[]
}

export interface HostCallHandlerOptions {
  /** `api.ts` client; REST ops are executed through its axios instance. */
  readonly api: HostApiLike
  /** Panel-scoped channels implemented by `chatWebView.ts`. */
  readonly overrides?: HostOverrides
}

export function hostHandlerCoverage(options: HostCallHandlerOptions): HostHandlerCoverage {
  const overrides = options.overrides ?? {}
  const rest: string[] = []
  const panel: string[] = []
  const unwired: string[] = []
  for (const name of incomingChannelNames) {
    if (overrides[name]) panel.push(name)
    else if (restOpForEnvelopeName(name)) rest.push(name)
    else unwired.push(name)
  }
  return { rest, panel, unwired }
}

/**
 * Build the real `callHandler` for `ChannelBridge`.
 *
 *  - override (panel-scoped channel) → chatWebView handler
 *  - REST op / channel-bound op      → real `api.ts` request (descriptor driven)
 *  - unknown name                    → structured `UNKNOWN_OP` (never a 15s hang)
 */
export function createHostCallHandler(options: HostCallHandlerOptions): CallHandler {
  const { api } = options
  const overrides = options.overrides ?? {}
  return async (name, params, ctx) => {
    const override = overrides[name]
    if (override) return await override(params, ctx)

    const op = restOpForEnvelopeName(name)
    if (op) {
      const response = await api.client.request(buildRestRequest(op, params))
      return response.data ?? null
    }

    if (!isHostHandleableName(name)) {
      throw new ProtocolError('UNKNOWN_OP', `unknown channel/op: ${name}`)
    }
    throw new ProtocolError(
      'UNKNOWN_OP',
      `declared channel ${name} has no host handler (panel-scoped channels need an override)`,
    )
  }
}

/** Envelope vs legacy discrimination result for one inbound webview message. */
export type HostMessageOutcome = 'envelope' | 'legacy'

/**
 * `true` when `raw` is a protocol envelope (`kind` in call/event/signal + `name`).
 * Everything else — including the legacy `{ type, payload }` messages still used
 * by the untouched Vue components — is left to the existing switch.
 */
export function isEnvelopeMessage(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const candidate = raw as { kind?: unknown; name?: unknown }
  if (candidate.kind !== 'call' && candidate.kind !== 'event' && candidate.kind !== 'signal') {
    return false
  }
  return typeof candidate.name === 'string'
}

export interface HostMessageRouter extends HostCallHandlerOptions {
  readonly bridge: ChannelBridge
  readonly callHandler: CallHandler
  readonly coverage: HostHandlerCoverage
  /** Route one inbound `onDidReceiveMessage` payload; `'legacy'` keeps the old switch. */
  handleMessage(raw: unknown, ctx?: BridgeContext): Promise<HostMessageOutcome>
}

export interface HostRouterOptions extends HostCallHandlerOptions {
  /** Deliver a response/push envelope to the panel (`panel.webview.postMessage`). */
  readonly post: (envelope: Envelope) => void
  readonly timeoutMs?: number
}

/**
 * The single entry point all four `onDidReceiveMessage` handlers call first.
 * Envelopes are consumed here; legacy messages are reported back so the caller can
 * keep its existing `message.type` switch (two explicit paths, no silent drop).
 */
export function createHostMessageRouter(options: HostRouterOptions): HostMessageRouter {
  const callHandler = createHostCallHandler(options)
  const bridge = new ChannelBridge({
    post: options.post,
    callHandler,
    timeoutMs: options.timeoutMs,
  })
  return {
    bridge,
    callHandler,
    api: options.api,
    overrides: options.overrides,
    coverage: hostHandlerCoverage(options),
    async handleMessage(raw: unknown, ctx: BridgeContext = {}) {
      if (!isEnvelopeMessage(raw)) return 'legacy'
      await bridge.handleIncoming(raw as Envelope, ctx)
      return 'envelope'
    },
  }
}
