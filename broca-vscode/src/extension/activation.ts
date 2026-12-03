import * as vscode from 'vscode'
import { createLauncherView, type LauncherView } from './launcherView'
import { ChatWebViewManager } from './chatWebView'
import { AuthManager } from './auth'
import { ConfigManager } from './config'
import { ApiClient } from './api'
import {
  LastSessionStore,
  ORCHESTRATION_CATEGORY,
  decideSessionLanding,
  isSameOrInsideWorkspace,
  normalizeFsPath,
  pickFirstSessionId,
  pickWorkspaceSessionId,
} from './sessionLanding'
import { extractErrorMessage } from './errors'
import type { Session } from './types'

let authManager: AuthManager
let configManager: ConfigManager
let chatWebViewManager: ChatWebViewManager
let apiClient: ApiClient
let launcherView: LauncherView
let lastSessionStore: LastSessionStore

/** 会话列表一次拉多少条：落点只需要「当前 workspace 第一条 / 列表第一条」。 */
const LANDING_SESSION_LIMIT = 100

export async function activate(context: vscode.ExtensionContext) {
  console.log('Broca extension activating...')

  // Initialize managers (config first, auth depends on it)
  configManager = new ConfigManager()
  authManager = new AuthManager(context, configManager)
  lastSessionStore = new LastSessionStore(context.globalState)

  // Shared auth error handler: when any 401 is detected, auto-logout and show login prompt
  const handleAuthError = () => {
    authManager.handleAuthError()
  }

  // Initialize Chat WebView manager
  chatWebViewManager = new ChatWebViewManager(context, authManager, configManager, handleAuthError)
  apiClient = new ApiClient(configManager, () => authManager.token)
  apiClient.onAuthError = handleAuthError
  // 任何一次「打开/切换会话」都记录到 globalState：下次点图标默认回到这里。
  // 记录**按当前窗口的 workspace 分键**（`context.globalState` 整机共享，单键会让
  // A 项目的记录被 B 项目的窗口读到 → 点图标打开别的项目的会话）。
  chatWebViewManager.onSessionOpened = (sessionId) => {
    void lastSessionStore.write(sessionId, currentWorkspacePath())
  }

  // activity bar 图标不再是「会话管理」：点图标 = 进 chat 页面。
  // 视图本身恒为空，这里只负责「被点开时打开/聚焦 chat，再收起侧边栏」。
  launcherView = createLauncherView(() => {
    void openChatFromLauncher()
  })
  context.subscriptions.push({ dispose: () => launcherView.dispose() })

  context.subscriptions.push(
    vscode.commands.registerCommand('broca.login', async () => {
      await authManager.login()
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('broca.logout', async () => {
      await authManager.logout()
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('broca.createSession', async () => {
      if (!authManager.isLoggedIn) {
        vscode.window.showErrorMessage('请先登录')
        return
      }
      openCreateSessionDialog()
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('broca.openChat', async (sessionId?: string) => {
      if (sessionId) {
        await chatWebViewManager.openChat(sessionId)
        return
      }
      // 无参 = 「打开聊天页」：按落点规则决定进哪个会话（命令面板入口）。
      await openLandingChat()
    }),
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('broca.configure', () => {
      chatWebViewManager.openConfigPage()
    }),
  )

  // Auth state change listener — 统一处理状态栏更新
  const updateLoginStatus = () => {
    if (authManager.isLoggedIn) {
      loginStatusItem.text = '$(sign-in) Broca: Logged In'
      loginStatusItem.tooltip = `Logged in as ${authManager.username || authManager.userId}`
      loginStatusItem.command = 'broca.logout'
    } else {
      loginStatusItem.text = '$(sign-in) Broca: Not Logged In'
      loginStatusItem.tooltip = 'Click to login to Broca'
      loginStatusItem.command = 'broca.login'
    }
  }

  context.subscriptions.push(
    authManager.onDidChange(() => {
      updateLoginStatus()
    }),
  )

  // Show login button in status bar when not logged in
  const loginStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100)
  loginStatusItem.text = '$(sign-in) Broca: Not Logged In'
  loginStatusItem.tooltip = 'Click to login to Broca'
  loginStatusItem.command = 'broca.login'
  loginStatusItem.show()

  // Initial login check — 先尝试本地自动登录，失败再弹登录框
  if (!authManager.isLoggedIn) {
    authManager.tryLocalLogin().then((localLoggedIn) => {
      if (!localLoggedIn) {
        // 非本机部署，弹登录框（登录成功后 onDidChange 会自动更新状态栏）
        authManager.login()
      }
      // tryLocalLogin 成功 → onDidChange 已自动更新状态栏
    })
  } else {
    // 已有持久化会话：onDidChange 不会在构造时触发，需要手动同步一次
    updateLoginStatus()
  }

  console.log('Broca extension activated')
}

/**
 * 图标点击入口：打开 / 聚焦 chat 页面，然后收起侧边栏。
 *
 * 侧边栏在点击图标后已经切到「空白」的 Broca 视图，留着没有信息量，收起它
 * 才是用户看到的「点图标 → 直接进 chat 页面」。
 */
async function openChatFromLauncher(): Promise<void> {
  const opened = await openLandingChat()
  if (!opened) return
  try {
    await vscode.commands.executeCommand('workbench.action.closeSidebar')
  } catch {
    // 老版本 VS Code 没有该命令：侧边栏留着空白视图即可，不影响聊天页
  }
}

/**
 * 「默认进哪个会话」的宿主实现。
 *
 * 落点**只在当前窗口打开的文件夹内**（规则见 `sessionLanding.ts` 的模块注释）：
 * `context.globalState` 与后端会话列表都是整机/全库范围的，不带 workspace 收敛就会出现
 * 「点图标打开其他 workspace 的会话」。
 *
 * 返回 `true` 表示确实有 chat 页面被打开或聚焦（调用方据此决定是否收起侧边栏）。
 */
async function openLandingChat(): Promise<boolean> {
  // 已经有 chat / 设置 / 创建面板：直接聚焦最近的 chat 面板，不再新开一个
  if (chatWebViewManager.focusMostRecentChatPanel()) return true
  if (chatWebViewManager.hasOpenPanels()) return false

  if (!authManager.isLoggedIn) {
    // 激活时的自动登录可能还在路上：这里再试一次本地登录（幂等），
    // 仍失败才提示，避免和激活流程叠加两个登录弹窗。
    const localLoggedIn = await authManager.tryLocalLogin()
    if (!localLoggedIn) {
      const action = await vscode.window.showInformationMessage('请先登录 Broca 后再打开聊天', '登录')
      if (action === '登录') await authManager.login()
      return false
    }
  }

  const workspacePath = currentWorkspacePath()
  let sessions: Session[]
  try {
    // 落点只在「当前窗口打开的文件夹」范围内找会话：`globalState` 是整机共享的，
    // 拿全库最新 N 条再在前端过滤，会被其他项目的最新会话挤掉分页 —— 于是「当前项目
    // 有会话却找不到」直接退回到别的项目的会话。后端 `/session/sessions` 的 `workspace`
    // 参数就是「等于该目录或位于其下」，语义与 `isSameOrInsideWorkspace` 一致。
    const response = await apiClient.getSessions({ limit: LANDING_SESSION_LIMIT, workspace: workspacePath })
    sessions = response?.sessions ?? []
  } catch (error: any) {
    // 接口失败 ≠ 没有会话，不要误报「一个会话都没有」
    vscode.window.showErrorMessage(`无法获取会话列表：${extractErrorMessage(error)}`)
    return false
  }

  // 记录可能指向已删除的会话：探测一次（列表外的最新 100 条也能覆盖），失效就清掉记录。
  // 同时校验会话归属 —— 老版本写下的单键记录（跨 workspace）也不能把用户带到别的项目。
  const lastSessionId = lastSessionStore.read(workspacePath)
  let lastSessionValid = false
  if (lastSessionId) {
    try {
      const lastSession = await apiClient.getSession(lastSessionId)
      lastSessionValid = !workspacePath || isSameOrInsideWorkspace(lastSession?.workspace, workspacePath)
    } catch {
      lastSessionValid = false
    }
    if (!lastSessionValid) await lastSessionStore.clearIfMatches(lastSessionId, workspacePath)
  }

  const landing = decideSessionLanding({
    lastSessionId,
    lastSessionValid,
    workspaceSessionId: pickWorkspaceSessionId(sessions, workspacePath),
    firstSessionId: pickFirstSessionId(sessions),
    // 打开了文件夹就只在它内部落点：当前工作区没有会话时提示创建，而不是跨 workspace 兜底。
    scopeToWorkspace: Boolean(workspacePath),
  })

  if (landing.type === 'session') {
    await chatWebViewManager.openChat(landing.sessionId)
    return true
  }

  // 没有可落点的会话 → 提示创建；打开创建弹窗时也收起侧边栏（否则会留一个空视图）。
  // 「本工作区没有会话」与「一个会话都没有」分开说，用户才知道为什么没进会话。
  const message = workspacePath
    ? `当前工作区（${workspaceLabel(workspacePath)}）还没有会话，创建一个开始吧`
    : '还没有任何会话，创建一个开始吧'
  const action = await vscode.window.showInformationMessage(message, '创建会话')
  if (action !== '创建会话') return false
  openCreateSessionDialog()
  return true
}

/**
 * 当前窗口打开的文件夹（多根 workspace 取第一个，与创建会话面板的默认工作目录一致）。
 * 没打开文件夹（空窗口）时返回 `undefined` —— 此时没有「workspace 范围」可言。
 */
function currentWorkspacePath(): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath?.trim()
  return folder || undefined
}

/** 提示语里给人看的 workspace 名字：优先用 VS Code 给的文件夹名，回退到路径末段。 */
function workspaceLabel(workspacePath: string): string {
  const name = vscode.workspace.workspaceFolders?.[0]?.name?.trim()
  if (name) return name
  const segments = normalizeFsPath(workspacePath).split('/').filter(Boolean)
  return segments[segments.length - 1] || workspacePath
}

/** 打开创建会话弹窗；创建成功后（普通会话）直接进它的 chat 页面。 */
function openCreateSessionDialog(): void {
  chatWebViewManager.openCreateSessionDialog((created) => {
    if (!created?.sessionId) return
    if (created.category === ORCHESTRATION_CATEGORY) return
    void chatWebViewManager.openChat(created.sessionId)
  })
}

export function deactivate() {
  console.log('Broca extension deactivating...')
  authManager?.dispose()
  launcherView?.dispose()
  chatWebViewManager?.dispose()
}
