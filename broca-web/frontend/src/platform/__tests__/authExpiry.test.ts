/**
 * Regression: 登录失效时 /chat 必须跳到 /auth，而不是弹一堆 toast。
 *
 * 原缺陷链条（线上复现）：
 *   1. `http.ts` 的 401 清理只删**旧别名**（`token` / `user_id` / `username`），
 *      而 `userSlice` 恢复会话读的是 `broca_auth_token` —— 凭证没被清掉；
 *   2. `init()` 把 `getUserInfo` 的失败吞成一条 warn，`isLoggedIn` 仍为 true；
 *   3. 路由守卫于是放行 `/chat`，Chat 视图并发发出 6 个请求（会话/消息/turn/
 *      runner/socket），每个都用自己的兜底文案弹 toast；
 *   4. Auth 页 `onMounted` 又看到 `isLoggedIn === true` 把用户推回 `/chat` —— 无限循环。
 *
 * 这里把「store + 传输层 + 反馈端口」按线上的装配方式接起来，断言：
 *   · 一次 401 之后 `isLoggedIn` 变 false（不再弹回 /chat）；
 *   · 随后的失败突发被静默（没有 toast 墙）；
 *   · 重新拿到 2xx 后静默窗口关闭，正常错误提示恢复。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const toasts = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() }
// Partial mock (`importOriginal`): only the toast/confirm sinks are faked. A wholesale
// replacement would hide every other export of `@broca/ui` from the shared barrels this
// test imports transitively (`@broca/features` re-exports `CAPABILITIES`, for instance).
vi.mock('@broca/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@broca/ui')>()),
  toast: toasts,
  confirm: async () => true,
}))

const push = vi.fn(async () => {})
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
const { webFeedback } = await import('@/platform/feedback')
const { AUTH_ROUTE } = await import('@/platform/constants')
const authSession = await import('@/platform/authSession')
const { apiClient } = await import('@/platform/apiClient')
const { webStorage } = await import('@/platform/storage')
const { useUserStore } = await import('@broca/features')
const { authStorageKeys, legacyAuthStorageKeys, providePlatform, resetPlatformForTests } =
  await import('@broca/protocol')
type AdapterConfig = { headers?: Record<string, string>; url?: string; silent?: boolean }

/** Everything the chat screen asks for on mount, in the order it asks. */
const CHAT_BOOT_OPS = ['getSessions', 'getMessages', 'getTurns', 'getRunnerStatus', 'getSession']

let status = 401

function installAdapter(): void {
  http.defaults.adapter = vi.fn(async (config: AdapterConfig) => {
    if (status === 401) {
      throw {
        config,
        response: { status: 401, data: { code: 401, msg: 'Unauthorized' } },
      }
    }
    return { data: { code: 200, data: {} }, status: 200, statusText: 'OK', headers: {}, config }
  }) as never
}

/**
 * The platform context exactly as `createWebPlatform()` wires it: the *real*
 * apiClient + http instance (so 401s run through the interceptors) and the real
 * storage/feedback ports. Only realtime is stubbed — no socket in jsdom.
 */
function provideWebLikePlatform(): void {
  providePlatform({
    platform: 'web',
    apiClient: apiClient as never,
    realtime: {
      async connect() {},
      on: () => () => {},
      onMessage: () => () => {},
      async emit() {
        return { ok: true } as never
      },
      subscribe: () => () => {},
      disconnect() {},
    },
    storage: webStorage,
    feedback: webFeedback,
    hostBridge: {} as never,
    http: {} as never,
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
      screenCapture: false,
    },
  })
}

describe('expired login on the chat screen', () => {
  beforeEach(() => {
    window.localStorage.clear()
    authSession.clearSessionExpired()
    setActivePinia(createPinia())
    resetPlatformForTests()
    provideWebLikePlatform()
    installAdapter()
    status = 401
    currentRoute.value.path = '/chat'
    vi.clearAllMocks()
  })

  afterEach(() => {
    authSession.clearSessionExpired()
    window.localStorage.clear()
    resetPlatformForTests()
  })

  it('logs the user out instead of restoring a dead session (no bounce back to /chat)', async () => {
    // A session that expired server-side: both key generations are present.
    window.localStorage.setItem(authStorageKeys.token, 'stale')
    window.localStorage.setItem(legacyAuthStorageKeys.token, 'stale')

    const user = useUserStore()
    // 1) the route guard runs `init()` → profile fetch 401s
    await user.init()

    expect(user.isLoggedIn).toBe(false)
    expect(user.token).toBeNull()
    expect(window.localStorage.getItem(authStorageKeys.token)).toBeNull()
    expect(push).toHaveBeenCalledWith(AUTH_ROUTE)

    // 2) the /auth page runs `init()` again: it must NOT flip isLoggedIn back on
    //    (that is what sent the user straight back to /chat in a loop).
    await user.init()
    expect(user.isLoggedIn).toBe(false)
  })

  it('keeps the failure burst of the chat screen silent', async () => {
    window.localStorage.setItem(authStorageKeys.token, 'stale')
    const user = useUserStore()
    await user.init()

    // Chat view onMounted: every store reports its own generic failure.
    for (const op of CHAT_BOOT_OPS) {
      await expect(http.get(`/api/${op}`)).rejects.toBeTruthy()
    }
    webFeedback.error('加载会话列表失败')
    webFeedback.error('加载消息历史失败，请刷新页面重试')
    webFeedback.warn('连接失败')

    expect(toasts.error).not.toHaveBeenCalled()
    // Exactly one actionable message survives the burst.
    expect(toasts.warning).toHaveBeenCalledTimes(1)
    expect(toasts.warning).toHaveBeenCalledWith('登录已过期，请重新登录')
    expect(authSession.isSessionExpired()).toBe(true)
  })

  it('resumes normal error feedback once a request succeeds again', async () => {
    window.localStorage.setItem(authStorageKeys.token, 'stale')
    const user = useUserStore()
    await user.init()
    expect(authSession.isSessionExpired()).toBe(true)

    status = 200
    await expect(http.get('/api/getSessions')).resolves.toEqual({})
    expect(authSession.isSessionExpired()).toBe(false)

    webFeedback.error('加载会话列表失败')
    expect(toasts.error).toHaveBeenCalledWith('加载会话列表失败')
  })

  it('a single wrong password does not log an otherwise valid session out', async () => {
    window.localStorage.setItem(authStorageKeys.token, 'valid')
    await expect(http.post('/api/auth/login', { username: 'a', password: 'bad' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
    expect(window.localStorage.getItem(authStorageKeys.token)).toBe('valid')
    expect(push).not.toHaveBeenCalled()
    expect(authSession.isSessionExpired()).toBe(false)
  })
})
