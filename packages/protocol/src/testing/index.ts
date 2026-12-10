// Single contract-test generator shared by the protocol package (Task 1.3), the Web app
// (Task R2.1) and the VS Code bridge/webview (Task 3.5c / R2.1).
//
// Task R2.1 — de-self-certification (review Medium #5): the generator used to answer its
// own questions through `createMockPlatform()` (`(name, params) => ({ ok: true, name, params })`
// with a hand-written mode switch). Callers now inject the adapter under test through
// `options.adapter`; every generated case then asserts what really travelled on the wire —
// target (HTTP route / envelope name) derived from the single protocol table, forwarded
// params, structured failure codes, bounded timeouts and idempotent cancellation.
import { restOperations, restUplinkName } from '../operations/rest.ts'
import type { RestDescriptor, RestOpName, RestParams } from '../operations/rest.ts'
import { allChannelDefinitions, webViewToExtensionChannels } from '../operations/events.ts'
import { subscriptionChannel } from '../operations/dispatch.ts'
import {
  ERROR_CODES,
  EnvelopeDispatcher,
  ProtocolError,
  nextRequestId,
  requestEnvelope,
  successEnvelope,
} from '../ports/envelope.ts'
import type { ErrorCode } from '../ports/envelope.ts'
import { resolveOperationBinding, resolveRestBinding } from '../ports/bindings.ts'
import type { Platform } from '../ports/bindings.ts'
import type { PlatformContext } from '../ports/platform.ts'
import { HttpError, normalizeHostHttpRequest } from '../ports/http.ts'
import type { HostHttpRequest, HttpMethod, HttpPort, NormalizedHostHttpRequest } from '../ports/http.ts'

export type MockMode = 'success' | 'error' | 'timeout'

export interface MockOptions {
  readonly mode?: MockMode
  readonly platform?: Platform
  readonly capabilities?: Partial<PlatformContext['capabilities']>
}

/** One recorded `PlatformContext['http']` request (already normalized). */
export interface MockHttpCall extends NormalizedHostHttpRequest {
  readonly method: HttpMethod
}

export interface MockHttpPort extends HttpPort {
  /** Every request that reached the mock, in order. Rejected (invalid) requests are **not** recorded. */
  readonly calls: readonly MockHttpCall[]
}

/**
 * `createMockPlatform()` 的返回值：多了可断言的 `http.calls`。
 *
 * 仍然 assignable 给 `PlatformContext`，所以既有调用点不需要改；只有需要断言"扩展真的
 * 走了 `platform.http` 而不是 `apiClient.call`"的用例才去看 `calls`。
 */
