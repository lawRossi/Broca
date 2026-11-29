import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ERROR_CODES,
  messageEvent,
  ProtocolError,
  restOperations,
  socketLifecycleEvents,
  socketMessageEvents,
} from '@broca/protocol'
import {
  generateContractTests,
  type ContractAdapter,
  type ContractObservation,
  type ContractScenario,
} from '@broca/protocol/testing'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
const del = vi.fn()

vi.mock('@/platform/http', () => ({
  default: { get, post, put, delete: del },
  http: { get, post, put, delete: del },
}))

const emit = vi.fn((_event: unknown, _payload?: unknown, ack?: (r?: unknown) => void) => ack?.({}))
const on = vi.fn((event: unknown, handler?: (...args: unknown[]) => void) => {
  if (event === socketLifecycleEvents.connect.name) handler?.()
})
const once = vi.fn()
const socket = {
  on,
  once,
  emit,
  connected: true,
  connect: vi.fn(),
  disconnect: vi.fn(),
}

vi.mock('socket.io-client', () => ({ io: () => socket }))

// 4.1: upload now goes through the protocol apiClient (http.post), not @/api facade.
const uploadResponse = {
  name: 'a.txt',
  path: 'p',
  local_path: '/tmp/p',
  url: 'u',
  size: 1,
  type: 'text/plain',
  sha256: 'h',
}

vi.mock('@/platform/asrClient', () => ({
  asrClient: {
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
  },
}))

describe('Task 3.4 Web platform adapters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({})
    post.mockResolvedValue({})
    put.mockResolvedValue({})
    del.mockResolvedValue({})
    localStorage.clear()
  })

  it('interpolates encoded path placeholders from snake_case params', async () => {
    const { interpolatePath } = await import('@/platform/apiClient')
    const path = restOperations.getConfigDetail.path
    expect(interpolatePath(path, { filename: 'a b.yaml' })).toBe(
      path.replace('${encodeURIComponent(filename)}', 'a%20b.yaml'),
    )
  })

  it('splits path params from query params using the protocol descriptor', async () => {
    const { apiClient } = await import('@/platform/apiClient')
    const descriptor = restOperations.getSessionAgents
    await apiClient.call('getSessionAgents', { session_id: 's-1', skip: 5 }, { silent: true })
    expect(get).toHaveBeenCalledWith(descriptor.path.replace('${sessionId}', 's-1'), {
      silent: true,
      params: { skip: 5 },
    })
  })

  it('strips path params from mutation bodies', async () => {
    const { apiClient } = await import('@/platform/apiClient')
    const descriptor = restOperations.updateSession
    await apiClient.call('updateSession', { session_id: 's-1', description: 'd' })
    expect(put).toHaveBeenCalledWith(descriptor.path.replace('${sessionId}', 's-1'), { description: 'd' }, {})
  })

  it('sends the editFile path in the URL and only content in the body', async () => {
    // `/files/edit` 的 path 是 query 参数（后端 `PUT /files/edit?path=…` + body `{content}`）。
    // PUT 没有非 body 参数的传输通道，所以 path 必须由描述符带进 URL；否则它会作为 body
    // 字段发出去、后端收不到 query 而 422 —— 这正是「编辑能力回退」里的暗坑。
    const { apiClient } = await import('@/platform/apiClient')
    await apiClient.call('editFile', { path: '/ws/a b.md', content: 'hi' })
    expect(put).toHaveBeenCalledWith('/files/edit?path=%2Fws%2Fa%20b.md', { content: 'hi' }, {})
  })

  it('resolves getRunners through the protocol table (RunnerStats)', async () => {
    const { apiClient } = await import('@/platform/apiClient')
    const stats = { total_runners: 1, max_concurrent: 2, available_slots: 1, by_status: {}, runners: [] }
    get.mockResolvedValueOnce(stats)
    await expect(apiClient.call('getRunners', undefined)).resolves.toEqual(stats)
    expect(get).toHaveBeenCalledWith(restOperations.getRunners.path, { params: {} })
  })

  it('uses registry event names for socket transport', async () => {
    const { BrocaSocketClient } = await import('@/platform/realtime')
    const client = new BrocaSocketClient({ serverUrl: 'ws://x', clientType: 'web', clientId: 'c1' })
    await client.connect()
    expect(on).toHaveBeenCalledWith(socketLifecycleEvents.connect.name, expect.any(Function))
    expect(on).toHaveBeenCalledWith(messageEvent.name, expect.any(Function))
    await client.sendUserMessage({ messageId: 'm1', content: 'hi' })
    expect(emit).toHaveBeenCalledWith(
      messageEvent.name,
      expect.objectContaining({
        message_id: 'm1',
        message_type: socketMessageEvents.user_message.name,
      }),
      expect.any(Function),
    )
    await client.subscribe('s1')
    expect(emit).toHaveBeenCalledWith(
      socketLifecycleEvents.subscribe.name,
      { subscription: 's1' },
      expect.any(Function),
    )
  })

  it('webStorage mirrors values into legacy keys (C14)', async () => {
    const { webStorage } = await import('@/platform/storage')
    webStorage.set('displayMode', 'compact', { legacyKeys: ['oldDisplayMode'] })
    expect(webStorage.get('displayMode')).toBe('compact')
    expect(localStorage.getItem('oldDisplayMode')).toBe('compact')
    webStorage.remove('displayMode')
    expect(webStorage.get('displayMode')).toBeNull()
  })

  it('hostBridge.uploadFile forwards files through the protocol upload op', async () => {
    post.mockResolvedValue(uploadResponse)
    get.mockResolvedValue({ storage: undefined })
    const { webHostBridge } = await import('@/platform/hostBridge')
    await webHostBridge.uploadFile({ name: 'a.txt', content: 'abc', path: 'dir/a.txt' })
    const postCall = post.mock.calls.find((args) => args[0] === restOperations.uploadFile.path)
    expect(postCall).toBeDefined()
    const form = postCall?.[1] as FormData
    expect(form.get('path')).toBe('dir/a.txt')
    expect(form.get('file')).toBeInstanceOf(Blob)
  })
})

