/**
 * Task 3.5c / R1.2 / R2.1 — bridge contract tests driven by the real host stack.
 *
 * Reuses the single generator from `@broca/protocol/testing` and — instead of the
 * self-certifying `createMockPlatform()` path — injects the adapters under test
 * (review Medium #5):
 *
 *   1. `webview adapter`  : webview request envelope (real `EnvelopeDispatcher`, the exact
 *                           correlation logic `platform/messenger.ts` delegates to)
 *                           → real `ChannelBridge.handleIncoming`
 *                           → real `createHostCallHandler` → real `ApiClient` (axios stub)
 *                           → response envelope settled back on the webview side.
 *   2. `host adapter`     : `ChannelBridge` + real `api.ts` handler, observing the HTTP
 *                           request that actually left the extension host.
 *
 * Nothing in these suites returns a constant `{ ok: true }`: every success case asserts the
 * wire target (envelope name / `METHOD path`) derived from the protocol table plus the
 * params that were forwarded, and failure cases assert a structured `ProtocolError`
 * raised *after* the request left the transport.
 *
 * Run: pnpm verify:test (root vitest config, project `vscode`).
 */
import { describe, it as test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  allChannelDefinitions,
  EnvelopeDispatcher,
  extensionToWebViewChannels,
  nextRequestId,
  ProtocolError,
  requestEnvelope,
  restOperations,
  restUplinkName,
  webViewToExtensionChannels,
  type Envelope,
  type ErrorCode,
  type ResponseEnvelope,
  type RestOpName,
} from '@broca/protocol'
import {
  expectedChannelWire,
  generateContractTests,
  sampleParamsFor,
  type ContractAdapter,
  type ContractAdapterFactory,
  type ContractObservation,
  type ContractScenario,
} from '@broca/protocol/testing'
import {
  ChannelBridge,
  createHostCallHandler,
  createHostMessageRouter,
  hostHandlerCoverage,
  incomingChannelNames,
  isEnvelopeMessage,
  HTTP_REQUEST_CHANNEL,
  resolveChannel,
  restOpForEnvelopeName,
  type HostAxiosRequest,
  type HostOverrides,
} from './bridge.ts'
import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios'
import { ApiClient } from './api.ts'
import type { ConfigManager } from './config.ts'

// ---------------------------------------------------------------------------
// Panel-scoped channels (answered by chatWebView.ts overrides, not REST)
// ---------------------------------------------------------------------------

/** Channels the chat / crew panel answers with overrides. */
const PANEL_CHANNELS = [
  'ready',
  'sendMessage',
  'loadHistory',
  'respondPermission',
  'respondAgentQuery',
  'redo',
  'abort',
  'undo',
  'runnerAction',
  // webview 上报「当前在看哪个会话」（抽屉切换会话时上行一次）
  'sessionChanged',
  'openFile',
  'openCrewConfigFile',
  'fetchAvailableTools',
  'fetchAvailableSkills',
  'startVoiceInput',
  'stopVoiceInput',
  'checkVoiceInput',
  'openChat',
  'openCrewPanel',
  'refreshChat',
  'confirmAction',
  'viewDiff',
]

/** Settings / create-session panels own these (see chatWebView.ts overrides). */
const SETTINGS_PANEL_CHANNELS = [
  'getConfig',
  'saveConfig',
  'getProviders',
  'getModels',
  // durable theme preference (`broca.theme`): answers the settings/chat panels so a
  // theme picked there is not lost on Reload Window
  'setTheme',
  'cancel',
  'browseWorkspace',
]

interface RecordingOverrides {
  readonly overrides: HostOverrides
  readonly calls: string[]
}

