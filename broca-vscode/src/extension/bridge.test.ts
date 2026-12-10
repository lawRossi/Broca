/**
 * Task 3.5a / R1.2 regression tests — Extension Host bridge.
 * Runs under the root vitest config (no vscode module, no real ports).
 */
import { it as test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { restOperations, type Envelope } from '@broca/protocol'

import {
  ChannelBridge,
  buildRestRequest,
  createHostCallHandler,
  createHostMessageRouter,
  crewTarget,
  declaredChannelHandlers,
  hostHandlerCoverage,
  isEnvelopeMessage,
  incomingChannelNames,
  isHostHandleableName,
  isRegisteredIncomingName,
  resolveChannel,
  restOpForEnvelopeName,
  HTTP_REQUEST_CHANNEL,
  handleHttpRequest,
  type HostAxiosRequest,
  type HostOverrides,
} from './bridge.ts'
import { firstFrameThemeAttribute, injectFirstFrameTheme, postThemeChanged } from './theme.ts'

test('协议表中每个声明 channel 绑定的 op 有 handler 描述，未登记名拒绝', () => {
  const handlers = declaredChannelHandlers()
  assert.ok(handlers.length >= 118, `expected >=118 declared channels, got ${handlers.length}`)
  assert.ok(
    handlers.every((h) => h.bound),
    'every declared channel must have a direction binding',
  )
  assert.equal(isRegisteredIncomingName('__not_a_channel__'), false)
  assert.throws(
    () => resolveChannel('__not_a_channel__'),
    (error: unknown) => {
      assert.equal((error as { code: string }).code, 'UNKNOWN_OP')
      return true
    },
  )
})

test('uplink call：成功 / 错误 / 未知 name 返回结构化 envelope', async () => {
  const posted: Envelope[] = []
  const bridge = new ChannelBridge({
    post: (e) => posted.push(e),
    callHandler: (name) => {
      if (name === 'fetchCommands') return { commands: [] }
      if (name === 'getSession') throw new Error('boom')
      return null
    },
  })

  const envelope = {
    id: 'req-1',
    kind: 'call' as const,
    name: 'fetchCommands',
    params: undefined,
  }
  await bridge.handleIncoming(envelope, { sessionId: 's1' })
  assert.equal(posted.length, 1)
  assert.equal(posted[0].kind, 'call')
  assert.ok('ok' in posted[0] && posted[0].ok === true)

  await bridge.handleIncoming({ ...envelope, id: 'req-2', name: 'getSession' })
  const failure = posted[1]
  assert.ok('ok' in failure && failure.ok === false)
  assert.equal(failure.error.code, 'HOST_ERROR')

  await bridge.handleIncoming({ ...envelope, id: 'req-3', name: '__unknown__' })
  const unknown = posted[2]
  assert.ok('ok' in unknown && unknown.ok === false)
  assert.equal(unknown.error.code, 'UNKNOWN_OP')
})

test('并发请求不同 id 不串扰；cancel 与 timeout 有界', async () => {
  const posted: Envelope[] = []
  const bridge = new ChannelBridge({
    post: (e) => posted.push(e),
    callHandler: () => null,
    timeoutMs: 40,
  })

  const a = bridge.request('fetchCommands', {})
  const b = bridge.request('fetchAgents', {})
  assert.equal(bridge.pendingCount, 2)
  const [reqA, reqB] = posted as Array<Extract<Envelope, { kind: 'call' }>>
  assert.notEqual(reqA.id, reqB.id)
  await bridge.handleIncoming({ id: reqB.id, kind: 'call', ok: true, data: 'B' })
  await bridge.handleIncoming({ id: reqA.id, kind: 'call', ok: true, data: 'A' })
  assert.equal((await a).ok, true)
  assert.equal((await b).ok, true)
  assert.equal(bridge.pendingCount, 0)

  const c = bridge.request('fetchCommands', {})
  const cancelledPromise = c.catch((error: unknown) => error)
  const reqC = posted[2] as Extract<Envelope, { kind: 'call' }>
  assert.equal(bridge.cancel(reqC.id), true)
  const cancelled = await cancelledPromise
  assert.ok(cancelled instanceof Error && (cancelled as { code?: string }).code === 'CANCELLED')

  const d = bridge.request('fetchCommands', {})
  const timedPromise = d.catch((error: unknown) => error)
  const timed = await timedPromise
  assert.ok(timed instanceof Error && (timed as { code?: string }).code === 'TIMEOUT')
})

test('crew:<session_id> 隔离订阅引用计数', () => {
  const bridge = new ChannelBridge({ post: () => undefined, callHandler: () => null })
  const crew = crewTarget('s1')
  assert.equal(crew, 'crew:s1')
  let unsubscribed = 0
  const releaseA = bridge.subscribe(crew, () => () => {
    unsubscribed += 1
  })
  const releaseB = bridge.subscribe(crew, () => () => {
    unsubscribed += 1
  })
  assert.equal(bridge.subscriptionCount, 1)
  releaseA()
  assert.equal(unsubscribed, 0)
  releaseB()
  assert.equal(unsubscribed, 1)
  assert.equal(bridge.subscriptionCount, 0)
  bridge.subscribe('crew:s2', () => () => undefined)
  assert.equal(bridge.subscriptionCount, 1)
})

test('request_resolved 只匹配 data.request_id 且幂等', () => {
  const bridge = new ChannelBridge({ post: () => undefined, callHandler: () => null })
  const ids = new Set(['req-1'])
  const payload = { data: { request_id: 'req-1' } }
  assert.equal(bridge.isRequestResolved(payload, ids), 'req-1')
  assert.equal(bridge.isRequestResolved(payload, new Set()), undefined)
  assert.equal(bridge.isRequestResolved({ data: { request_id: 'req-2' } }, ids), undefined)
  assert.equal(bridge.isRequestResolved(null, ids), undefined)
  // 调用是纯函数，重复调用结果一致（幂等）
  assert.equal(bridge.isRequestResolved(payload, ids), 'req-1')
})

test('首帧 [data-broca-theme] 注入：默认跟随 / 覆盖值 / 转义 / 幂等', () => {
  assert.equal(firstFrameThemeAttribute(null), 'data-broca-theme="vscode-follow"')
  assert.equal(firstFrameThemeAttribute('dark'), 'data-broca-theme="dark"')
  assert.equal(firstFrameThemeAttribute('a"b'), 'data-broca-theme="a&quot;b"')
  const html = '<!DOCTYPE html><html lang="en"><head></head><body></body></html>'
  const injected = injectFirstFrameTheme(html, 'light')
  assert.match(injected, /<html data-broca-theme="light" lang="en">/)
  assert.equal(injectFirstFrameTheme(injected, 'dark'), injected)
  const noHtml = '<div>fallback</div>'
  assert.equal(injectFirstFrameTheme(noHtml, 'light'), noHtml)
})

test('postThemeChanged 把主题偏好广播给每个存活 panel，并跳过已销毁的', () => {
  const posted: unknown[] = []
  const live = {
    webview: {
      postMessage: (message: unknown) => {
        posted.push(message)
        return true
      },
    },
  }
  const disposed = {
    webview: {
      postMessage: () => {
        throw new Error('disposed')
      },
    },
  }

  assert.equal(postThemeChanged([live, disposed, live], 'dark'), 2)
  assert.equal(posted.length, 2)
  for (const message of posted) {
    const envelope = message as { kind: string; name: string; payload: unknown }
    assert.equal(envelope.kind, 'event')
    assert.equal(envelope.name, 'themeChanged')
    assert.deepEqual(envelope.payload, { theme: 'dark' })
  }
  // 空集合是合法输入（任何面板都没打开时不应抛错）
  assert.equal(postThemeChanged([], 'light'), 0)
})

test('incomingChannelNames 覆盖 59 上行 channel + REST op 别名，去重', () => {
  assert.ok(incomingChannelNames.length >= 59)
  assert.equal(new Set(incomingChannelNames).size, incomingChannelNames.length)
  assert.ok(incomingChannelNames.includes('sendMessage'))
  assert.ok(incomingChannelNames.includes('getSession'))
})

test('R1.1: REST passthrough 以 op 名为信封名，web-only op 不登记', () => {
  assert.equal(isRegisteredIncomingName('getSessions'), true)
  assert.equal(isRegisteredIncomingName('getAvailableTools'), true)
  assert.equal(incomingChannelNames.includes('login'), false)
  assert.equal(resolveChannel('getSessions').bindings.channel, 'getSessions')
})

// ---------------------------------------------------------------------------
// Host call handler (api.ts) + message router
// ---------------------------------------------------------------------------

interface RecordingApi {
  readonly api: { client: { request(config: HostAxiosRequest): Promise<{ data: unknown }> } }
  readonly requests: HostAxiosRequest[]
}

/** Records every HTTP request and answers with a request-derived payload. */
function recordingApi(): RecordingApi {
  const requests: HostAxiosRequest[] = []
  return {
    requests,
    api: {
      client: {
        async request(config: HostAxiosRequest) {
          requests.push(config)
          return { data: { marker: `${config.method} ${config.url}` } }
        },
      },
    },
  }
}

/** Panel-scoped channels the chat/crew panel answers with overrides. */
const CHAT_PANEL_CHANNELS = [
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

function chatPanelStubOverrides(): HostOverrides {
  const overrides: Record<string, (params: unknown) => unknown> = {}
  for (const name of CHAT_PANEL_CHANNELS) {
    overrides[name] = (params) => ({ panel: name, params })
  }
  return overrides
}

/** Fill every `${placeholder}` of an op path with a snake_case sample param. */
function sampleParamsForOp(op: string): Record<string, unknown> {
  const descriptor = (restOperations as Record<string, { path: string } | undefined>)[op]
  const params: Record<string, unknown> = { marker: op }
  for (const match of (descriptor?.path ?? '').matchAll(/\$\{([^}]+)\}/g)) {
    const placeholder = match[1].replace(/^encodeURIComponent\(/, '').replace(/\)$/, '')
    params[placeholder.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)] = 'sample'
  }
  return params
}