export interface MockPlatformContext extends PlatformContext {
  readonly http: MockHttpPort
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function createMockHttp(mode: MockMode): MockHttpPort {
  const calls: MockHttpCall[] = []
  const run = (request: HostHttpRequest): unknown => {
    // 走真实校验：非法 path 在 mock 里也要被拒绝，否则「扩展拿它测非法输入」会假绿。
    const normalized = normalizeHostHttpRequest(request)
    calls.push(normalized)
    if (mode === 'error') throw new HttpError(500, 500, `mock http error for ${normalized.path}`)
    if (mode === 'timeout') throw new HttpError(0, 0, `mock http timeout for ${normalized.path}`)
    return { ok: true, method: normalized.method, path: normalized.path, query: normalized.query }
  }
  return {
    calls,
    async request<T = unknown>(request: HostHttpRequest): Promise<T> {
      return run(request) as T
    },
    async get<T = unknown>(path: string, options?: Parameters<HttpPort['get']>[1]): Promise<T> {
      return run({ ...options, method: 'GET', path }) as T
    },
    async post<T = unknown>(path: string, body?: unknown, options?: Parameters<HttpPort['post']>[2]): Promise<T> {
      return run({ ...options, method: 'POST', path, body }) as T
    },
    async put<T = unknown>(path: string, body?: unknown, options?: Parameters<HttpPort['put']>[2]): Promise<T> {
      return run({ ...options, method: 'PUT', path, body }) as T
    },
    async patch<T = unknown>(path: string, body?: unknown, options?: Parameters<HttpPort['patch']>[2]): Promise<T> {
      return run({ ...options, method: 'PATCH', path, body }) as T
    },
    async delete<T = unknown>(path: string, options?: Parameters<HttpPort['delete']>[1]): Promise<T> {
      return run({ ...options, method: 'DELETE', path }) as T
    },
  }
}

/** In-memory PlatformContext: no network, no DOM, no VS Code API. */
export function createMockPlatform(options: MockOptions = {}): MockPlatformContext {
  const mode = options.mode ?? 'success'
  const apiClient: PlatformContext['apiClient'] = {
    async call(name, params) {
      if (mode === 'error') throw new ProtocolError('HOST_ERROR', `mock host error for ${name}`)
      if (mode === 'timeout') throw new ProtocolError('TIMEOUT', `mock timeout for ${name}`)
      if (!knownOperations.has(String(name))) throw new ProtocolError('UNKNOWN_OP', String(name))
      return { ok: true, data: { name, params } } as never
    },
  }
  const handlers = new Map<string, Set<(payload: unknown) => void>>()
  const realtime: PlatformContext['realtime'] = {
    async connect() {},
    on(name, handler) {
      const set = handlers.get(name) ?? new Set()
      set.add(handler)
      handlers.set(name, set)
      return () => set.delete(handler)
    },
    onMessage(handler) {
      return realtime.on('message', (payload) => handler(payload as never))
    },
    async emit() {
      return successEnvelope(nextRequestId(), null)
    },
    subscribe(name, handler) {
      // 与两端适配器一致：订阅串先经 `subscriptionChannel()` 映射成频道名
      // （`crew:<sid>` → `crewEvent`，其余 → 通用 `message`）。照抄这一步，
      // mock 才看得见「会话订阅频道与通用总线同名」这个事实。
      // 省略 handler = 只 join，不注册投递回调（见端口文档）。
      if (!handler) return () => undefined
      return realtime.on(subscriptionChannel(name), handler)
    },
    disconnect() {
      handlers.clear()
    },
  }
  const memory = new Map<string, unknown>()
  return {
    platform: options.platform ?? 'web',
    apiClient,
    realtime,
    hostBridge: {
      async openFile() {},
      async viewDiff() {},
      async selectWorkspace() {
        return '/mock/workspace'
      },
      async uploadFile(request) {
        return { path: `/mock/${request.name}` }
      },
      asr: {
        supported: true,
        async start() {},
        async stop() {},
        onEvent: () => () => {},
      },
      theme: {
        async get() {
          return null
        },
        subscribe: () => () => {},
      },
    },
    http: createMockHttp(mode),
    storage: {
      get<T>(key: string): T | null {
        return (memory.get(key) as T | undefined) ?? null
      },
      set<T>(key: string, value: T, storageOptions?: { readonly legacyKeys?: readonly string[] }): void {
        memory.set(key, value)
        for (const legacy of storageOptions?.legacyKeys ?? []) memory.set(legacy, value)
      },
      remove(key: string): void {
        memory.delete(key)
      },
    },
    feedback: {
      success() {},
      info() {},
      warn() {},
      error() {},
      async confirm() {
        return true
      },
    },
    capabilities: {
      nativeAudio: true,
      nativeFilePicker: true,
      treeView: true,
      diffEditor: true,
      clipboard: true,
      // 测试默认不提供屏幕捕获（jsdom 没有 `getDisplayMedia`）；需要时用 `options.capabilities` 覆盖。
      screenCapture: false,
      ...options.capabilities,
    },
  }
}

const restNames = Object.keys(restOperations) as RestOpName[]
const channelNames = Object.keys(allChannelDefinitions)
const knownOperations = new Set<string>([...restNames, ...channelNames])

export type ContractSurface = 'protocol' | 'bridge'

export interface ContractCase {
  readonly name: string
  readonly surface: ContractSurface
  readonly op: string
  readonly scenario: 'success' | 'error' | 'timeout' | 'cancel' | 'unknown' | 'error-code' | 'binding'
  readonly run: () => Promise<void>
}

export interface GenerateOptions {
  readonly surface: ContractSurface
  /**
   * Adapter under test (Task R2.1). When provided, the generated cases drive this real
   * stack and assert transport-level facts; when omitted the legacy in-memory mock is
   * used (kept for backward compatibility of the 1.3 baseline suite).
   */
  readonly adapter?: ContractAdapterFactory
  /** Restrict the driven ops; defaults to every REST op the adapter supports. */
  readonly ops?: readonly RestOpName[]
}

function callThrough(ctx: PlatformContext, op: string): Promise<unknown> {
  return ctx.apiClient.call(op as RestOpName, {} as RestParams<RestOpName>)
}

export function generateContractTests(options: GenerateOptions): ContractCase[] {
  if (options.adapter) return generateAdapterCases(options, options.adapter)

  const ops = options.surface === 'bridge' ? channelNames : [...new Set([...restNames, ...channelNames])]
  const cases: ContractCase[] = []

  for (const op of ops) {
    cases.push({
      name: `${op}: success`,
      surface: options.surface,
      op,
      scenario: 'success',
      async run() {
        const response = await callThrough(createMockPlatform(), op)
        assert(response !== undefined, `${op} success returned no response`)
      },
    })
    for (const scenario of ['error', 'timeout'] as const) {
      cases.push({
        name: `${op}: ${scenario}`,
        surface: options.surface,
        op,
        scenario,
        async run() {
          let code: ErrorCode | undefined
          try {
            await callThrough(createMockPlatform({ mode: scenario }), op)
          } catch (error) {
            code = error instanceof ProtocolError ? error.code : undefined
          }
          assert(code === (scenario === 'error' ? 'HOST_ERROR' : 'TIMEOUT'), `${op} ${scenario} produced ${code}`)
        },
      })
    }
  }

  cases.push(...protocolLevelCases(options.surface))
  return cases
}

// ---------------------------------------------------------------------------
// Task R2.1 — injectable adapter contract (real Web / webview / host stacks)
// ---------------------------------------------------------------------------

/** Scenario a caller-supplied adapter factory has to configure itself for. */
export type ContractScenario = 'success' | 'error' | 'timeout' | 'cancelled'

/** Every scenario except `success`. */
export type FailureScenario = Exclude<ContractScenario, 'success'>

/** What the adapter's outermost real boundary observed for one call. */
export interface ContractObservation {
  /** `http` = request left through the HTTP client, `channel` = envelope posted to the peer. */
  readonly transport: 'http' | 'channel'
  /** `GET /task/tasks` (http) or the envelope/channel name (channel). */
  readonly wire: string
  /** What the peer received: query+body for http, envelope params for channel. */
  readonly payload?: unknown
}

export interface ContractCancelResult {
  /** `true` when this call actually cancelled an in-flight request. */
  readonly rejected: boolean
  readonly code?: ErrorCode
}

/**
 * The adapter under test. Every stack (Web `apiClient`, webview `messenger` → real host
 * `ChannelBridge`, host `ChannelBridge` → real `api.ts` handler) implements this port, so
 * one generated case list drives all of them.
 */
export interface ContractAdapter {
  /** Human-readable stack label, used in assertion messages. */
  readonly label: string
  /** Ops this stack can serve (default: every REST op). */
  supports?(op: RestOpName): boolean
  /** Drive one op end to end; must resolve with the protocol-declared response. */
  call(op: string, params: unknown): Promise<unknown>
  /** Transport observations since the last `reset()`. */
  observed(): readonly ContractObservation[]
  reset?(): void
  /** Codes this transport surfaces for the failing scenarios. */
  readonly failureCodes?: Partial<Record<FailureScenario, ErrorCode>>
  /** Scenarios this stack can genuinely exercise (default: all four). */
  readonly scenarios?: readonly ContractScenario[]
  /** Real cancellation of an in-flight call; the second call must be a no-op. */
  cancel?(): Promise<ContractCancelResult>
}

/** `(scenario) => adapter` — the factory each stack provides to the generator. */
export type ContractAdapterFactory = (scenario: ContractScenario) => ContractAdapter

const DEFAULT_FAILURE_CODES: Readonly<Record<FailureScenario, ErrorCode>> = {
  error: 'HOST_ERROR',
  timeout: 'TIMEOUT',
  cancelled: 'CANCELLED',
}

/** Failure code a case expects from a given adapter + scenario. */
export function expectedFailureCode(adapter: ContractAdapter, scenario: FailureScenario): ErrorCode {
  return adapter.failureCodes?.[scenario] ?? DEFAULT_FAILURE_CODES[scenario]
}

/** camelCase → snake_case alias list (same rule the adapters apply to path params). */
function paramAliases(name: string): string[] {
  const snake = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
  return snake === name ? [name] : [name, snake]
}

function pathPlaceholders(path: string): string[] {
  const names: string[] = []
  for (const match of path.matchAll(/\$\{([^}]+)\}/g)) {
    const raw = (match[1] ?? '').trim()
    const encoded = /^encodeURIComponent\(([^)]+)\)$/.exec(raw)
    names.push(encoded?.[1] ?? raw)
  }
  return names
}

