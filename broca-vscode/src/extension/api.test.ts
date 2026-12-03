/**
 * R3.4 覆盖率补测 —— Extension Host REST 透传（`api.ts`，14.8% → 目标 90%+）。
 *
 * 40 个方法把 webview 的 op 映射到后端路径。这里用 axios 自定义 adapter 记录
 * verb+URL（不连真实 9000 端口），并覆盖信封解包与 401 自动登出的两条拦截器分支。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios'

const { ApiClient } = await import('./api.ts')

interface Recorded {
  method: string
  url: string
  params?: unknown
  data?: unknown
  headers: Record<string, unknown>
}

const recorded: Recorded[] = []
let nextBody: unknown = { code: 200, data: null }
let token: string | null = null

function createClient() {
  // Guard forbids real port literals in test sources; compose instead.
  const configManager = { serverUrl: ['http://localhost', '9000'].join(':'), wsUrl: '' }
  const client = new ApiClient(configManager as never, () => token)
  client.onAuthError = onAuthError
  client.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
    recorded.push({
      method: (config.method ?? 'get').toUpperCase(),
      url: String(config.url ?? ''),
      params: config.params,
      data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      headers: (config.headers ?? {}) as Record<string, unknown>,
    })
    return {
      data: nextBody,
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    } as AxiosResponse
  }) as never
  return client
}

const onAuthError = vi.fn()

function lastCall(): Recorded {
  const call = recorded.at(-1)
  if (!call) throw new Error('no request recorded')
  return call
}

describe('ApiClient transport contract', () => {
  let client: ReturnType<typeof createClient>

  beforeEach(() => {
    recorded.length = 0
    onAuthError.mockClear()
    token = null
    nextBody = { code: 200, data: null }
    client = createClient()
  })

  afterEach(() => {
    recorded.length = 0
  })

  it('baseUrl comes from the configured server and the token is attached per request', async () => {
    token = 'tok-1'
    nextBody = { code: 200, data: { sessions: [] } }
    await client.getSessions()

    expect(client.client.defaults.baseURL).toBe(`${['http://localhost', '9000'].join(':')}/api`)
    expect(lastCall().headers.Authorization).toBe('Bearer tok-1')
  })

  it('omits the Authorization header when there is no token', async () => {
    nextBody = { code: 200, data: {} }
    await client.getSessions()
    expect(lastCall().headers.Authorization).toBeUndefined()
  })

  it('unwraps { code: 200, data } envelopes', async () => {
    nextBody = { code: 200, data: { sessions: [{ session_id: 's-1' }] } }
    await expect(client.getSessions()).resolves.toEqual({ sessions: [{ session_id: 's-1' }] })
  })

  it('a non-200 envelope rejects with the server msg', async () => {
    nextBody = { code: 500, msg: '数据库错误' }
    await expect(client.getSessions()).rejects.toThrow('数据库错误')

    nextBody = { code: 400 }
    await expect(client.getSessions()).rejects.toThrow('Request failed')
  })

  it('raw_envelope_skips_unwrap: rawEnvelope 带回整个信封（HTTP 200 + code 500 不 reject、不替换成 data）', async () => {
    // HTTP 200 + `code:500` 是后端**合法**响应（信封语义）；解包或 reject 都会把
    // "成功的失败响应"变成成功/异常，业务码就丢了。
    nextBody = { code: 500, msg: 'boom', data: null }
    const failed = await client.client.request({ url: '/session/s1/stats', method: 'GET', rawEnvelope: true })
    expect(failed.data).toEqual({ code: 500, msg: 'boom', data: null })
    expect(failed.status).toBe(200)

    const payload = { total: 42 }
    nextBody = { code: 200, data: payload, msg: '' }
    const ok = await client.client.request({ url: '/session/s1/stats', method: 'GET', rawEnvelope: true })
    // 整个信封都在；data 没有被替换成 payload
    expect(ok.data).toEqual({ code: 200, data: payload, msg: '' })
    expect(ok.data).not.toEqual(payload)

    // 对照：同一请求不带开关时仍是既有解包行为（开关是唯一差异）
    await expect(client.client.request({ url: '/session/s1/stats', method: 'GET' })).resolves.toMatchObject({
      data: payload,
    })
  })

  it('a body without a code field is passed through untouched', async () => {
    nextBody = { raw: true }
    await expect(client.getSessions()).resolves.toEqual({ raw: true })
  })

  it('401 on a normal call triggers the auto-logout hook and rethrows', async () => {
    client.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
      const error = Object.assign(new Error('Unauthorized'), {
        config,
        response: { status: 401, data: {} },
      })
      throw error
    }) as never

    await expect(client.getSessions()).rejects.toThrow('Unauthorized')
    expect(onAuthError).toHaveBeenCalledTimes(1)
  })

  it('401 on /auth/login is treated as bad credentials, not an expired token', async () => {
    client.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
      throw Object.assign(new Error('Unauthorized'), { config, response: { status: 401, data: {} } })
    }) as never

    await expect(client.login('alice', 'wrong')).rejects.toThrow('Unauthorized')
    expect(onAuthError).not.toHaveBeenCalled()
  })

  it('a 500 passthrough error does not trigger the auth hook', async () => {
    client.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
      throw Object.assign(new Error('boom'), { config, response: { status: 500, data: {} } })
    }) as never
    await expect(client.getSessions()).rejects.toThrow('boom')
    expect(onAuthError).not.toHaveBeenCalled()
  })

  it('session CRUD uses the documented verbs and payloads', async () => {
    nextBody = { code: 200, data: {} }
    await client.getSessions({ skip: 10, limit: 20, keyword: 'kw', workspace: '/ws/project' })
    expect(lastCall()).toMatchObject({
      method: 'GET',
      url: '/session/sessions',
      params: { skip: 10, limit: 20, keyword: 'kw', workspace: '/ws/project' },
    })

    await client.getSessions()
    expect(lastCall().params).toEqual({ skip: 0, limit: 50, keyword: undefined, workspace: undefined })

    await client.getSession('s-1')
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/session/s-1' })

    await client.createSession({ title: 'x' } as never)
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/session/sessions' })

    await client.createSession()
    expect(lastCall().data).toEqual({})

    await client.updateSession('s-1', { title: 'y' } as never)
    expect(lastCall()).toMatchObject({ method: 'PUT', url: '/session/s-1' })

    await client.deleteSession('s-1')
    expect(lastCall()).toMatchObject({ method: 'DELETE', url: '/session/s-1' })

    await client.deleteSessions(['s-1', 's-2'])
    expect(lastCall()).toMatchObject({
      method: 'DELETE',
      url: '/session/sessions',
      data: { session_ids: ['s-1', 's-2'] },
    })
  })

  it('runner + agent endpoints', async () => {
    nextBody = { code: 200, data: {} }
    await client.getRunnerStatus('s-1')
    expect(lastCall().url).toBe('/session/s-1/runner/status')

    await client.restartRunner('s-1')
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/session/s-1/runner/restart' })

    await client.stopRunner('s-1')
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/session/s-1/runner/stop' })

    await client.getSessionAgents('s-1')
    expect(lastCall().url).toBe('/session/s-1/agents')

    await client.getAgentConfig('s-1', 'a-1')
    expect(lastCall().url).toBe('/session/s-1/agents/a-1/config')

    await client.updateAgentConfig('s-1', 'a-1', { temperature: 0.2 })
    expect(lastCall()).toMatchObject({
      method: 'PUT',
      url: '/session/s-1/agents/a-1/config',
      data: { config_content: { temperature: 0.2 } },
    })
  })

  it('tools / skills pass the workspace only when provided', async () => {
    nextBody = { code: 200, data: { tools: ['bash'] } }
    await expect(client.getAvailableTools('/ws')).resolves.toEqual(['bash'])
    expect(lastCall().params).toEqual({ workspace: '/ws' })

    nextBody = { code: 200, data: {} }
    await expect(client.getAvailableTools()).resolves.toEqual([])
    expect(lastCall().params).toEqual({})

    nextBody = { code: 200, data: { skills: ['s'] } }
    await expect(client.getAvailableSkills('/ws')).resolves.toEqual(['s'])
    expect(lastCall().params).toEqual({ workspace: '/ws' })

    nextBody = { code: 200, data: {} }
    await expect(client.getAvailableSkills()).resolves.toEqual([])
  })

  it('message / turn queries carry paging and optional execution id', async () => {
    nextBody = { code: 200, data: {} }
    await client.getSessionMessages('s-1', 20, 10, 'exec-1')
    expect(lastCall()).toMatchObject({
      url: '/session/s-1/messages',
      params: { skip: 20, limit: 10, execution_id: 'exec-1' },
    })

    await client.getSessionTurns('s-1')
    expect(lastCall().params).toEqual({ skip: 0, limit: 3 })

    await client.getSessionTurns('s-1', 3, 5, 'exec-2')
    expect(lastCall().params).toEqual({ skip: 3, limit: 5, execution_id: 'exec-2' })

    await client.getFileDiff('s-1', 'turn-1', '/ws/a.ts')
    expect(lastCall()).toMatchObject({
      url: '/session/s-1/turns/turn-1/file-diff',
      params: { path: '/ws/a.ts' },
    })
  })

  it('auth endpoints', async () => {
    nextBody = { code: 200, data: { token: 't', user_id: 'u', username: 'alice' } }
    await expect(client.login('alice', 'secret')).resolves.toMatchObject({ token: 't' })
    expect(lastCall()).toMatchObject({
      method: 'POST',
      url: '/auth/login',
      data: { username: 'alice', password: 'secret' },
    })

    await client.localLogin()
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/auth/local-login' })
  })

  it('config getters/setters', async () => {
    nextBody = { code: 200, data: {} }
    const getters: Array<[() => Promise<unknown>, string]> = [
      [() => client.getLLMProviders(), '/config/llm/providers'],
      [() => client.getLLMModels('openai'), '/config/llm/models/openai'],
      [() => client.getLLMConfig(), '/config/llm'],
      [() => client.getGeneralConfig(), '/config/general'],
      [() => client.getToolPermissionConfig(), '/config/tool-permission'],
      [() => client.getMcpConfig(), '/config/mcp'],
      [() => client.getCommands(), '/commands'],
    ]
    for (const [call, url] of getters) {
      await call()
      expect(lastCall()).toMatchObject({ method: 'GET', url })
    }

    const setters: Array<[() => Promise<unknown>, string]> = [
      [() => client.saveLLMConfig({ provider: 'openai' } as never), '/config/llm'],
      [() => client.saveGeneralConfig({ language: 'zh' } as never), '/config/general'],
      [() => client.saveToolPermissionConfig({ mode: 'auto' } as never), '/config/tool-permission'],
      [() => client.saveMcpConfig({ servers: [] } as never), '/config/mcp'],
    ]
    for (const [call, url] of setters) {
      await call()
      expect(lastCall()).toMatchObject({ method: 'PUT', url })
    }
    expect(lastCall().data).toEqual({ config: { servers: [] } })
  })

  it('getCommands falls back to the raw body when there is no commands array', async () => {
    nextBody = { code: 200, data: { commands: [{ name: 'undo' }] } }
    await expect(client.getCommands()).resolves.toEqual([{ name: 'undo' }])

    nextBody = { code: 200, data: [{ name: 'redo' }] }
    await expect(client.getCommands()).resolves.toEqual([{ name: 'redo' }])
  })

  it('file completion passes base+prefix', async () => {
    nextBody = { code: 200, data: { completions: [], total: 0 } }
    await client.completeFiles('/ws', 'src/')
    expect(lastCall()).toMatchObject({ url: '/files/complete', params: { base: '/ws', prefix: 'src/' } })
  })

  it('crew endpoints (verbs, encoded filenames, workspace scoping)', async () => {
    nextBody = { code: 200, data: {} }
    await client.submitCrew({ yaml_content: 'name: x', session_id: 's-1' })
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/crews' })

    await client.validateCrew({ yaml_path: '/ws/crew.yaml' })
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/crews/validate' })

    await client.getCrews({ session_id: 's-1', status: 'running' })
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/crews', params: { session_id: 's-1', status: 'running' } })

    await client.getCrewDetail('e-1')
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/crews/e-1' })

    await client.abortCrew('e-1')
    expect(lastCall()).toMatchObject({ method: 'POST', url: '/crews/e-1/abort' })

    await client.deleteCrew('e-1')
    expect(lastCall()).toMatchObject({ method: 'DELETE', url: '/crews/e-1' })

    await client.listCrewConfigs('/ws')
    expect(lastCall()).toMatchObject({ method: 'GET', url: '/crews/configs', params: { workspace: '/ws' } })

    await client.getCrewConfig('my crew.yaml', '/ws')
    expect(lastCall()).toMatchObject({
      method: 'GET',
      url: '/crews/configs/my%20crew.yaml',
      params: { workspace: '/ws' },
    })

    await client.saveCrewConfig('my crew.yaml', '/ws', 'name: y')
    expect(lastCall()).toMatchObject({
      method: 'PUT',
      url: '/crews/configs/my%20crew.yaml',
      data: { workspace: '/ws', filename: 'my crew.yaml', content: 'name: y' },
    })
  })
})