/** Overrides that record the call and echo the params (assertable, never constant). */
function recordingOverrides(
  names: readonly string[] = [...PANEL_CHANNELS, ...SETTINGS_PANEL_CHANNELS],
): RecordingOverrides {
  const calls: string[] = []
  const overrides: Record<string, (params: unknown) => unknown> = {}
  for (const name of names) {
    overrides[name] = (params) => {
      calls.push(name)
      return { via: 'panel', name, params }
    }
  }
  return { overrides, calls }
}

/**
 * Fill every `${placeholder}` of an op path so REST calls pass validation.
 *
 * `httpRequest` is not a REST op, so it needs its own **legal** sample — otherwise
 * `normalizeHostHttpRequest` throws `VALIDATION_ERROR` and the generated
 * "every declared channel is answered by the real stack" case goes red.
 */
function sampleParams(name: string): Record<string, unknown> {
  if (name === HTTP_REQUEST_CHANNEL) return { method: 'GET', path: '/session/s1/stats' }
  const op = restOpForEnvelopeName(name)
  if (op) return sampleParamsFor(op)
  return {}
}

// ---------------------------------------------------------------------------
// Real host stack: `api.ts` ApiClient with only the AX adapter stubbed
// ---------------------------------------------------------------------------

interface HostStack {
  readonly api: ApiClient
  readonly requests: HostAxiosRequest[]
  readonly authorization: string[]
}

function createHostStack(scenario: 'success' | 'error'): HostStack {
  const requests: HostAxiosRequest[] = []
  const authorization: string[] = []
  // config.ts is type-only here; ApiClient reads `serverUrl` in its constructor.
  const api = new ApiClient({ serverUrl: 'http://broca.test' } as unknown as ConfigManager, () => 'round-trip-token')
  api.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
    const request: HostAxiosRequest = {
      method: String(config.method ?? 'get').toUpperCase() as HostAxiosRequest['method'],
      url: String(config.url ?? ''),
      params: config.params,
      data: config.data,
    }
    requests.push(request)
    authorization.push(String(config.headers?.Authorization ?? ''))
    if (scenario === 'error') {
      // backend failure: the bridge must map it to a structured HOST_ERROR
      throw new Error(`backend exploded for ${request.url}`)
    }
    // Mirror the backend envelope api.ts's response interceptor unwraps; the payload is
    // derived from the request so a wrong route/param set cannot pass.
    const payload = {
      echo: `${request.method} ${request.url}`,
      query: request.params ?? null,
      body: request.data ?? null,
    }
    return { data: { code: 200, data: payload, msg: '' }, status: 200, statusText: 'OK', headers: {}, config }
  }) as NonNullable<AxiosInstance['defaults']['adapter']>
  return { api, requests, authorization }
}

/**
 * Normalise what the HTTP layer forwarded (query + body) into one payload object.
 * axios' default `transformRequest` JSON-stringifies bodies before the adapter runs.
 */
function httpPayload(request: HostAxiosRequest): Record<string, unknown> {
  const query = (request.params ?? {}) as Record<string, unknown>
  let body = request.data
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      body = { raw: body }
    }
  }
  return { ...query, ...((body ?? {}) as Record<string, unknown>) }
}

/**
 * Envelope name for an op (declared channel, else the op name). Falls back to the given
 * name for channel names / unknown probes, where no REST descriptor exists.
 */
function uplinkFor(op: string): string {
  if (!Object.prototype.hasOwnProperty.call(restOperations, op)) return op
  return restUplinkName(op as RestOpName) ?? op
}

/** Host/ webview stacks can only serve REST ops that declare a webview uplink. */
function hasUplink(op: RestOpName): boolean {
  return restUplinkName(op) !== undefined
}

// ---------------------------------------------------------------------------
// Adapter 1 — host ChannelBridge + real api.ts handler
// ---------------------------------------------------------------------------