test('R1.2: REST op 名字信封经 api.ts 发真实 HTTP 请求（27 个 passthrough op）', async () => {
  const { api, requests } = recordingApi()
  const callHandler = createHostCallHandler({ api })
  const passthrough = incomingChannelNames.filter((name) => restOpForEnvelopeName(name) === name)
  assert.ok(passthrough.length >= 27, `expected >=27 passthrough ops, got ${passthrough.length}`)

  for (const name of passthrough) {
    requests.length = 0
    const data = await callHandler(name, sampleParamsForOp(name), {})
    assert.equal(requests.length, 1, `${name} must issue exactly one HTTP request`)
    assert.notDeepEqual(data, { ok: true }, `${name} must return handler data, not a stub`)
  }
})

test('R1.2: channel 绑定名映射到同一 REST op（fetchTasks → GET /task/tasks）', async () => {
  const { api, requests } = recordingApi()
  const callHandler = createHostCallHandler({ api })

  await callHandler('fetchTasks', { skip: 0, limit: 20, keyword: 'k' }, {})
  assert.deepEqual(requests[0], {
    method: 'GET',
    url: '/task/tasks',
    params: { skip: 0, limit: 20, keyword: 'k' },
  })

  // op 名与 channel 名都可作为信封名，且指向同一后端端点
  await callHandler('getTasks', { limit: 5 }, {})
  assert.equal(requests[1].url, '/task/tasks')
  // Phase 3 / Task 3.4：`searchMessages` 通道已删（消息搜索改走 `platform.http`），
  // 这条同名往返用例随之删除；`getTasks` 的 op/channel 双名映射仍被覆盖。
})

