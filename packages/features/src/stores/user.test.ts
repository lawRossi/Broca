// R3.4 coverage backfill — auth slice (`userSlice.ts`, 5% before this file).
// Focus: C14 double-write of credentials, legacy-key reads, and every failure branch
// that decides whether the shell redirects to /auth or keeps the session.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ProtocolError, providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createUserSlice } from './userSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

const AUTH = { token: 'tok-1', user_id: 'u-1', username: 'alice' }
const USER = { user_id: 'u-1', username: 'alice', avatar: '' }

function handlers(ctx: TestPlatform, table: Record<string, () => unknown>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler()
  }) as never)
}

describe('user slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('starts logged out when storage holds no credential', () => {
    const user = createUserSlice()
    expect(user.isLoggedIn.value).toBe(false)
    expect(user.token.value).toBeNull()
    expect(user.userInfo.value).toBeNull()
  })

  it('reads the legacy keys so a pre-upgrade session stays logged in (C14)', () => {
    ctx.storage.set('token', 'legacy-token')
    ctx.storage.set('user_id', 'legacy-user')
    ctx.storage.set('username', 'legacy-name')
    const user = createUserSlice()
    expect(user.token.value).toBe('legacy-token')
    expect(user.userId.value).toBe('legacy-user')
    expect(user.username.value).toBe('legacy-name')
    expect(user.isLoggedIn.value).toBe(true)
  })

  it('login persists token/user with legacy double-write and loads user info', async () => {
    api(ctx, { login: () => AUTH, getUserInfo: () => USER })
    const set = vi.spyOn(ctx.storage, 'set')
    const info = vi.spyOn(ctx.feedback, 'info')
    const user = createUserSlice()

    await expect(user.login({ username: 'alice', password: 'pw' })).resolves.toBe(true)

    expect(user.token.value).toBe('tok-1')
    expect(user.isLoggedIn.value).toBe(true)
    expect(user.userInfo.value).toEqual(USER)
    expect(info).toHaveBeenCalledWith('登录成功')
    // C14: canonical key + legacy alias written in one call.
    const tokenWrite = set.mock.calls.find(([key]) => key === 'broca_auth_token')
    expect(tokenWrite?.[2]).toEqual({ legacyKeys: ['token'] })
    expect(ctx.storage.get('token')).toBe('tok-1')
    expect(ctx.storage.get('user_id')).toBe('u-1')
    expect(ctx.storage.get('username')).toBe('alice')
  })

  it('rejects an empty form without calling the API', async () => {
    const call = api(ctx, {})
    const warn = vi.spyOn(ctx.feedback, 'warn')
    const user = createUserSlice()

    await expect(user.login({ username: '', password: '' })).resolves.toBe(false)
    expect(call).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('请填写用户名和密码')
    expect(user.isLoggedIn.value).toBe(false)
  })

  it('keeps the user logged out and reports the error when login fails', async () => {
    api(ctx, {
      login: () => {
        throw new Error('401 bad credentials')
      },
    })
    const error = vi.spyOn(ctx.feedback, 'error')
    const user = createUserSlice()

    await expect(user.login({ username: 'a', password: 'b' })).resolves.toBe(false)
    expect(error).toHaveBeenCalledWith('401 bad credentials')
    expect(user.isLoggedIn.value).toBe(false)
  })

  it('tolerates a failing getUserInfo right after a successful login', async () => {
    api(ctx, {
      login: () => AUTH,
      getUserInfo: () => {
        throw new Error('profile offline')
      },
    })
    const user = createUserSlice()

    await expect(user.login({ username: 'a', password: 'b' })).resolves.toBe(true)
    expect(user.userInfo.value).toBeNull()
    expect(user.isLoggedIn.value).toBe(true)
  })

  it('logout clears state, navigates to /auth and keeps legacy copies (rollback C14)', async () => {
    api(ctx, { login: () => AUTH, getUserInfo: () => USER })
    const user = createUserSlice()
    await user.login({ username: 'a', password: 'b' })

    const navigate = vi.fn()
    const { setNavigationHooks, resetNavigationHooks } = await import('./context.ts')
    setNavigationHooks({ navigate })
    try {
      await user.logout()
    } finally {
      resetNavigationHooks()
    }

    expect(user.isLoggedIn.value).toBe(false)
    expect(user.token.value).toBeNull()
    expect(user.userInfo.value).toBeNull()
    expect(navigate).toHaveBeenCalledWith('/auth')
    // Canonical keys removed, legacy rollback copies intentionally left in place.
    expect(ctx.storage.get('broca_auth_token')).toBeNull()
    expect(ctx.storage.get('token')).toBe('tok-1')
  })

  it('fetchUserInfo short-circuits without a userId and caches the first success', async () => {
    const user = createUserSlice()
    await expect(user.fetchUserInfo()).resolves.toBeUndefined()

    api(ctx, { login: () => AUTH, getUserInfo: () => USER })
    await user.login({ username: 'a', password: 'b' })
    const before = ctx.apiClient.call
    const calls = vi.mocked(before).mock.calls.length
    await expect(user.fetchUserInfo()).resolves.toEqual(USER)
    expect(vi.mocked(before).mock.calls.length).toBe(calls) // cached, no second call
  })

  it('init() restores a stored token and refreshes the profile', async () => {
    ctx.storage.set('broca_auth_token', 'stored-token')
    ctx.storage.set('broca_auth_user_id', 'u-9')
    api(ctx, { getUserInfo: () => USER })
    const user = createUserSlice()

    await user.init()
    expect(user.isLoggedIn.value).toBe(true)
    expect(user.userInfo.value).toEqual(USER)
  })

  it('init() keeps the token when the profile refresh fails for a non-auth reason', async () => {
    ctx.storage.set('broca_auth_token', 'stored-token')
    api(ctx, {
      getUserInfo: () => {
        throw new Error('network down')
      },
    })
    const warn = vi.spyOn(ctx.feedback, 'warn')
    const user = createUserSlice()

    await user.init()
    expect(user.isLoggedIn.value).toBe(true)
    expect(warn).toHaveBeenCalledWith('Failed to fetch user info, token may be expired')
  })

  /**
   * 回归：401 只能被「吞成一条 warn」时，守卫会一直放行 /chat，Auth 页又因
   * `isLoggedIn === true` 把用户推回去 —— 登录失效变成 toast 墙 + 死循环。
   */
  it('init() drops the credential when the profile fetch is UNAUTHORIZED', async () => {
    ctx.storage.set('broca_auth_token', 'expired-token')
    ctx.storage.set('token', 'expired-token')
    api(ctx, {
      getUserInfo: () => {
        throw new ProtocolError('UNAUTHORIZED', '登录已过期')
      },
    })
    const warn = vi.spyOn(ctx.feedback, 'warn')
    const user = createUserSlice()

    await user.init()
    expect(user.isLoggedIn.value).toBe(false)
    expect(user.token.value).toBeNull()
    expect(ctx.storage.get('broca_auth_token')).toBeNull()
    // The transport already redirected to /auth — a toast would only add noise.
    expect(warn).not.toHaveBeenCalled()
  })

  it('init() never revives an in-memory token that storage has dropped', async () => {
    ctx.storage.set('broca_auth_token', 'tok-1')
    const user = createUserSlice()
    expect(user.isLoggedIn.value).toBe(true)

    // e.g. another tab's 401 (or the transport) wiped the credential.
    ctx.storage.remove('broca_auth_token')
    api(ctx, {
      localLogin: () => {
        throw new ProtocolError('UNAUTHORIZED', 'no local auth')
      },
    })
    await user.init()
    expect(user.isLoggedIn.value).toBe(false)
  })

  it('init() falls back to localLogin on a fresh install', async () => {
    api(ctx, { localLogin: () => AUTH, getUserInfo: () => USER })
    const user = createUserSlice()

    await user.init()
    expect(user.token.value).toBe('tok-1')
    expect(user.userInfo.value).toEqual(USER)
  })

  it('init() clears state when localLogin fails', async () => {
    api(ctx, {
      localLogin: () => {
        throw new Error('no local auth')
      },
    })
    const user = createUserSlice()

    await user.init()
    expect(user.isLoggedIn.value).toBe(false)
    expect(user.token.value).toBeNull()
  })
})

function api(ctx: TestPlatform, table: Record<string, () => unknown>) {
  return handlers(ctx, table)
}