function createHostAdapter(scenario: ContractScenario): ContractAdapter {
  const stack = createHostStack(scenario === 'error' ? 'error' : 'success')
  const { overrides } = recordingOverrides()
  const observations: ContractObservation[] = []
  const callHandler = createHostCallHandler({ api: stack.api, overrides })

  return {
    label: 'host ChannelBridge + api.ts',
    // Timeouts belong to the requesting side; the host side has no deadline of its own.
    scenarios: ['success', 'error'],
    supports: hasUplink,
    reset() {
      observations.length = 0
      stack.requests.length = 0
    },
    observed() {
      return observations
    },
    async call(op, params) {
      const posted: Envelope[] = []
      const bridge = new ChannelBridge({
        post: (envelope) => posted.push(envelope),
        callHandler,
      })
      stack.requests.length = 0
      await bridge.handleIncoming({
        id: nextRequestId(),
        kind: 'call',
        name: uplinkFor(op),
        params,
      })
      const request = stack.requests[0]
      if (request) {
        observations.push({
          transport: 'http',
          wire: `${request.method} ${request.url}`,
          payload: httpPayload(request),
        })
      }
      const response = posted[0] as ResponseEnvelope | undefined
      assert.ok(response && 'ok' in response, `${op}: host produced no response envelope`)
      if (response.ok === false) {
        throw new ProtocolError(response.error.code, response.error.message)
      }
      return response.data
    },
  }
}

// ---------------------------------------------------------------------------
// Adapter 2 — webview messenger envelope → real host bridge (+ real api.ts)
// ---------------------------------------------------------------------------

/**
 * Mirrors `webview/src/platform/messenger.ts` (a real `EnvelopeDispatcher` correlating
 * request ids over `postMessage`) because `acquireVsCodeApi`/`window` only exist inside
 * VS Code; everything host-side is production code.
 */
function createWebviewAdapter(scenario: ContractScenario): ContractAdapter {
  const stack = createHostStack(scenario === 'error' ? 'error' : 'success')
  const { overrides } = recordingOverrides()
  const observations: ContractObservation[] = []
  const dispatcher = new EnvelopeDispatcher()
  const timeoutMs = scenario === 'timeout' ? 25 : 5000
  // `timeout` / `cancelled` never answer: the real dispatcher deadline / cancel path runs.
  const deliverResponses = scenario !== 'timeout' && scenario !== 'cancelled'
  let lastId: string | undefined

  const router = createHostMessageRouter({
    api: stack.api,
    overrides,
    timeoutMs,
    post: (envelope) => {
      if (!deliverResponses) return
      const clone = JSON.parse(JSON.stringify(envelope)) as ResponseEnvelope
      if (clone && clone.kind === 'call' && 'ok' in clone) dispatcher.settle(clone.id, clone)
    },
  })

  const adapter: ContractAdapter = {
    label: 'webview messenger → host bridge',
    scenarios: ['success', 'error', 'timeout', 'cancelled'],
    supports: hasUplink,
    reset() {
      observations.length = 0
    },
    observed() {
      return observations
    },
    async call(op, params) {
      const request = requestEnvelope(nextRequestId(), uplinkFor(op), params)
      lastId = request.id
      const response = await dispatcher.request(
        request,
        async (envelope) => {
          const inbound = JSON.parse(JSON.stringify(envelope))
          assert.equal(isEnvelopeMessage(inbound), true, 'host must receive an envelope')
          observations.push({ transport: 'channel', wire: envelope.name, payload: envelope.params })
          void router.handleMessage(inbound, { sessionId: 's1' })
          return await new Promise<ResponseEnvelope>(() => {
            /* settled by dispatcher.settle() when the host posts the response */
          })
        },
        timeoutMs,
      )
      if (response.ok === false) throw new ProtocolError(response.error.code, response.error.message)
      return response.data
    },
    async cancel() {
      if (!lastId) return { rejected: false }
      const rejected = dispatcher.cancel(lastId)
      return { rejected, code: rejected ? 'CANCELLED' : undefined }
    },
  }
  return adapter
}

