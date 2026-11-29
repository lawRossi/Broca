/**
 * Web HTTP 传输回归（R3.4 覆盖率补测）。
 *
 * `http.ts`（44 行 / 9%）承载四条跨端契约：Bearer 注入、code=200 解包、silent 静默、
 * 401 清 token 并跳登录。这里用自定义 axios adapter 模拟响应，不起真实服务。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

const toastError = vi.fn()
const toastWarning = vi.fn()
vi.mock('@broca/ui', () => ({
  toast: { error: toastError, info: vi.fn(), warning: toastWarning, success: vi.fn() },
}))
const push = vi.fn(async () => {})
/** Current route the mocked router reports (drives the "already on /auth" check). */
const currentRoute = { value: { path: '/chat' } }
vi.mock('@/router', () => ({
  default: {
    push: (...args: unknown[]) => push(...(args as [])),
    get currentRoute() {
      return currentRoute
    },
  },
}))

const { default: http } = await import('@/platform/http')
const { AUTH_ROUTE } = await import('@/platform/constants')
const { clearSessionExpired, isSessionExpired } = await import('@/platform/authSession')
const { authStorageKeys, legacyAuthStorageKeys, restOperations } = await import('@broca/protocol')

const TOKEN_KEY = authStorageKeys.token
const USER_ID_KEY = authStorageKeys.userId
const USERNAME_KEY = authStorageKeys.username
const LEGACY_TOKEN_KEY = legacyAuthStorageKeys.token
const LOCAL_LOGIN = restOperations.localLogin.path
const LOGIN = restOperations.login.path

type AdapterConfig = { headers?: Record<string, string>; silent?: boolean; url?: string }

let adapter: Mock<(config: AdapterConfig) => Promise<unknown>>
/** The handler the adapter runs for the next request; keeps `config` realistic. */
let responder: (config: AdapterConfig) => Promise<unknown>

function respondWith(payload: unknown): void {
  responder = async (config) => ({ data: payload, status: 200, statusText: 'OK', headers: {}, config })
}

function failWith(error: Record<string, unknown>): void {
  responder = async (config) => {
    throw { ...error, config: { ...config, ...(error.config as object) } }
  }
}

