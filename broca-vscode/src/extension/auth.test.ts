/**
 * R3.4 覆盖率补测 —— `AuthManager`（82 行可执行，此前仅运行时覆盖）。
 *
 * 会话恢复 / 持久化 / 本地自动登录 / 交互登录 / 登出 / 401 处理都没有单测；
 * `ApiClient` 与 `vscode` 双向打桩，不连真实后端、不写入用户全局状态。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as vscode from 'vscode'

const login = vi.fn()
const localLogin = vi.fn()
vi.mock('./api', () => ({
  ApiClient: class {
    login = (...args: unknown[]) => login(...args)
    localLogin = (...args: unknown[]) => localLogin(...args)
  },
}))

const { AuthManager } = await import('./auth.ts')
const { ConfigManager } = await import('./config.ts')

const host = vscode as unknown as {
  __reset(): void
  __calls: Array<[string, ...unknown[]]>
  __state: { input: Array<string | undefined>; config: Record<string, unknown> }
}

function callsNamed(name: string): Array<[string, ...unknown[]]> {
  return host.__calls.filter(([callName]) => callName === name)
}

function createContext(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial))
  return {
    globalState: {
      get: <T>(key: string): T | undefined => store.get(key) as T | undefined,
      update: async (key: string, value: unknown) => {
        store.set(key, value)
      },
      keys: () => [...store.keys()],
    },
    subscriptions: [],
    store,
  }
}

function createManager(initial: Record<string, unknown> = {}) {
  const context = createContext(initial)
  const manager = new AuthManager(context as never, new ConfigManager())
  return { manager, context }
}

describe('AuthManager session lifecycle', () => {
  beforeEach(() => {
    host.__reset()
    vi.clearAllMocks()
  })

  it('starts logged out when nothing is persisted', () => {
    const { manager } = createManager()
    expect(manager.isLoggedIn).toBe(false)
    expect(manager.token).toBeNull()
    expect(manager.userId).toBeNull()
    expect(manager.username).toBeNull()
    manager.dispose()
  })

  it('restores a persisted session', () => {
    const { manager } = createManager({ token: 'tok', userId: 'u-1', username: 'alice' })
    expect(manager.isLoggedIn).toBe(true)
    expect(manager.token).toBe('tok')
    expect(manager.userId).toBe('u-1')
    expect(manager.username).toBe('alice')
    manager.dispose()
  })

  it('restores a token+id pair without a username', () => {
    const { manager } = createManager({ token: 'tok', userId: 'u-2' })
    expect(manager.isLoggedIn).toBe(true)
    expect(manager.username).toBeNull()
    manager.dispose()
  })

  it('ignores a partial persisted session (token without user id)', () => {
    const { manager } = createManager({ token: 'tok' })
    expect(manager.isLoggedIn).toBe(false)
    manager.dispose()
  })

  it('tryLocalLogin persists the session and notifies listeners', async () => {
    localLogin.mockResolvedValueOnce({ token: 't', user_id: 'u', username: 'bob' })
    const { manager, context } = createManager()
    const changes = vi.fn()
    manager.onDidChange(changes)

    await expect(manager.tryLocalLogin()).resolves.toBe(true)
    expect(manager.isLoggedIn).toBe(true)
    expect(context.store.get('token')).toBe('t')
    expect(context.store.get('userId')).toBe('u')
    expect(changes).toHaveBeenCalledTimes(1)
    manager.dispose()
  })

  it('tryLocalLogin short-circuits when already logged in', async () => {
    const { manager } = createManager({ token: 't', userId: 'u' })
    await expect(manager.tryLocalLogin()).resolves.toBe(true)
    expect(localLogin).not.toHaveBeenCalled()
    manager.dispose()
  })

  it('tryLocalLogin stays silent when the deployment is not local', async () => {
    localLogin.mockRejectedValueOnce(new Error('404'))
    const { manager } = createManager()
    await expect(manager.tryLocalLogin()).resolves.toBe(false)
    expect(manager.isLoggedIn).toBe(false)
    expect(callsNamed('showErrorMessage')).toHaveLength(0)
    manager.dispose()
  })

  it('login aborts when the username prompt is dismissed or too short', async () => {
    const { manager } = createManager()
    host.__state.input = [undefined]
    await expect(manager.login()).resolves.toBe(false)

    host.__state.input = ['a']
    await expect(manager.login()).resolves.toBe(false)
    expect(login).not.toHaveBeenCalled()
    manager.dispose()
  })

  it('login aborts when the password prompt is dismissed', async () => {
    const { manager } = createManager()
    host.__state.input = ['alice', undefined]
    await expect(manager.login()).resolves.toBe(false)
    expect(login).not.toHaveBeenCalled()
    manager.dispose()
  })

  it('validates both prompts with the documented minimum lengths', async () => {
    const { manager } = createManager()
    host.__state.input = ['alice', 'secret123']
    login.mockResolvedValueOnce({ token: 't', user_id: 'u', username: 'alice' })
    await manager.login()

    const prompts = callsNamed('showInputBox').map(
      ([, options]) =>
        options as {
          validateInput(value: string): string | null
        },
    )
    expect(prompts[0]!.validateInput('a')).toBe('用户名至少需要2个字符')
    expect(prompts[0]!.validateInput('ab')).toBeNull()
    expect(prompts[1]!.validateInput('12345')).toBe('密码至少需要6个字符')
    expect(prompts[1]!.validateInput('123456')).toBeNull()
    manager.dispose()
  })

  it('login persists the session and toasts the welcome message', async () => {
    const { manager, context } = createManager()
    host.__state.input = ['alice', 'secret123']
    login.mockResolvedValueOnce({ token: 'tok', user_id: 'u-9', username: 'alice' })
    const changes = vi.fn()
    manager.onDidChange(changes)

    await expect(manager.login()).resolves.toBe(true)
    expect(login).toHaveBeenCalledWith('alice', 'secret123')
    expect(context.store.get('token')).toBe('tok')
    expect(callsNamed('showInformationMessage')[0]?.[1]).toContain('登录成功')
    expect(changes).toHaveBeenCalled()
    manager.dispose()
  })

  it('login surfaces the server error text and keeps the session empty', async () => {
    const { manager } = createManager()
    host.__state.input = ['alice', 'secret123']
    login.mockRejectedValueOnce({ response: { data: { detail: '密码错误' } } })

    await expect(manager.login()).resolves.toBe(false)
    expect(callsNamed('showErrorMessage')[0]?.[1]).toBe('登录失败: 密码错误')
    expect(manager.isLoggedIn).toBe(false)
    manager.dispose()
  })

  it('login falls back through msg/message/plain-string/Error.message copies', async () => {
    const { manager } = createManager()
    const cases: Array<[unknown, string]> = [
      [{ response: { data: { msg: 'by msg' } } }, '登录失败: by msg'],
      [{ response: { data: { message: 'by message' } } }, '登录失败: by message'],
      [{ response: { data: 'plain string' } }, '登录失败: plain string'],
      [new Error('boom'), '登录失败: boom'],
      [{}, '登录失败: 登录失败'],
    ]
    for (const [error, expected] of cases) {
      host.__reset()
      host.__state.input = ['alice', 'secret123']
      login.mockRejectedValueOnce(error)
      await manager.login()
      expect(callsNamed('showErrorMessage')[0]?.[1]).toBe(expected)
    }
    manager.dispose()
  })

  it('logout clears memory + persisted keys and notifies', async () => {
    const { manager, context } = createManager({ token: 't', userId: 'u', username: 'alice' })
    const changes = vi.fn()
    manager.onDidChange(changes)

    await manager.logout()

    expect(manager.isLoggedIn).toBe(false)
    expect(manager.token).toBeNull()
    expect(context.store.get('token')).toBeUndefined()
    expect(context.store.get('userId')).toBeUndefined()
    expect(callsNamed('showInformationMessage')[0]?.[1]).toBe('已登出')
    expect(changes).toHaveBeenCalledTimes(1)
    manager.dispose()
  })

  it('handleAuthError logs out silently and re-opens the login prompt', async () => {
    const { manager, context } = createManager({ token: 't', userId: 'u', username: 'alice' })
    host.__state.input = [undefined] // user dismisses the prompt
    const changes = vi.fn()
    manager.onDidChange(changes)

    await manager.handleAuthError()

    expect(manager.isLoggedIn).toBe(false)
    expect(context.store.get('token')).toBeUndefined()
    expect(callsNamed('showInformationMessage')).toHaveLength(0) // no "已登出" toast here
    expect(callsNamed('showInputBox')).toHaveLength(1)
    expect(changes).toHaveBeenCalledTimes(1)
    manager.dispose()
  })

  it('reconfigure rebuilds the API client without touching the session', () => {
    const { manager } = createManager({ token: 't', userId: 'u' })
    manager.reconfigure()
    expect(manager.isLoggedIn).toBe(true)
    expect(manager.token).toBe('t')
    manager.dispose()
  })

  it('dispose is safe to call twice', () => {
    const { manager } = createManager()
    manager.dispose()
    expect(() => manager.dispose()).not.toThrow()
  })
})