const webviewAdapterFactory: ContractAdapterFactory = (scenario) => createWebviewAdapter(scenario)
const hostAdapterFactory: ContractAdapterFactory = (scenario) => createHostAdapter(scenario)

// ---------------------------------------------------------------------------
// Generated cases — both surfaces drive the SAME case list from the protocol table
// ---------------------------------------------------------------------------

describe('generated contract cases → webview messenger → real host bridge', () => {
  const cases = generateContractTests({ surface: 'bridge', adapter: webviewAdapterFactory })
  for (const contractCase of cases) {
    test(contractCase.name, async () => {
      await contractCase.run()
    })
  }
})

describe('generated contract cases → host ChannelBridge + real api.ts handler', () => {
  const cases = generateContractTests({ surface: 'bridge', adapter: hostAdapterFactory })
  for (const contractCase of cases) {
    test(contractCase.name, async () => {
      await contractCase.run()
    })
  }
})

describe('generated case cardinality (new ops are picked up automatically)', () => {
  const allOps = Object.keys(restOperations) as RestOpName[]
  const uplinkOps = allOps.filter(hasUplink)
  const webOnlyOps = allOps.filter((op) => !hasUplink(op))

  test('webview adapter: every uplink op × 4 scenarios + protocol-level cases', () => {
    const cases = generateContractTests({ surface: 'bridge', adapter: webviewAdapterFactory })
    assert.ok(cases.length >= uplinkOps.length * 3 + 7 + 2, `generated ${cases.length} < ${uplinkOps.length * 3 + 9}`)
    const ops = new Set(cases.map((contractCase) => contractCase.op))
    for (const op of uplinkOps) assert.ok(ops.has(op), `missing generated case for ${op}`)
    // web-only (auth bootstrap) ops have no webview uplink by design (R1.1 `httpOnly`)
    for (const op of webOnlyOps) assert.equal(ops.has(op), false, `${op} must not be driven`)
    assert.equal(uplinkOps.length + webOnlyOps.length, allOps.length)
  })

  test('host adapter: every uplink op × 2 scenarios + protocol-level cases', () => {
    const cases = generateContractTests({ surface: 'bridge', adapter: hostAdapterFactory })
    assert.ok(cases.length >= uplinkOps.length * 2 + 7 + 2, `generated ${cases.length}`)
  })

  test('a new REST op is picked up without touching the generator', () => {
    const cases = generateContractTests({
      surface: 'bridge',
      adapter: webviewAdapterFactory,
      ops: ['getSessions', 'getTasks'],
    })
    const names = cases.map((contractCase) => contractCase.name)
    assert.ok(names.some((name) => name.startsWith('getTasks: success')))
    assert.ok(names.some((name) => name.startsWith('getSessions: success')))
    assert.equal(Object.keys(webViewToExtensionChannels).length > 0, true)
  })
})

// ---------------------------------------------------------------------------
// Declared channel coverage (real handlers, per uplink name)
// ---------------------------------------------------------------------------