test('R1.2: 未知 name 与未接线的 panel channel 都返回结构化错误，不再静默超时', async () => {
  const { api } = recordingApi()
  const callHandler = createHostCallHandler({ api })

  await assert.rejects(
    async () => await callHandler('__not_a_channel__', {}, {}),
    (error: unknown) => (error as { code?: string }).code === 'UNKNOWN_OP',
  )
  await assert.rejects(
    async () => await callHandler('ready', {}, {}),
    (error: unknown) =>
      (error as { code?: string }).code === 'UNKNOWN_OP' && /no host handler/.test((error as Error).message),
  )
  assert.equal(isHostHandleableName('ready'), true)
  assert.equal(isHostHandleableName('__not_a_channel__'), false)
})

test('R1.2: overrides 优先于 REST 路由，且覆盖全部 declared panel channel', async () => {
  const { api, requests } = recordingApi()
  const overrides = chatPanelStubOverrides()
  const callHandler = createHostCallHandler({ api, overrides })

  assert.deepEqual(await callHandler('ready', { a: 1 }, {}), { panel: 'ready', params: { a: 1 } })
  assert.equal(requests.length, 0, 'overrides must not hit HTTP')

  // Chat/crew panels answer CHAT_PANEL_CHANNELS; the settings + create-session
  // panels own the remaining seven (see `configPanelOverrides` /
  // `createSessionPanelOverrides` in chatWebView.ts), so nothing stays unwired.
  // `setTheme` belongs here too: `broca.theme` is the durable theme copy that
  // survives Reload Window (webview `setState` is per-panel).
  // Order follows `incomingChannelNames` (protocol table order), not this list:
  // `setTheme` closes the uplink table, hence right after `getConfig`.
  const SETTINGS_PANEL_CHANNELS = [
    'getConfig',
    'setTheme',
    'saveConfig',
    'getProviders',
    'getModels',
    'cancel',
    'browseWorkspace',
  ]
  const coverage = hostHandlerCoverage({ api, overrides })
  assert.deepEqual(coverage.panel, CHAT_PANEL_CHANNELS)
  assert.deepEqual(coverage.unwired, SETTINGS_PANEL_CHANNELS)
  // Phase 4 / Task 4.1：68 → 61（再删 7 条零消费者 passthrough op 的上行名额）。
  // 死代码清理：61 → 59（`updateAgentStatus` / `getAgentConfigs` 无后端路由，已删）。
  assert.equal(coverage.rest.length, 59)

  const allOverrides: HostOverrides = { ...overrides }
  const full = createHostCallHandler({ api, overrides: allOverrides })
  for (const name of SETTINGS_PANEL_CHANNELS) {
    await assert.rejects(
      async () => await full(name, {}, {}),
      (error: unknown) => (error as { code?: string }).code === 'UNKNOWN_OP',
    )
  }
})