describe('web http interceptors', () => {
  beforeEach(() => {
    localStorage.clear()
    clearSessionExpired()
    toastError.mockClear()
    toastWarning.mockClear()
    push.mockClear()
    currentRoute.value.path = '/chat'
    adapter = vi.fn(async (config: AdapterConfig) => responder(config))
    http.defaults.adapter = adapter as never
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('injects the bearer token into every request', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-1')
    respondWith({ code: 200, data: { ok: true } })

    await expect(http.get('/things')).resolves.toEqual({ ok: true })
    const config = adapter.mock.calls[0]![0]
    expect(config.headers?.Authorization).toBe('Bearer tok-1')
  })

  it('falls back to the legacy token key for a pre-upgrade session (C14)', async () => {
    localStorage.setItem(LEGACY_TOKEN_KEY, 'legacy-tok')
    respondWith({ code: 200, data: { ok: true } })

    await expect(http.get('/things')).resolves.toEqual({ ok: true })
    const config = adapter.mock.calls[0]![0]
    expect(config.headers?.Authorization).toBe('Bearer legacy-tok')
  })

  it('omits the header when no token is stored', async () => {
    respondWith({ code: 200, data: null })
    await http.get('/things')
    expect(adapter.mock.calls[0]![0].headers?.Authorization).toBeUndefined()
  })

  it('forces silent mode for the local-login op even if the caller did not ask', async () => {
    respondWith({ code: 200, data: {} })
    await http.post(LOCAL_LOGIN, { username: 'a' })
    expect(adapter.mock.calls[0]![0].silent).toBe(true)
  })

  it('unwraps code=200 envelopes and toasts an error otherwise', async () => {
    respondWith({ code: 200, data: { value: 1 } })
    await expect(http.get('/a')).resolves.toEqual({ value: 1 })

    respondWith({ code: 500, msg: '业务失败' })
    await expect(http.get('/b')).rejects.toThrow('业务失败')
    expect(toastError).toHaveBeenCalledWith('业务失败')

    respondWith({ code: 400 })
    await expect(http.get('/c')).rejects.toThrow('请求失败')
    expect(toastError).toHaveBeenCalledWith('请求失败')
  })

  it('silent requests never toast, even on a business error', async () => {
    respondWith({ code: 500, msg: '后台轮询失败' })
    await expect(http.get('/poll', { silent: true } as never)).rejects.toThrow('后台轮询失败')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a business error on the local-login op stays silent', async () => {
    respondWith({ code: 500, msg: '用户名或密码错误' })
    await expect(http.post(LOCAL_LOGIN, {})).rejects.toThrow('用户名或密码错误')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('401 clears credentials, redirects to /auth and rejects with UNAUTHORIZED', async () => {
    localStorage.setItem(TOKEN_KEY, 't')
    localStorage.setItem(USER_ID_KEY, 'u')
    localStorage.setItem(USERNAME_KEY, 'n')
    localStorage.setItem(LEGACY_TOKEN_KEY, 't')
    failWith({ config: { url: '/api/things' }, response: { status: 401, data: { detail: 'token expired' } } })

    await expect(http.get('/things')).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'token expired' })
    // Regression: only the legacy aliases were erased, `broca_auth_token` survived,
    // so `userSlice.init()` restored a dead session and bounced back to /chat.
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
    expect(localStorage.getItem(USER_ID_KEY)).toBeNull()
    expect(localStorage.getItem(USERNAME_KEY)).toBeNull()
    expect(localStorage.getItem(LEGACY_TOKEN_KEY)).toBeNull()
    expect(push).toHaveBeenCalledWith(AUTH_ROUTE)
  })

  it('401 opens the toast squelch window so the failure burst stays quiet', async () => {
    failWith({ config: { url: '/api/sessions' }, response: { status: 401, data: {} } })
    expect(isSessionExpired()).toBe(false)
    await expect(http.get('/sessions')).rejects.toBeTruthy()
    expect(isSessionExpired()).toBe(true)

    // The next real answer proves the session again.
    respondWith({ code: 200, data: null })
    await http.get('/things')
    expect(isSessionExpired()).toBe(false)
  })

  it('a burst of 401s redirects and speaks exactly once', async () => {
    failWith({ config: { url: '/api/sessions' }, response: { status: 401, data: {} } })
    await Promise.all([
      http.get('/sessions').catch(() => undefined),
      http.get('/messages').catch(() => undefined),
      http.get('/turns').catch(() => undefined),
      http.get('/runner').catch(() => undefined),
    ])
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith(AUTH_ROUTE)
    // One actionable message instead of the per-view toast wall.
    expect(toastWarning).toHaveBeenCalledTimes(1)
    expect(toastWarning).toHaveBeenCalledWith('登录已过期，请重新登录')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('does not re-redirect when the shell is already on /auth', async () => {
    currentRoute.value.path = AUTH_ROUTE
    failWith({ config: { url: '/api/sessions' }, response: { status: 401, data: {} } })
    await expect(http.get('/sessions')).rejects.toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it.each([
    ['the login op', () => LOGIN],
    ['the local-login op', () => LOCAL_LOGIN],
  ])('401 on %s is bad credentials, not an expired session', async (_label, url) => {
    localStorage.setItem(TOKEN_KEY, 'keep-me')
    failWith({ config: { url: url() }, response: { status: 401, data: { detail: '用户名或密码错误' } } })

    await expect(http.post(url(), {})).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: '用户名或密码错误' })
    // The shell must not be logged out because of one wrong password.
    expect(localStorage.getItem(TOKEN_KEY)).toBe('keep-me')
    expect(push).not.toHaveBeenCalled()
    expect(isSessionExpired()).toBe(false)
  })

  it('401 without a detail message falls back to the Chinese default', async () => {
    failWith({ config: {}, response: { status: 401, data: {} } })
    await expect(http.get('/x')).rejects.toMatchObject({ message: '登录已过期' })
  })

  it.each([
    [403, '拒绝访问'],
    [404, '请求地址不存在'],
    [500, '服务器内部错误，请稍后重试'],
  ])('status %i toasts the default copy when the server is silent', async (status, copy) => {
    failWith({ config: {}, response: { status, data: {} } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith(copy)
  })

  it('uses msg/detail/message from the error body when present', async () => {
    failWith({ config: {}, response: { status: 403, data: { msg: '缺少权限' } } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('缺少权限')

    toastError.mockClear()
    failWith({ config: {}, response: { status: 404, data: { message: '不存在' } } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('不存在')

    toastError.mockClear()
    failWith({ config: {}, response: { status: 418, data: { detail: '茶壶' } } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('茶壶')
  })

  it('unknown statuses show the raw body msg or the network fallback', async () => {
    failWith({ config: {}, response: { status: 418, data: { msg: '怪状态' } } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('怪状态')

    toastError.mockClear()
    failWith({ config: {}, response: { status: 418, data: {} } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('网络连接失败')
  })

  it('silent 4xx/5xx responses stay quiet', async () => {
    for (const status of [403, 404, 500, 418]) {
      failWith({ response: { status, data: { detail: 'x' } } })
      await expect(http.get('/x', { silent: true } as never)).rejects.toBeTruthy()
    }
    expect(toastError).not.toHaveBeenCalled()
  })

  it('network failures without a response toast the connectivity hint', async () => {
    failWith({ config: {}, request: {} })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('网络连接失败，请检查网络设置')

    toastError.mockClear()
    failWith({ request: {} })
    await expect(http.get('/x', { silent: true } as never)).rejects.toBeTruthy()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('error bodies that are plain strings are surfaced verbatim', async () => {
    failWith({ config: {}, response: { status: 500, data: '纯文本错误' } })
    await expect(http.get('/x')).rejects.toBeTruthy()
    expect(toastError).toHaveBeenCalledWith('纯文本错误')
  })
})