describe('webview call → real host handler → structured response', () => {
  test('every declared name has a route (REST or panel override)', () => {
    const stack = createHostStack('success')
    const { overrides } = recordingOverrides()
    const coverage = hostHandlerCoverage({ api: stack.api, overrides })
    assert.deepEqual(coverage.unwired, [], 'every declared incoming name needs a route')
    // Phase 4 / Task 4.1：68 → 61（7 条零消费者 passthrough op 已从协议表删除）。
    // 死代码清理：61 → 59（`updateAgentStatus` / `getAgentConfigs` 无后端路由，已删）。
    assert.equal(coverage.rest.length, 59, '59 REST uplink names (39 channel bound + 20 op names)')
    assert.equal(coverage.panel.length, PANEL_CHANNELS.length + SETTINGS_PANEL_CHANNELS.length)
  })

  for (const name of Object.keys(webViewToExtensionChannels)) {
    test(`${name}: answered by the real stack`, async () => {
      const stack = createHostStack('success')
      const { overrides, calls } = recordingOverrides()
      const posted: Envelope[] = []
      const bridge = new ChannelBridge({
        post: (envelope) => posted.push(envelope),
        callHandler: createHostCallHandler({ api: stack.api, overrides }),
      })

      await bridge.handleIncoming({
        id: `req-${name}`,
        kind: 'call',
        name,
        params: sampleParams(name),
      })

      assert.equal(posted.length, 1, `${name}: exactly one response envelope`)
      const response = posted[0]
      assert.equal(response.kind, 'call')
      assert.ok('ok' in response && response.ok === true, `${name}: must succeed`)
      if (calls.length > 0) {
        assert.deepEqual(calls, [name], `${name}: panel override must run once`)
        assert.equal(stack.requests.length, 0, `${name}: panel channel must not hit HTTP`)
      } else {
        assert.equal(stack.requests.length, 1, `${name}: api.ts must issue exactly one request`)
      }
    })
  }

  test('unknown name returns UNKNOWN_OP structured error', async () => {
    const stack = createHostStack('success')
    const { overrides } = recordingOverrides()
    const posted: Envelope[] = []
    const bridge = new ChannelBridge({
      post: (envelope) => posted.push(envelope),
      callHandler: createHostCallHandler({ api: stack.api, overrides }),
    })
    await bridge.handleIncoming({ id: 'req-x', kind: 'call', name: '__unknown_op__', params: {} })
    const response = posted[0]
    assert.ok('ok' in response && response.ok === false)
    assert.equal(response.error.code, 'UNKNOWN_OP')
    assert.equal(stack.requests.length, 0)
  })
})

describe('host → webview event push', () => {
  for (const name of Object.keys(extensionToWebViewChannels)) {
    test(`${name}: push envelope`, () => {
      const posted: Envelope[] = []
      const bridge = new ChannelBridge({
        post: (envelope) => posted.push(envelope),
        callHandler: () => {
          throw new Error('push must not call the handler')
        },
      })
      const push = bridge.push(name, { marker: name })
      assert.equal(push.kind, 'event')
      assert.equal(push.name, name)
      assert.deepEqual(posted, [push])
    })
  }
})

// ---------------------------------------------------------------------------
// R1.2 — end-to-end round trip (task/job/search/session) + concurrency/cancel
// ---------------------------------------------------------------------------