test('R1.2: buildRestRequest 处理路径别名/编码/query 与 body', () => {
  assert.deepEqual(buildRestRequest('getSession', { session_id: 's1' }), {
    method: 'GET',
    url: '/session/s1',
    params: {},
  })
  assert.deepEqual(buildRestRequest('getSessionTurns', { sessionId: 's1', skip: 0 }), {
    method: 'GET',
    url: '/session/s1/turns',
    params: { skip: 0 },
  })
  assert.deepEqual(buildRestRequest('getConfigDetail', { filename: 'a b.yaml', workspace: '/w' }), {
    method: 'GET',
    url: '/crews/configs/a%20b.yaml',
    params: { workspace: '/w' },
  })
  // 会话列表的「只看当前项目」：webview 的 workspace 必须原样成为 query 参数，
  // 否则宿主这一层会把筛选悄悄吞掉（列表看起来没筛）。
  assert.deepEqual(buildRestRequest('getSessions', { skip: 0, limit: 20, keyword: 'k', workspace: '/ws/p' }), {
    method: 'GET',
    url: '/session/sessions',
    params: { skip: 0, limit: 20, keyword: 'k', workspace: '/ws/p' },
  })
  assert.deepEqual(buildRestRequest('updateTask', { task_id: 't1', title: 'T' }), {
    method: 'PUT',
    url: '/task/t1',
    data: { title: 'T' },
  })
  assert.throws(
    () => buildRestRequest('getSession', {}),
    (error: unknown) => (error as { code?: string }).code === 'VALIDATION_ERROR',
  )
})