// ---------------------------------------------------------------------------
// Task R2.1 — the shared contract generator drives the real Web apiClient
// ---------------------------------------------------------------------------
//
// `@/platform/http` is mocked (the network boundary only, exactly as the rest of this
// file does), so every case still exercises the real `platform/apiClient.ts`: protocol
// table lookup, `${...}` interpolation, query/body split, `FormData` passthrough and
// error propagation. No case trusts a constant `{ ok: true }` body.

function createWebContractAdapter(scenario: ContractScenario): ContractAdapter {
  const observations: ContractObservation[] = []

  const record = (wire: string, payload: unknown) => {
    observations.push({ transport: 'http', wire, payload: (payload ?? {}) as Record<string, unknown> })
  }
  /** Payload derived from the request, so a dropped param cannot pass. */
  const respond = (wire: string, payload: unknown) => ({ echo: wire, params: payload ?? null })
  const failure = () => {
    // The shared http interceptor maps 401 → ProtocolError('UNAUTHORIZED'); this mock
    // replays that documented transport code.
    throw new ProtocolError('UNAUTHORIZED', 'token expired')
  }

  get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
    const wire = `GET ${url}`
    record(wire, config?.params)
    if (scenario === 'error') failure()
    if (scenario === 'timeout') return await new Promise<never>(() => {})
    return respond(wire, config?.params)
  })
  post.mockImplementation(async (url: string, body?: unknown) => {
    const wire = `POST ${url}`
    record(wire, body)
    if (scenario === 'error') failure()
    if (scenario === 'timeout') return await new Promise<never>(() => {})
    return respond(wire, body)
  })
  put.mockImplementation(async (url: string, body?: unknown) => {
    const wire = `PUT ${url}`
    record(wire, body)
    if (scenario === 'error') failure()
    if (scenario === 'timeout') return await new Promise<never>(() => {})
    return respond(wire, body)
  })
  del.mockImplementation(async (url: string, config?: { data?: unknown }) => {
    const wire = `DELETE ${url}`
    record(wire, config?.data)
    if (scenario === 'error') failure()
    if (scenario === 'timeout') return await new Promise<never>(() => {})
    return respond(wire, config?.data)
  })

  return {
    label: 'Web apiClient',
    // axios owns the Web deadline; the test enforces the same bound so a hanging transport
    // surfaces a bounded TIMEOUT instead of a silent hang.
    failureCodes: { error: 'UNAUTHORIZED', timeout: 'TIMEOUT' },
    reset() {
      observations.length = 0
    },
    observed() {
      return observations
    },
    async call(op: string, params: unknown) {
      const { apiClient } = await import('@/platform/apiClient')
      const pending = apiClient.call(op as never, (params ?? {}) as never)
      if (scenario !== 'timeout') return await pending
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ProtocolError('TIMEOUT', `${op} deadline exceeded`)), 10)
      })
      try {
        return await Promise.race([pending, deadline])
      } finally {
        if (timer) clearTimeout(timer)
      }
    },
  }
}

describe('Task R2.1 shared contract cases → real Web apiClient', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  const cases = generateContractTests({
    surface: 'protocol',
    adapter: (scenario) => createWebContractAdapter(scenario),
  })

  it('generates success/error/timeout for every REST op plus protocol-level cases', () => {
    const successes = cases.filter((testCase) => testCase.scenario === 'success')
    expect(successes.length).toBe(Object.keys(restOperations).length)
    expect(cases.length).toBeGreaterThanOrEqual(successes.length * 3 + ERROR_CODES.length + 2)
  })

  for (const testCase of cases) {
    it(testCase.name, async () => {
      await testCase.run()
    })
  }
})