describe('R1.2 webview ↔ host round trip (real api.ts handler)', () => {
  // Phase 3 / Task 3.4：`searchMessages` 通道随协议表一起删除（消息搜索改走
  // `platform.http`，扩展不再经宿主中继），这条往返用例同步收窄为 tasks / jobs / sessions。
  test('getTasks / getJobs / getSessions all answer without timeout', async () => {
    const adapter = createWebviewAdapter('success')
    const tasks = await adapter.call('getTasks', { skip: 0, limit: 10, keyword: 'fix' })
    const jobs = await adapter.call('getJobs', { skip: 0, limit: 5, status: 'running' })
    const sessions = await adapter.call('getSessions', { skip: 0, limit: 20 })
    const viaChannel = await adapter.call('fetchTasks', { limit: 3 })

    assert.deepEqual(adapter.observed(), [
      { transport: 'channel', wire: 'fetchTasks', payload: { skip: 0, limit: 10, keyword: 'fix' } },
      { transport: 'channel', wire: 'fetchJobs', payload: { skip: 0, limit: 5, status: 'running' } },
      { transport: 'channel', wire: 'getSessions', payload: { skip: 0, limit: 20 } },
      { transport: 'channel', wire: 'fetchTasks', payload: { limit: 3 } },
    ])
    assert.deepEqual(tasks, { echo: 'GET /task/tasks', query: { skip: 0, limit: 10, keyword: 'fix' }, body: null })
    assert.deepEqual(jobs, { echo: 'GET /job/jobs', query: { skip: 0, limit: 5, status: 'running' }, body: null })
    assert.deepEqual(sessions, { echo: 'GET /session/sessions', query: { skip: 0, limit: 20 }, body: null })
    assert.deepEqual(viaChannel, { echo: 'GET /task/tasks', query: { limit: 3 }, body: null })
  })

  test('concurrent round trips keep their own ids and payloads', async () => {
    const adapter = createWebviewAdapter('success')
    const [alpha, beta, gamma] = await Promise.all([
      adapter.call('getTasks', { keyword: 'ALPHA' }),
      adapter.call('getTasks', { keyword: 'BETA' }),
      adapter.call('getJobs', { keyword: 'GAMMA' }),
    ])
    assert.deepEqual(alpha, { echo: 'GET /task/tasks', query: { keyword: 'ALPHA' }, body: null })
    assert.deepEqual(beta, { echo: 'GET /task/tasks', query: { keyword: 'BETA' }, body: null })
    assert.deepEqual(gamma, { echo: 'GET /job/jobs', query: { keyword: 'GAMMA' }, body: null })
  })

  test('host-initiated request cancellation is reported as CANCELLED', async () => {
    const stack = createHostStack('success')
    const { overrides } = recordingOverrides()
    const posted: Envelope[] = []
    const bridge = new ChannelBridge({
      post: (envelope) => posted.push(envelope),
      callHandler: createHostCallHandler({ api: stack.api, overrides }),
    })
    const pending = bridge.request('fetchTasks', {})
    const id = (posted[0] as { id: string }).id
    assert.equal(bridge.cancel(id), true)
    await assert.rejects(
      async () => await pending,
      (error: unknown) =>
        error instanceof ProtocolError && (error as ProtocolError).code === ('CANCELLED' as ErrorCode),
    )
    assert.equal(bridge.cancel(id), false, 'cancel must be idempotent')
    assert.equal(bridge.pendingCount, 0)
  })
})

// ---------------------------------------------------------------------------
// Unchanged structural invariants
// ---------------------------------------------------------------------------

describe('webview adapter fidelity', () => {
  test('mirrors platform/messenger.ts (same EnvelopeDispatcher contract)', () => {
    // vitest rewrites import.meta.url to http://; use the project cwd installed
    // by scripts/frontend/vitest-setup.mjs instead.
    const sourcePath = [
      resolve(process.cwd(), 'src/webview/src/platform/messenger.ts'),
      resolve(process.cwd(), 'broca-vscode/src/webview/src/platform/messenger.ts'),
    ].find((candidate) => existsSync(candidate))
    assert.ok(sourcePath, 'messenger.ts must be found from the configured project root')
    const source = readFileSync(sourcePath, 'utf8')
    // `acquireVsCodeApi`/`window` only exist inside VS Code, so the generated cases replay
    // the messenger transport with the same protocol primitives; keep them in sync.
    assert.match(source, /EnvelopeDispatcher/)
    assert.match(source, /requestEnvelope\(/)
    assert.match(source, /dispatcher\.request\(/)
  })
})

describe('cardinality + resolution invariants', () => {
  test('declared channels are a superset of both uplink and downlink tables', () => {
    assert.ok(Object.keys(allChannelDefinitions).length >= 118)
    assert.ok(Object.keys(extensionToWebViewChannels).length > 0)
  })

  test('all declared channels resolve; unregistered reject with UNKNOWN_OP', () => {
    for (const name of incomingChannelNames) assert.doesNotThrow(() => resolveChannel(name))
    assert.throws(() => resolveChannel('__undeclared__'), ProtocolError)
  })

  test('every REST op resolves to a declared uplink name', () => {
    for (const op of Object.keys(restOperations) as RestOpName[]) {
      const wire = expectedChannelWire(op)
      assert.equal(wire, restUplinkName(op) ?? op)
    }
  })
})