test('只有 protocol envelope 会被宿主处理；legacy 形状被拒', async () => {
  assert.equal(isEnvelopeMessage({ id: 'r1', kind: 'call', name: 'fetchTasks', params: {} }), true)
  assert.equal(isEnvelopeMessage({ id: 'r1', kind: 'call', ok: true, data: null }), false)
  assert.equal(isEnvelopeMessage({ type: 'sendMessage', payload: {} }), false)
  assert.equal(isEnvelopeMessage(null), false)

  const posted: Envelope[] = []
  const { api } = recordingApi()
  const router = createHostMessageRouter({
    api,
    overrides: chatPanelStubOverrides(),
    post: (envelope) => posted.push(envelope),
  })

  assert.equal(await router.handleMessage({ type: 'sendMessage', payload: { text: 'hi' } }), 'rejected')
  assert.equal(posted.length, 0, 'non-envelopes must not be dispatched')

  assert.equal(await router.handleMessage({ id: 'req-1', kind: 'call', name: 'fetchTasks', params: {} }), 'envelope')
  assert.equal(posted.length, 1)
  assert.ok('ok' in posted[0] && posted[0].ok === true)
})

test('R1.2: 5 个 onDidReceiveMessage 入口都先过 router.handleMessage', () => {
  // vitest rewrites import.meta.url to http://, so resolve from the project
  // cwd installed by scripts/frontend/vitest-setup.mjs (never a real home/port).
  const sourcePath = [
    resolve(process.cwd(), 'src/extension/chatWebView.ts'),
    resolve(process.cwd(), 'broca-vscode/src/extension/chatWebView.ts'),
  ].find((candidate) => existsSync(candidate))
  assert.ok(sourcePath, 'chatWebView.ts must be found from the configured project root')
  const source = readFileSync(sourcePath, 'utf8')
  const entries = source.match(/onDidReceiveMessage\(/g) ?? []
  assert.equal(entries.length, 5, 'chatWebView must keep exactly 5 message entries')
  // Each entry awaits its own router (`router`, `configRouter`, `crewRouter`,
  // `createSessionRouter`, 以及空状态面板的 `router`); comments mentioning the call are not matched.
  // 第 5 个入口是 `openEmptyChat()` 的空状态面板（Task 1.1）：它同样必须走
  // `createPanelRouter()` 产出的 router，否则空页面的 draft/refresh 上行会被静默丢弃。
  const routed = source.match(/await [A-Za-z]+\.handleMessage\(/g) ?? []
  assert.equal(routed.length, 5, 'every onDidReceiveMessage entry must call router.handleMessage()')
  const routers = source.match(/this\.createPanelRouter\(/g) ?? []
  assert.equal(routers.length, 5, 'every entry builds its router from createPanelRouter()')
  assert.ok(
    source.includes('createHostMessageRouter('),
    'chatWebView must consume ChannelBridge through createHostMessageRouter',
  )
})

// ---------------------------------------------------------------------------
// `httpRequest` — 宿主端的 `platform.http`（Task 1.3）
// ---------------------------------------------------------------------------

interface WireApi {
  readonly api: { client: { request(config: HostAxiosRequest): Promise<{ data: unknown; status?: number }> } }
  readonly requests: HostAxiosRequest[]
}

/** Answers with a fixed `{status, data}` (or throws) and records every axios config. */
function wireApi(status: number, data: unknown, thrown?: Error): WireApi {
  const requests: HostAxiosRequest[] = []
  return {
    requests,
    api: {
      client: {
        async request(config: HostAxiosRequest) {
          requests.push(config)
          if (thrown) throw thrown
          return { data, status }
        },
      },
    },
  }
}

test('R2.4: httpRequest 已声明且可解析，由宿主的 http 桶回答（不占 REST 分母、不是 unwired）', () => {
  assert.equal(HTTP_REQUEST_CHANNEL, 'httpRequest')
  assert.ok(incomingChannelNames.includes(HTTP_REQUEST_CHANNEL), 'httpRequest must be an incoming channel')
  assert.equal(resolveChannel(HTTP_REQUEST_CHANNEL).direction, 'webview→extension')
  assert.equal(isHostHandleableName(HTTP_REQUEST_CHANNEL), true)

  const { api } = recordingApi()
  const coverage = hostHandlerCoverage({ api })
  assert.deepEqual(coverage.http, [HTTP_REQUEST_CHANNEL])
  assert.equal(coverage.unwired.includes(HTTP_REQUEST_CHANNEL), false, 'httpRequest must not be unwired')
  // Phase 4 / Task 4.1：68 → 61（再删 7 条零消费者 passthrough op 的上行名额）。
  // 死代码清理：61 → 59（`updateAgentStatus` / `getAgentConfigs` 无后端路由，已删）。
  assert.equal(coverage.rest.length, 59, 'httpRequest must not inflate the REST uplink denominator')
})

test('R2.4: http_request_rejects_absolute_url — 非法 path 在发请求前被拒（0 次 api.client.request）', async () => {
  const { api, requests } = wireApi(200, { code: 200, data: {} })
  await assert.rejects(
    async () => await handleHttpRequest(api, { method: 'GET', path: 'https://evil/x' }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'VALIDATION_ERROR')
      assert.match((error as Error).message, /invalid http request/)
      return true
    },
  )
  // 同一处理器对 `//evil` / `..` 段同样拒绝 —— 两端共用 `normalizeHostHttpRequest`
  for (const path of ['//evil/x', '/a/../b', '/x#frag', 'session/s1']) {
    await assert.rejects(
      async () => await handleHttpRequest(api, { method: 'GET', path }),
      (error: unknown) => (error as { code?: string }).code === 'VALIDATION_ERROR',
      `${path} must be rejected`,
    )
  }
  assert.equal(requests.length, 0, '非法 path 不得触达 transport')
})

test('R2.4: httpRequest 用 rawEnvelope 取回整个信封（HTTP 200 + code 500 不被当成成功）', async () => {
  const { api, requests } = wireApi(200, { code: 500, msg: 'boom', data: null })
  const wire = await createHostCallHandler({ api })(
    HTTP_REQUEST_CHANNEL,
    { method: 'GET', path: '/session/s1/stats', query: { limit: 20 } },
    {},
  )
  assert.deepEqual(requests[0], {
    method: 'GET',
    url: '/session/s1/stats',
    params: { limit: '20' },
    data: undefined,
    timeout: 12000,
    rawEnvelope: true,
  })
  assert.deepEqual(wire, { code: 500, status: 200, message: 'boom', data: null })
})

test('R2.4: httpRequest 传输层失败 → status 0 的 wire（不 reject 成 UNKNOWN_OP）', async () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  const { api } = wireApi(0, undefined, refused)
  assert.deepEqual(await handleHttpRequest(api, { method: 'DELETE', path: '/session/s1' }), {
    code: 0,
    status: 0,
    message: 'connect ECONNREFUSED',
    data: undefined,
  })
})

test('R2.4: httpRequest 传输层 4xx 带 response → 原样信封（业务码不被吞成 500）', async () => {
  const notFound = Object.assign(new Error('Request failed with status code 404'), {
    response: { status: 404, data: { code: 404, msg: 'no such session' } },
  })
  const { api } = wireApi(0, undefined, notFound)
  assert.deepEqual(await handleHttpRequest(api, { method: 'GET', path: '/session/nope' }), {
    code: 404,
    status: 404,
    message: 'no such session',
    data: undefined,
  })
})
