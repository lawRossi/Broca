/**
 * 扩展激活入口（`activation.ts`）。
 *
 * 产品行为（本次改动）：activity bar 图标不再是「会话管理」——点图标直接进 chat
 * 页面，落点规则是「上次打开的会话 → 当前 workspace 第一个 → 列表第一个 → 提示创建」。
 * `ChatWebViewManager` / `AuthManager` / `ApiClient` 打桩；`launcherView` 用真实实现，
 * 这样才能覆盖「点图标 → 打开 chat + 收起侧边栏」这条链路。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as vscode from 'vscode'
import { LAST_SESSION_KEY } from './sessionLanding'

const chatManager = {
  openChat: vi.fn(async () => {}),
  openConfigPage: vi.fn(),
  openCreateSessionDialog: vi.fn(),
  openCrewPanel: vi.fn(),
  closeSessionPanel: vi.fn(),
  focusMostRecentChatPanel: vi.fn(() => false),
  hasOpenPanels: vi.fn(() => false),
  dispose: vi.fn(),
  onSessionOpened: null as null | ((sessionId: string) => void),
}
const authManager = {
  isLoggedIn: false,
  username: 'alice',
  userId: 'u-1',
  token: 'tok',
  login: vi.fn(async () => true),
  logout: vi.fn(async () => {}),
  tryLocalLogin: vi.fn(async () => true),
  handleAuthError: vi.fn(async () => {}),
  reconfigure: vi.fn(),
  onDidChange: vi.fn(() => ({ dispose: () => {} })),
  dispose: vi.fn(),
}
const apiClient = {
  onAuthError: null as null | (() => void),
  getSessions: vi.fn(),
  getSession: vi.fn(),
}

vi.mock('./chatWebView', () => ({
  ChatWebViewManager: class {
    constructor() {
      return chatManager
    }
  },
}))
vi.mock('./auth', () => ({
  AuthManager: class {
    constructor() {
      return authManager
    }
  },
}))
vi.mock('./config', () => ({ ConfigManager: class {} }))
vi.mock('./api', () => ({
  ApiClient: class {
    constructor() {
      return apiClient
    }
  },
}))

const { activate, deactivate } = await import('./activation.ts')

const host = vscode as unknown as {
  __reset(): void
  __calls: Array<[string, ...unknown[]]>
  __state: { commands: Record<string, (...args: unknown[]) => unknown>; infoAnswer?: string }
  window: { __showTreeView(): void }
}

function callsNamed(name: string): Array<[string, ...unknown[]]> {
  return host.__calls.filter(([callName]) => callName === name)
}

function command(id: string) {
  const handler = host.__state.commands[id]
  expect(handler, `${id} was not registered`).toBeTypeOf('function')
  return handler
}

function createContext(globalState: Record<string, unknown> = {}) {
  return {
    subscriptions: [] as Array<{ dispose(): void }>,
    globalState: {
      get: (key: string) => globalState[key],
      update: vi.fn(async (key: string, value: unknown) => {
        if (value === undefined) delete globalState[key]
        else globalState[key] = value
      }),
    },
    globalStateValues: globalState,
  }
}

async function activateExtension(loggedIn = true, globalState: Record<string, unknown> = {}) {
  authManager.isLoggedIn = loggedIn
  const context = createContext(globalState)
  await activate(context as never)
  await Promise.resolve()
  return context
}

function sessionsOf(...ids: string[]) {
  return { sessions: ids.map((id) => ({ session_id: id, workspace: '/ws', created_at: '' })) }
}

describe('extension activation', () => {
  beforeEach(() => {
    host.__reset()
    vi.clearAllMocks()
    chatManager.focusMostRecentChatPanel.mockReturnValue(false)
    chatManager.hasOpenPanels.mockReturnValue(false)
    chatManager.onSessionOpened = null
    authManager.tryLocalLogin.mockResolvedValue(true)
    authManager.login.mockResolvedValue(true)
    authManager.onDidChange.mockReturnValue({ dispose: () => {} })
    apiClient.getSessions.mockResolvedValue(sessionsOf())
    apiClient.getSession.mockResolvedValue({ session_id: 's-1' })
  })

  afterEach(() => {
    deactivate()
  })

  it('registers the activity-bar view and the five broca.* commands', async () => {
    const context = await activateExtension()

    expect(callsNamed('createTreeView')[0]?.[1]).toBe('broca.sessionManager')

    const registered = callsNamed('registerCommand').map(([, id]) => id)
    expect(registered).toEqual([
      'broca.login',
      'broca.logout',
      'broca.createSession',
      'broca.openChat',
      'broca.configure',
    ])
    expect(context.subscriptions.length).toBeGreaterThan(3)
  })

  it('login / logout commands delegate to the auth manager', async () => {
    await activateExtension()
    await command('broca.login')()
    expect(authManager.login).toHaveBeenCalled()

    await command('broca.logout')()
    expect(authManager.logout).toHaveBeenCalled()
  })

  it('logs in when the persisted session is unavailable', async () => {
    authManager.tryLocalLogin.mockResolvedValue(false)
    await activateExtension(false)

    expect(callsNamed('createStatusBarItem').length).toBe(1)
    expect(authManager.tryLocalLogin).toHaveBeenCalled()
    expect(authManager.login).toHaveBeenCalled()
  })

  it('does not prompt for login when a session was restored', async () => {
    await activateExtension(true)
    expect(authManager.tryLocalLogin).not.toHaveBeenCalled()
  })

  it('forwards an explicit session id to openChat and persists the last session', async () => {
    const context = await activateExtension()
    await command('broca.openChat')('s-1')
    expect(chatManager.openChat).toHaveBeenCalledWith('s-1')

    // openChat / 抽屉切换会话时，宿主回调把「上次会话」写进 globalState
    expect(chatManager.onSessionOpened).toBeTypeOf('function')
    chatManager.onSessionOpened?.('s-1')
    await vi.waitFor(() => expect(context.globalStateValues[LAST_SESSION_KEY]).toBe('s-1'))
    expect(context.globalState.update).toHaveBeenCalledWith(LAST_SESSION_KEY, 's-1')
  })

  it('createSession is auth-guarded and opens the new session', async () => {
    await activateExtension(false)
    authManager.isLoggedIn = false
    await command('broca.createSession')()
    expect(callsNamed('showErrorMessage').at(-1)?.[1]).toBe('请先登录')
    expect(chatManager.openCreateSessionDialog).not.toHaveBeenCalled()

    authManager.isLoggedIn = true
    await command('broca.createSession')()
    expect(chatManager.openCreateSessionDialog).toHaveBeenCalled()

    const callback = chatManager.openCreateSessionDialog.mock.calls.at(-1)![0] as (created: {
      sessionId: string
      category: string
    }) => void
    callback({ sessionId: 'new-1', category: 'normal' })
    expect(chatManager.openChat).toHaveBeenCalledWith('new-1')

    chatManager.openChat.mockClear()
    callback({ sessionId: 'crew-1', category: 'agent-orchestration' })
    expect(chatManager.openChat).not.toHaveBeenCalled()
  })

  it('configure opens the settings panel', async () => {
    await activateExtension()
    await command('broca.configure')()
    expect(chatManager.openConfigPage).toHaveBeenCalled()
  })

  describe('icon click → chat page', () => {
    it('opens the recorded last session and collapses the sidebar', async () => {
      await activateExtension(true, { [LAST_SESSION_KEY]: 'last-1' })

      host.window.__showTreeView()
      await vi.waitFor(() => expect(chatManager.openChat).toHaveBeenCalledWith('last-1'))
      await vi.waitFor(() =>
        expect(callsNamed('executeCommand').some(([, id]) => id === 'workbench.action.closeSidebar')).toBe(true),
      )
    })

    it('drops a stale record and falls back to the current-workspace session', async () => {
      apiClient.getSession.mockRejectedValue(new Error('404'))
      apiClient.getSessions.mockResolvedValue({
        sessions: [
          { session_id: 'other-ws', workspace: '/elsewhere', created_at: '' },
          { session_id: 'ws-1', workspace: '/ws', created_at: '' },
        ],
      })
      const context = await activateExtension(true, { [LAST_SESSION_KEY]: 'deleted' })

      host.window.__showTreeView()
      await vi.waitFor(() => expect(chatManager.openChat).toHaveBeenCalledWith('ws-1'))
      expect(context.globalState.update).toHaveBeenCalledWith(LAST_SESSION_KEY, undefined)
    })

    it('falls back to the first session when the workspace has none', async () => {
      apiClient.getSessions.mockResolvedValue({
        sessions: [
          { session_id: 'far-1', workspace: '/elsewhere', created_at: '' },
          { session_id: 'far-2', workspace: '/elsewhere', created_at: '' },
        ],
      })
      await activateExtension(true, {})

      host.window.__showTreeView()
      await vi.waitFor(() => expect(chatManager.openChat).toHaveBeenCalledWith('far-1'))
    })

    it('offers to create a session when there is none', async () => {
      apiClient.getSessions.mockResolvedValue({ sessions: [] })
      await activateExtension(true, {})

      host.__state.infoAnswer = '创建会话'
      host.window.__showTreeView()

      await vi.waitFor(() => expect(chatManager.openCreateSessionDialog).toHaveBeenCalled())
      expect(callsNamed('showInformationMessage').at(-1)?.[1]).toBe('还没有任何会话，创建一个开始吧')
      // 打开了创建弹窗也算「有动作」→ 收起侧边栏，避免留一个空视图
      await vi.waitFor(() =>
        expect(callsNamed('executeCommand').some(([, id]) => id === 'workbench.action.closeSidebar')).toBe(true),
      )
    })

    it('does nothing when the user dismisses the create prompt', async () => {
      apiClient.getSessions.mockResolvedValue({ sessions: [] })
      await activateExtension(true, {})

      host.__state.infoAnswer = undefined
      host.window.__showTreeView()
      await vi.waitFor(() => expect(apiClient.getSessions).toHaveBeenCalled())
      expect(chatManager.openCreateSessionDialog).not.toHaveBeenCalled()
      expect(callsNamed('executeCommand').some(([, id]) => id === 'workbench.action.closeSidebar')).toBe(false)
    })

    it('reveals an already open chat panel instead of opening another one', async () => {
      chatManager.focusMostRecentChatPanel.mockReturnValue(true)
      await activateExtension(true, {})

      host.window.__showTreeView()
      await vi.waitFor(() => expect(chatManager.focusMostRecentChatPanel).toHaveBeenCalled())
      expect(apiClient.getSessions).not.toHaveBeenCalled()
      expect(chatManager.openChat).not.toHaveBeenCalled()
    })

    it('leaves an open settings panel alone', async () => {
      chatManager.hasOpenPanels.mockReturnValue(true)
      await activateExtension(true, {})

      host.window.__showTreeView()
      await vi.waitFor(() => expect(chatManager.hasOpenPanels).toHaveBeenCalled())
      expect(chatManager.openChat).not.toHaveBeenCalled()
      expect(callsNamed('executeCommand').some(([, id]) => id === 'workbench.action.closeSidebar')).toBe(false)
    })

    it('asks the user to log in instead of opening chat anonymously', async () => {
      await activateExtension(false)
      authManager.isLoggedIn = false
      authManager.tryLocalLogin.mockResolvedValue(false)
      host.__state.infoAnswer = '登录'

      host.window.__showTreeView()
      await vi.waitFor(() =>
        expect(callsNamed('showInformationMessage').at(-1)?.[1]).toBe('请先登录 Broca 后再打开聊天'),
      )
      expect(authManager.login).toHaveBeenCalled()
      expect(chatManager.openChat).not.toHaveBeenCalled()
    })

    it('reports a session-list failure instead of claiming there are no sessions', async () => {
      apiClient.getSessions.mockRejectedValue(new Error('server down'))
      await activateExtension(true, {})

      host.window.__showTreeView()
      await vi.waitFor(() => expect(callsNamed('showErrorMessage').at(-1)?.[1]).toContain('无法获取会话列表'))
      expect(chatManager.openCreateSessionDialog).not.toHaveBeenCalled()
    })
  })

  it('openChat without an id resolves the landing session', async () => {
    apiClient.getSessions.mockResolvedValue(sessionsOf('s-9'))
    await activateExtension(true, {})

    await command('broca.openChat')()
    expect(chatManager.openChat).toHaveBeenCalledWith('s-9')
  })

  it('deactivate disposes every manager', async () => {
    await activateExtension()
    deactivate()
    expect(authManager.dispose).toHaveBeenCalled()
    expect(chatManager.dispose).toHaveBeenCalled()
  })
})