function pathParamKeys(path: string): Set<string> {
  const keys = new Set<string>()
  for (const name of pathPlaceholders(path)) {
    for (const alias of paramAliases(name)) keys.add(alias)
  }
  return keys
}

/** Sentinel value per placeholder; `filename` carries a space to prove URI encoding. */
function placeholderValue(name: string): string {
  return name === 'filename' ? 'a b.yaml' : `sample-${name.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`)}`
}

/**
 * Protocol-correct params for an op: every path placeholder (snake_case) plus one extra
 * `marker` field so a dropped/renamed param is detectable.
 */
export function sampleParamsFor(op: RestOpName): Record<string, unknown> {
  const descriptor = restOperations[op] as RestDescriptor
  const params: Record<string, unknown> = {}
  for (const placeholder of pathPlaceholders(descriptor.path)) {
    params[placeholder.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)] = placeholderValue(placeholder)
  }
  params.marker = op
  return params
}

/** Expected HTTP wire target, e.g. `GET /crews/configs/a%20b.yaml`. */
export function expectedHttpWire(op: RestOpName, params: Record<string, unknown>): string {
  const descriptor = restOperations[op] as RestDescriptor
  const url = descriptor.path.replace(/\$\{([^}]+)\}/g, (_match, raw: string) => {
    const expression = raw.trim()
    const encoded = /^encodeURIComponent\(([^)]+)\)$/.exec(expression)
    const name = encoded?.[1] ?? expression
    const key = paramAliases(name).find((alias) => params[alias] !== undefined && params[alias] !== null)
    const value = key ? String(params[key]) : ''
    return encoded ? encodeURIComponent(value) : value
  })
  return `${descriptor.method} ${url}`
}

/** Params the HTTP layer forwards (path placeholders consumed). */
export function expectedHttpPayload(op: RestOpName, params: Record<string, unknown>): Record<string, unknown> {
  const keys = pathParamKeys((restOperations[op] as RestDescriptor).path)
  return Object.fromEntries(Object.entries(params).filter(([key]) => !keys.has(key) && params[key] !== undefined))
}

/** Envelope name the webview must send for an op (declared channel, else the op name). */
export function expectedChannelWire(op: RestOpName): string {
  return restUplinkName(op) ?? op
}

/** Stable stringify so payload comparisons ignore key order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string): void {
  const left = stableStringify(actual)
  const right = stableStringify(expected)
  assert(left === right, `${message}\n  expected: ${right}\n  actual:   ${left}`)
}

/**
 * Guard against the exact self-certifying shape review Medium #5 called out:
 * a handler that answers `{ ok: true }` (or `{ ok: true, ... }` echoing the request)
 * instead of a real response. A single-key `{ ok: true }` body is never a payload.
 */
function assertNotConstantResult(result: unknown, label: string, op: string): void {
  if (!result || typeof result !== 'object') return
  const record = result as Record<string, unknown>
  if (record.ok !== true) return
  assert(
    Object.keys(record).length > 1,
    `${label} ${op}: handler returned a constant { ok: true } body instead of a real response`,
  )
}

async function captureFailure(run: () => Promise<unknown>): Promise<ErrorCode | undefined> {
  try {
    await run()
  } catch (error) {
    return error instanceof ProtocolError ? error.code : undefined
  }
  return undefined
}

/** Cases generated for one op against the injected adapter. */
function adapterCasesFor(
  surface: ContractSurface,
  op: RestOpName,
  factory: ContractAdapterFactory,
  scenarios: readonly ContractScenario[],
): ContractCase[] {
  const cases: ContractCase[] = []

  if (scenarios.includes('success')) {
    cases.push({
      name: `${op}: success reaches the real transport`,
      surface,
      op,
      scenario: 'success',
      async run() {
        const adapter = factory('success')
        adapter.reset?.()
        const params = sampleParamsFor(op)
        const result = await adapter.call(op, params)
        assert(result !== undefined, `${adapter.label} ${op}: call resolved with undefined`)
        assertNotConstantResult(result, adapter.label, op)
        const observations = adapter.observed()
        assert(observations.length >= 1, `${adapter.label} ${op}: no transport call was observed`)
        const last = observations[observations.length - 1]!
        if (last.transport === 'http') {
          assertDeepEqual(last.wire, expectedHttpWire(op, params), `${adapter.label} ${op}: wrong HTTP route`)
          assertDeepEqual(
            last.payload ?? {},
            expectedHttpPayload(op, params),
            `${adapter.label} ${op}: params were not forwarded verbatim`,
          )
        } else {
          assertDeepEqual(last.wire, expectedChannelWire(op), `${adapter.label} ${op}: wrong envelope name`)
          assertDeepEqual(
            last.payload ?? {},
            params,
            `${adapter.label} ${op}: envelope params were not forwarded verbatim`,
          )
        }
      },
    })
  }

  for (const scenario of ['error', 'timeout'] as const) {
    if (!scenarios.includes(scenario)) continue
    cases.push({
      name: `${op}: ${scenario} surfaces a structured ProtocolError`,
      surface,
      op,
      scenario,
      async run() {
        const adapter = factory(scenario)
        adapter.reset?.()
        const expected = expectedFailureCode(adapter, scenario)
        const startedAt = Date.now()
        const code = await captureFailure(async () => await adapter.call(op, sampleParamsFor(op)))
        const elapsed = Date.now() - startedAt
        assert(
          code === expected,
          `${adapter.label} ${op}: ${scenario} produced ${code ?? 'no error'}, expected ${expected}`,
        )
        assert(
          adapter.observed().length >= 1,
          `${adapter.label} ${op}: ${scenario} was reported before any request was issued`,
        )
        if (scenario === 'timeout') {
          assert(elapsed < 2000, `${adapter.label} ${op}: timeout took ${elapsed}ms (not bounded)`)
        }
      },
    })
  }

  return cases
}

// ---------------------------------------------------------------------------
// Task R2.1 — adapter-driven case list (same protocol-level cases, real stacks)
// ---------------------------------------------------------------------------

/** Protocol-level cases shared by every stack (envelope dispatcher + bindings). */
function protocolLevelCases(surface: ContractSurface): ContractCase[] {
  const cases: ContractCase[] = []

  for (const code of ERROR_CODES) {
    cases.push({
      name: `error-code: ${code}`,
      surface,
      op: '<error-code>',
      scenario: 'error-code',
      async run() {
        const envelope = requestEnvelope(nextRequestId(), 'probe', {})
        const dispatcher = new EnvelopeDispatcher()
        const promise = dispatcher.request(envelope, async () => {
          throw new ProtocolError(code, `${code} probe`)
        })
        let observed: ErrorCode | undefined
        try {
          await promise
        } catch (error) {
          observed = error instanceof ProtocolError ? error.code : undefined
        }
        assert(observed === code, `expected ${code}, got ${observed}`)
      },
    })
  }

  for (const platform of ['web', 'vscode'] as const) {
    cases.push({
      name: `binding: ${platform}`,
      surface,
      op: '<binding>',
      scenario: 'binding',
      async run() {
        const binding =
          platform === 'web'
            ? resolveRestBinding('web', 'getTasks', restOperations.getTasks)
            : resolveOperationBinding('vscode', 'fetchTasks', {
                channel: webViewToExtensionChannels.fetchTasks.bindings.channel,
              })
        assert(binding.kind === 'call', `${platform} binding kind must be call`)
        assert(binding.transport === 'http' || binding.transport === 'channel', `${platform} transport changed`)
      },
    })
  }

  // Real `EnvelopeDispatcher` cancellation (the mechanism every transport uses).
  cases.push({
    name: 'cancel: in-flight request rejects with CANCELLED and is idempotent',
    surface,
    op: '<cancel>',
    scenario: 'cancel',
    async run() {
      const dispatcher = new EnvelopeDispatcher()
      const request = requestEnvelope(nextRequestId(), 'probe', {})
      const pending = dispatcher.request(request, async () => {
        return await new Promise<never>(() => {
          /* never settles: cancelled below */
        })
      })
      const code = await captureFailure(async () => {
        assert(dispatcher.cancel(request.id), 'first cancel must hit the pending request')
        assert(dispatcher.cancel(request.id) === false, 'second cancel must be a no-op')
        await pending
      })
      assert(code === 'CANCELLED', `cancel produced ${code ?? 'no error'}`)
      assert(dispatcher.size === 0, 'cancelled request must leave the pending map')
    },
  })

  return cases
}

function generateAdapterCases(options: GenerateOptions, factory: ContractAdapterFactory): ContractCase[] {
  const probe = factory('success')
  const scenarios = probe.scenarios ?? (['success', 'error', 'timeout', 'cancelled'] as const)
  const ops = options.ops ?? restNames.filter((op) => probe.supports?.(op) ?? true)
  const cases: ContractCase[] = []

  for (const op of ops) {
    cases.push(...adapterCasesFor(options.surface, op, factory, scenarios))
  }

  // Unknown names must fail fast with UNKNOWN_OP and never reach the transport.
  cases.push({
    name: `unknown-op: ${probe.label} reports UNKNOWN_OP without any transport call`,
    surface: options.surface,
    op: '<unknown>',
    scenario: 'unknown',
    async run() {
      const adapter = factory('success')
      adapter.reset?.()
      const code = await captureFailure(async () => await adapter.call('__unknown_op__', {}))
      assert(code === 'UNKNOWN_OP', `unknown op produced ${code ?? 'no error'}`)
      // The envelope may leave the caller, but an unknown name must never reach the backend.
      const httpCalls = adapter.observed().filter((observation) => observation.transport === 'http')
      assert(httpCalls.length === 0, `${adapter.label}: unknown op must not reach HTTP`)
    },
  })

  if (scenarios.includes('cancelled') && probe.cancel) {
    cases.push({
      name: `cancel: ${probe.label} cancels an in-flight call (idempotent)`,
      surface: options.surface,
      op: '<cancel>',
      scenario: 'cancel',
      async run() {
        const adapter = factory('cancelled')
        adapter.reset?.()
        const pending = captureFailure(
          async () => await adapter.call(ops[0] ?? 'getSessions', sampleParamsFor(ops[0] ?? 'getSessions')),
        )
        const first = await adapter.cancel!()
        const second = await adapter.cancel!()
        assert(first.rejected, `${adapter.label}: first cancel must cancel a pending call`)
        assert(second.rejected === false, `${adapter.label}: second cancel must be a no-op`)
        const expected = expectedFailureCode(adapter, 'cancelled')
        assert(
          (await pending) === expected,
          `${adapter.label}: cancelled call produced the wrong code (expected ${expected})`,
        )
      },
    })
  }

  cases.push(...protocolLevelCases(options.surface))
  return cases
}

// Realtime 端口跨端契约（Web 适配器 / VS Code 适配器跑同一套用例）。
export * from './realtime.ts'
// Http 端口跨端契约（同一份用例表驱动 Web 适配器与 VS Code webview 适配器）。
export * from './http.ts'
