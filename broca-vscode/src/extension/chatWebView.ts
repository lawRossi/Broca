import * as vscode from 'vscode'
import { createHash } from 'crypto'
import { AuthManager } from './auth'
import { ConfigManager } from './config'
import { ApiClient } from './api'
import { SocketClient } from './socket'
import { extractErrorMessage, showErrorNotification } from './errors'
import { resolveWorkspacePath } from './workspace'
import { AudioCapture, audioCapture } from './audioCapture'
import { asrClient } from './asrClient'
import type { WebViewMessage, ExtensionToWebView } from './types'
import { createHostMessageRouter, type HostMessageRouter, type HostOverrides } from './bridge'
import { injectFirstFrameTheme, postThemeChanged } from './theme'
import { crewEventDownlink, isCrewEventMessage } from './crewEvent'
import { findSessionIdForPanel, planOpenInNewPanel, planSessionSwitch } from './sessionSwitch'

/**
 * 创建会话弹窗的回调载荷：新会话 id + 分类。
 *
 * 编排会话（`agent-orchestration`）落点是「编排管理」面板而不是 chat 页面，
 * 所以调用方需要知道分类才能决定是否跳进 chat。
 */
export interface CreatedSession {
  sessionId: string
  category: string
}

/** `POST /api/files/upload` 的响应（后端本地落盘通道，无云存储时使用）。 */
interface ApiUploadedFile {
  name: string
  url: string
  path: string
  local_path: string
  size: number
  type: string
  sha256: string
}

export class ChatWebViewManager {
  private panels = new Map<string, vscode.WebviewPanel>()
  private crewPanels = new Map<string, vscode.WebviewPanel>()
  private socketClients = new Map<string, SocketClient>()
  private socketUnsubs = new Map<string, () => Promise<void>>()
  private runnerPollTimers = new Map<string, { clear: () => void }>()
  private sessionExecutionIds = new Map<string, string>()
  private apiClient: ApiClient
  private createSessionPanel: vscode.WebviewPanel | null = null
  /**
   * Dedicated "Broca Settings" panels (`openConfigPage`). They live outside the
   * `panels`/`crewPanels`/`createSessionPanel` maps, so the theme broadcast needs
   * its own registry — otherwise a settings window opened beside the chat would
   * keep the old theme after a switch in the chat panel.
   */
  private readonly settingsPanels = new Set<vscode.WebviewPanel>()
  /**
   * 「上次打开的会话」回调。宿主（`activation.ts`）把它接到
   * `context.globalState`，这样点图标时能默认回到上次的会话。
   */
  onSessionOpened: ((sessionId: string) => void) | null = null
  /** 最近一次打开 / 切到的会话 id：`focusMostRecentChatPanel()` 用它决定先聚焦谁。 */
  private lastOpenedSessionId: string | null = null

  constructor(
    private context: vscode.ExtensionContext,
    private authManager: AuthManager,
    private configManager: ConfigManager,
    onAuthError?: () => void,
  ) {
    this.apiClient = new ApiClient(configManager, () => authManager.token)
    this.apiClient.onAuthError = onAuthError ?? null
    this._onAuthError = onAuthError ?? null

    // 监听 VS Code 窗口焦点变化（Alt+Tab 切出/切回），作为"离开/回到页面"的信号之一
    this._windowStateDisposable = vscode.window.onDidChangeWindowState((e) => {
      if (e.focused) {
        this._onWindowFocus()
      } else {
        this._onWindowBlur()
      }
    })

    // 主题唯一持久副本是 `broca.theme`（webview 的 getState 快照随面板销毁）。
    // 因此广播也挂在配置变化上：任何面板写 `broca.theme` → VS Code 触发这里 →
    // 所有存活 webview 一起切换，不依赖某个面板自己 post 消息。
    this._configDisposable = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('broca.theme')) this.broadcastTheme()
    })
  }

  private _windowStateDisposable: vscode.Disposable | null = null
  private _configDisposable: vscode.Disposable | null = null
  private _onAuthError: (() => void) | null = null

  /**
   * Push the current theme preference to every live webview panel.
   *
   * Payload is the **preference** (`vscode-follow` / `light` / `dark`), never a
   * resolved colour scheme: `vscode-follow` styles itself from `--vscode-*`, so
   * the panel does not need to know what the IDE theme currently resolves to.
   */
  private broadcastTheme(): void {
    const targets: vscode.WebviewPanel[] = [
      ...this.panels.values(),
      ...this.crewPanels.values(),
      ...this.settingsPanels,
    ]
    if (this.createSessionPanel) targets.push(this.createSessionPanel)
    postThemeChanged(targets, this.configManager.theme)
  }

  /**
   * Close all panels (chat + crew) associated with a session.
   * Panel disposal triggers onDidDispose which handles cleanup automatically.
   */
  closeSessionPanel(sessionId: string) {
    const panel = this.panels.get(sessionId)
    if (panel) {
      try {
        panel.dispose()
      } catch {
        /* already disposed */
      }
    }
    const crewPanel = this.crewPanels.get(sessionId)
    if (crewPanel) {
      try {
        crewPanel.dispose()
      } catch {
        /* already disposed */
      }
    }
  }

  /**
   * Record "this session is the one the user is looking at" — both for the
   * launcher's most-recent-panel focus and for the durable `globalState` record
   * used by the "默认进上次打开的会话" rule.
   */
  private markSessionOpened(sessionId: string): void {
    this.lastOpenedSessionId = sessionId
    this.onSessionOpened?.(sessionId)
  }

  /**
   * The drawer inside the chat webview switched to another session.
   *
   * 面板 ↔ 会话是 1:1 的（socket / 历史 / workspace / tools 都在 `openChat()` 里按会话
   * 建立，message router 也闭包了会话 id），所以切会话**不是**原地改 id，而是
   * 「同一列新开目标会话的面板 → 关掉旧面板」：
   *   - 新面板用 `to` 完整初始化（socket 订阅、编排 executionId、workspace 解析都正确）；
   *   - 旧面板 dispose 时按 `from` 清掉 socket / 轮询，不留旧会话的后台订阅。
   */
  private async handleSessionChanged(
    panel: vscode.WebviewPanel,
    payload: { sessionId?: string } | undefined,
  ): Promise<void> {
    const plan = planSessionSwitch(this.findSessionIdForPanel(panel), payload)
    if (plan.type === 'noop') {
      if (plan.sessionId) this.markSessionOpened(plan.sessionId)
      return
    }

    this.markSessionOpened(plan.to)
    const column = panel.viewColumn ?? vscode.ViewColumn.Active
    await this.openChat(plan.to, this.sessionExecutionIds.get(plan.to), column)
    // 打开失败（`openChat` 已弹错误提示）时保留旧面板，别让用户既没新会话也没旧会话。
    const opened = this.panels.get(plan.to)
    if (!opened) return
    try {
      opened.reveal()
      if (this.panels.get(plan.from) === panel) panel.dispose()
    } catch {
      // 旧面板已被关掉：无需再处理
    }
  }

  /** 反查「这个面板当前承载哪个会话」（`panels` 是 `sessionId → panel`）。 */
  private findSessionIdForPanel(panel: vscode.WebviewPanel): string | undefined {
    return findSessionIdForPanel(this.panels, panel)
  }

  /**
   * Whether any Broca panel is currently open (chat / crew / settings / create).
   * Used by the activity-bar launcher so a second "open chat" does not spawn a
   * second panel next to an already open settings window.
   */
  hasOpenPanels(): boolean {
    return (
      this.panels.size > 0 ||
      this.crewPanels.size > 0 ||
      this.settingsPanels.size > 0 ||
      this.createSessionPanel !== null
    )
  }

  /**
   * Reveal the most recently used chat panel. Returns `false` when no chat panel
   * is alive (crew/settings panels do not count as "the chat page").
   */
  focusMostRecentChatPanel(): boolean {
    const candidates = [this.lastOpenedSessionId, ...this.panels.keys()]
    for (const sessionId of candidates) {
      if (!sessionId) continue
      const panel = this.panels.get(sessionId)
      if (!panel) continue
      try {
        panel.reveal()
        this.lastOpenedSessionId = sessionId
        return true
      } catch {
        // Panel was disposed without our handler running: drop it and try the next one
        this.panels.delete(sessionId)
      }
    }
    return false
  }

  /**
   * Safely post a message to a WebView panel. Silently ignore if panel is disposed.
   */
  private postToPanel(panel: vscode.WebviewPanel, message: ExtensionToWebView): void {
    try {
      panel.webview.postMessage(message)
    } catch {
      // Panel was disposed, ignore
    }
  }

  /**
   * 上报 socket 连接状态（downlink `connected`）。
   *
   * webview 侧的 Realtime 适配器把它翻译成共享 store 认的 `connect` / `disconnect`
   * 事件；漏发一次就会让 `chat.connecting` 永远为 true —— 输入框显示「停止」、
   * Enter 变成 abort、消息发不出去（VS Code 与 Web 行为不一致的老 bug）。
   */
  private postConnectionState(panel: vscode.WebviewPanel, connected: boolean): void {
    this.postToPanel(panel, { type: 'connected', payload: { connected } } as ExtensionToWebView)
  }

  /**
   * deliver an envelope (call response / event push) to a panel.
   * This is the `post` half of `ChannelBridge`; the webview settles its pending
   * request by matching `id`, so no legacy `type` switch is involved.
   */
  private postEnvelope(panel: vscode.WebviewPanel, envelope: unknown): void {
    try {
      void panel.webview.postMessage(envelope)
    } catch {
      // Panel was disposed, ignore
    }
  }

  /**
   * build the per-panel host router.
   *
   * Every `onDidReceiveMessage` entry calls `router.handleMessage()` first:
   * envelopes are answered by the bridge through the real `api.ts` HTTP client
   * (or the panel overrides below), and legacy `{ type, payload }` messages fall
   * back to the existing switch (`'legacy'`).
   */
  private createPanelRouter(panel: vscode.WebviewPanel, overrides: HostOverrides): HostMessageRouter {
    return createHostMessageRouter({
      api: this.apiClient,
      overrides,
      post: (envelope) => this.postEnvelope(panel, envelope),
    })
  }

  /**
   * Chat / crew panel channels that act on the panel or socket rather than on a
   * REST op. Everything else (`fetchTasks`, `searchMessages`, `getSessions`, …) is
   * routed to `api.ts` by the bridge from the protocol table.
   *
   * These overrides keep the legacy downlink (`tasks`, `fileDiffResult`, …) for
   * the Vue components that still listen on `onMessage`; the envelope only
   * acknowledges that the host dispatched the request.
   */
  private chatPanelOverrides(sessionId: string, panel: vscode.WebviewPanel): HostOverrides {
    return {
      ready: async () => {
        await this.initializeSession(sessionId, panel)
        return null
      },
      sendMessage: async (params) => {
        await this.handleSendMessage(sessionId, panel, params as any)
        return null
      },
      loadHistory: async (params) => {
        await this.handleLoadHistory(sessionId, panel, params as any)
        return null
      },
      respondPermission: async (params) => {
        await this.handlePermissionResponse(sessionId, params as any)
        return null
      },
      respondAgentQuery: async (params) => {
        await this.handleAgentQueryResponse(sessionId, params as any)
        return null
      },
      redo: async (params) => {
        await this.sendCommand(sessionId, 'redo', params as any)
        return null
      },
      undo: async (params) => {
        await this.sendCommand(sessionId, 'undo', params as any)
        return null
      },
      abort: async (params) => {
        await this.sendCommand(sessionId, 'abort', params as any)
        return null
      },
      runnerAction: async (params) => {
        await this.handleRunnerAction(sessionId, panel, params as any)
        return null
      },
      openFile: (params) => {
        this.handleOpenFile(params as { path: string })
        return null
      },
      openChat: (params) => {
        const payload = params as { sessionId: string; executionId?: string; newPanel?: boolean }
        void this.openChat(
          payload.sessionId,
          payload.executionId,
          // `newPanel`：开成本列的新 tab（**不分屏**），当前面板与其会话都不动
          planOpenInNewPanel(payload) ? (panel.viewColumn ?? vscode.ViewColumn.One) : undefined,
        )
        return null
      },
      openCrewPanel: () => {
        void this.openCrewPanel(sessionId)
        return null
      },
      refreshChat: async () => {
        await this.handleRefreshChat(sessionId, panel)
        return null
      },
      viewDiff: async (params) => {
        await this.handleViewFileDiff(panel, sessionId, params as any)
        return null
      },
      confirmAction: async (params) => {
        await this.handleConfirmAction(panel, params as any)
        return null
      },
      openCrewConfigFile: async (params) => {
        await this.handleOpenCrewConfigFile(params as any)
        return null
      },
      fetchAvailableTools: async () => {
        await this.handleFetchAvailableTools(sessionId, panel)
        return null
      },
      fetchAvailableSkills: async () => {
        await this.handleFetchAvailableSkills(sessionId, panel)
        return null
      },
      checkVoiceInput: async () => {
        await this.handleCheckVoiceInput(panel)
        return null
      },
      startVoiceInput: async () => {
        await this.handleStartVoiceInput(panel)
        return null
      },
      stopVoiceInput: () => {
        this.handleStopVoiceInput(panel)
        return null
      },
      // 抽屉里切换会话：面板与会话 1:1，宿主据此换面板并把「上次会话」写进 globalState。
      sessionChanged: async (params) => {
        await this.handleSessionChanged(panel, params as { sessionId?: string } | undefined)
        return null
      },
      // The settings screen is also reachable inside the chat webview (screen === 'settings'),
      // so it needs the same local-config channels as the dedicated config panel.
      getConfig: () => this.configManager.getAll(),
      saveConfig: async (params) => {
        await this.configManager.setAll(params as Record<string, string>)
        this.authManager.reconfigure()
        vscode.window.showInformationMessage('Configuration saved')
        return null
      },
      setTheme: async (params) => await this.handleSetTheme(params),
    }
  }

  /**
   * Persist the theme preference and echo the stored value back.
   *
   * The cross-panel broadcast is driven by `onDidChangeConfiguration` (see the
   * constructor), so a no-op write (same value) simply produces no event.
   */
  private async handleSetTheme(params: unknown): Promise<{ theme: string }> {
    const requested = (params as { theme?: unknown } | null | undefined)?.theme ?? params
    const theme = await this.configManager.setTheme(requested)
    return { theme }
  }

  /**
   * settings panel channels reachable as envelopes.
   * The server-side config ops (general/llm/tool-permission/mcp) are REST ops and
   * are answered by the bridge itself; only the local settings file + LLM lookups
   * need a host override here.
   */
  private configPanelOverrides(panel: vscode.WebviewPanel): HostOverrides {
    return {
      getConfig: () => this.configManager.getAll(),
      saveConfig: async (params) => {
        await this.configManager.setAll(params as Record<string, string>)
        this.authManager.reconfigure()
        vscode.window.showInformationMessage('Configuration saved')
        this.postToPanel(panel, { type: 'saved' } as ExtensionToWebView)
        return null
      },
      getProviders: () => this.apiClient.getLLMProviders(),
      getModels: (params) => {
        const provider = (params as { provider?: string } | undefined)?.provider
        if (!provider) throw new Error('getModels requires a provider')
        return this.apiClient.getLLMModels(provider)
      },
      setTheme: async (params) => await this.handleSetTheme(params),
    }
  }

  /** inline create-session webview channels reachable as envelopes. */
  private createSessionPanelOverrides(
    panel: vscode.WebviewPanel,
    workspacePath: string,
    onSessionCreated?: (created: CreatedSession) => void,
  ): HostOverrides {
    return {
      getProviders: () => this.apiClient.getLLMProviders(),
      getModels: (params) => {
        const provider = (params as { provider?: string } | undefined)?.provider
        if (!provider) throw new Error('getModels requires a provider')
        return this.apiClient.getLLMModels(provider)
      },
      createSession: async (params) => {
        const result = await this.apiClient.createSession(params as any)
        vscode.window.showInformationMessage('会话创建成功')
        panel.dispose()
        onSessionCreated?.({
          sessionId: result.session_id,
          category: (params as { category?: string } | undefined)?.category ?? 'normal',
        })
        return result
      },
      cancel: () => {
        panel.dispose()
        return null
      },
      browseWorkspace: async () => {
        const defaultUri = workspacePath ? vscode.Uri.file(workspacePath) : undefined
        const uris = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          defaultUri,
          title: '选择工作空间目录',
        })
        return uris && uris.length > 0 ? uris[0].fsPath : null
      },
    }
  }

  // 离开页面检测：只有"确实离开 + 确实回来"且离开超过 1 分钟才自动刷新。
  // 离开信号：panel 隐藏（切换 VS Code 内标签页）或窗口失焦（Alt+Tab 切到其他应用）
  // 回来信号：panel 重新可见，或窗口恢复焦点且该 panel 当前可见
  private static readonly LEAVE_TIMEOUT_MS = 60 * 1000 // 1 分钟
  // 记录每个 session 的"离开开始时间"（离开期间保留最早时间戳，回到页面时检查并清除）
  private webviewAwayTimestamps = new Map<string, number>()

  async openChat(sessionId: string, executionId?: string, viewColumn?: vscode.ViewColumn) {
    try {
      // Check if panel already exists and is not disposed
      const existingPanel = this.panels.get(sessionId)
      if (existingPanel) {
        try {
          existingPanel.reveal()
          this.markSessionOpened(sessionId)
          return
        } catch {
          // Panel was disposed, remove it and create a new one
          this.panels.delete(sessionId)
        }
      }

      // Get session info for title and category
      const sessionInfo = await this.apiClient.getSession(sessionId)
      const title = sessionInfo?.description || sessionId
      const category = sessionInfo?.category || 'normal'

      // Create new WebView panel (use provided column or default to One)
      const targetColumn = viewColumn ?? vscode.ViewColumn.One
      const panel = vscode.window.createWebviewPanel('broca.chat', `Broca: ${title}`, targetColumn, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
      })

      // Set HTML content with category and executionId
      panel.webview.html = this.getWebviewContent(panel.webview, sessionId, category, executionId)

      // Store executionId for this session (used by initializeSession for filtered history load)
      if (executionId) {
        this.sessionExecutionIds.set(sessionId, executionId)
      }

      // Store panel reference
      this.panels.set(sessionId, panel)
      this.markSessionOpened(sessionId)

      // Handle panel disposal
      panel.onDidDispose(() => {
        // Only fully dispose the socket if crew panel is not open
        if (!this.crewPanels.has(sessionId)) {
          this.disposeSession(sessionId)
        } else {
          // Just remove chat panel handlers from the existing socket
          const socketClient = this.socketClients.get(sessionId)
          if (socketClient) {
            socketClient.off('onConnect', 'chat')
            socketClient.off('onDisconnect', 'chat')
            socketClient.off('onMessage', 'chat')
            socketClient.off('onError', 'chat')
          }
        }
        this.sessionExecutionIds.delete(sessionId)
        this.panels.delete(sessionId)
        this.webviewAwayTimestamps.delete(sessionId)
      })

      // Handle messages from WebView
      const router = this.createPanelRouter(panel, this.chatPanelOverrides(sessionId, panel))
      panel.webview.onDidReceiveMessage(async (message: WebViewMessage) => {
        if ((await router.handleMessage(message, { sessionId })) === 'envelope') return
        console.log(
          '[ChatWebView] received from WebView:',
          message.type,
          message.payload ? Object.keys(message.payload) : '',
        )
        await this.handleWebViewMessage(sessionId, panel, message)
      })

      // Handle view state changes (pause/resume polling, auto-refresh on long absence)
      // 只有"确实离开 + 确实回来"才可能刷新：回来（可见）时检查离开时长，
      // 避免"留在页面没离开"（无离开记录）或"离开页面未返回"（仍隐藏）时误刷新。
      panel.onDidChangeViewState((e) => {
        if (e.webviewPanel.visible) {
          this.startRunnerPolling(sessionId, panel)
          // 回到页面：若曾离开且离开超过 1 分钟则刷新
          const awaySince = this.webviewAwayTimestamps.get(sessionId)
          if (awaySince !== undefined && Date.now() - awaySince >= ChatWebViewManager.LEAVE_TIMEOUT_MS) {
            this.postToPanel(panel, { type: 'refreshSession' } as ExtensionToWebView)
          }
          this.webviewAwayTimestamps.delete(sessionId)
        } else {
          this.stopRunnerPolling(sessionId)
          // 页面隐藏：记录离开时间（若尚未记录则保留最早离开时间）
          if (!this.webviewAwayTimestamps.has(sessionId)) {
            this.webviewAwayTimestamps.set(sessionId, Date.now())
          }
        }
      })
    } catch (error: any) {
      showErrorNotification(error, '打开聊天失败')
    }
  }

  // 窗口失去焦点（Alt+Tab 切到其他应用）：对每个 panel 记录"离开开始时间"。
  // 若已处于离开状态则保留最早时间戳，避免被更晚的 blur 覆盖而缩短离开时长。
  private _onWindowBlur(): void {
    const now = Date.now()
    for (const [sessionId] of this.panels) {
      if (!this.webviewAwayTimestamps.has(sessionId)) {
        this.webviewAwayTimestamps.set(sessionId, now)
      }
    }
  }

  // 窗口恢复焦点（切回 VS Code）：仅当用户确实回到该页面（panel 当前可见）时才检查是否刷新。
  // 若 panel 仍隐藏（用户切走页面后还没回来），只保留离开记录，不刷新、不清除。
  private _onWindowFocus(): void {
    const now = Date.now()
    for (const [sessionId, panel] of this.panels) {
      if (!panel.visible) continue // 页面仍隐藏：用户还没回到该页面，不刷新
      const awaySince = this.webviewAwayTimestamps.get(sessionId)
      if (awaySince !== undefined && now - awaySince >= ChatWebViewManager.LEAVE_TIMEOUT_MS) {
        this.postToPanel(panel, { type: 'refreshSession' } as ExtensionToWebView)
      }
      this.webviewAwayTimestamps.delete(sessionId)
    }
  }

  async openConfigPage() {
    const panel = vscode.window.createWebviewPanel('broca.config', 'Broca Settings', vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
    })

    panel.webview.html = this.getConfigWebviewContent(panel.webview)
    this.settingsPanels.add(panel)
    panel.onDidDispose(() => this.settingsPanels.delete(panel))

    // Helper: determine if an error represents a missing/corrupt config file (404/500)
    const isFileError = (e: any): boolean => e?.response?.status === 404 || e?.response?.status === 500

    // Helper: return empty config shape for a given kind
    const emptyConfigFor = (kind: string): any => {
      if (kind === 'toolPermission') return { tools: {} }
      return {}
    }

    // envelope path first (settings panels can call the config ops
    // through the bridge); legacy `{ type, payload }` messages keep the switch below.
    const configRouter = this.createPanelRouter(panel, this.configPanelOverrides(panel))
    panel.webview.onDidReceiveMessage(async (message: WebViewMessage) => {
      if ((await configRouter.handleMessage(message)) === 'envelope') return
      if (message.type === 'getConfig') {
        this.postToPanel(panel, {
          type: 'config',
          payload: this.configManager.getAll(),
        } as ExtensionToWebView)
      } else if (message.type === 'saveConfig') {
        console.log('[ChatWebView] Received saveConfig:', JSON.stringify(message.payload))
        try {
          await this.configManager.setAll(message.payload)
          console.log('[ChatWebView] Config saved, reconfiguring auth')
          this.authManager.reconfigure()
          vscode.window.showInformationMessage('Configuration saved')
          this.postToPanel(panel, { type: 'saved' } as ExtensionToWebView)
        } catch (error: any) {
          console.error('[ChatWebView] Failed to save config:', error)
          showErrorNotification(error, 'Failed to save configuration')
          this.postToPanel(panel, {
            type: 'error',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      } else if (message.type === 'getProviders') {
        try {
          const providers = await this.apiClient.getLLMProviders()
          this.postToPanel(panel, {
            type: 'providers',
            payload: providers,
          } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'error',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      } else if (message.type === 'getModels') {
        try {
          const models = await this.apiClient.getLLMModels(message.payload.provider)
          this.postToPanel(panel, {
            type: 'models',
            payload: models,
          } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'error',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      }
      // ==================== Server-side config panels ====================
      else if (message.type === 'getGeneralConfig') {
        try {
          const config = await this.apiClient.getGeneralConfig()
          this.postToPanel(panel, {
            type: 'generalConfig',
            payload: { config, damaged: false },
          } as ExtensionToWebView)
        } catch (error: any) {
          if (isFileError(error)) {
            this.postToPanel(panel, {
              type: 'generalConfig',
              payload: { config: emptyConfigFor('general'), damaged: true },
            } as ExtensionToWebView)
          } else {
            this.postToPanel(panel, {
              type: 'generalConfigError',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
        }
      } else if (message.type === 'saveGeneralConfig') {
        try {
          await this.apiClient.saveGeneralConfig(message.payload)
          this.postToPanel(panel, { type: 'generalConfigSaved' } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'generalConfigError',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      } else if (message.type === 'getLLMConfig') {
        try {
          const config = await this.apiClient.getLLMConfig()
          this.postToPanel(panel, {
            type: 'llmConfig',
            payload: { config, damaged: false },
          } as ExtensionToWebView)
        } catch (error: any) {
          if (isFileError(error)) {
            this.postToPanel(panel, {
              type: 'llmConfig',
              payload: { config: emptyConfigFor('llm'), damaged: true },
            } as ExtensionToWebView)
          } else {
            this.postToPanel(panel, {
              type: 'llmConfigError',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
        }
      } else if (message.type === 'saveLLMConfig') {
        try {
          await this.apiClient.saveLLMConfig(message.payload)
          this.postToPanel(panel, { type: 'llmConfigSaved' } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'llmConfigError',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      } else if (message.type === 'getToolPermissionConfig') {
        try {
          const config = await this.apiClient.getToolPermissionConfig()
          this.postToPanel(panel, {
            type: 'toolPermission',
            payload: { config, damaged: false },
          } as ExtensionToWebView)
        } catch (error: any) {
          if (isFileError(error)) {
            this.postToPanel(panel, {
              type: 'toolPermission',
              payload: { config: emptyConfigFor('toolPermission'), damaged: true },
            } as ExtensionToWebView)
          } else {
            this.postToPanel(panel, {
              type: 'toolPermissionError',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
        }
      } else if (message.type === 'saveToolPermissionConfig') {
        try {
          await this.apiClient.saveToolPermissionConfig(message.payload)
          this.postToPanel(panel, { type: 'toolPermissionSaved' } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'toolPermissionError',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      } else if (message.type === 'getMcpConfig') {
        try {
          const config = await this.apiClient.getMcpConfig()
          this.postToPanel(panel, {
            type: 'mcpConfig',
            payload: { config, damaged: false },
          } as ExtensionToWebView)
        } catch (error: any) {
          if (isFileError(error)) {
            this.postToPanel(panel, {
              type: 'mcpConfig',
              payload: { config: emptyConfigFor('mcp'), damaged: true },
            } as ExtensionToWebView)
          } else {
            this.postToPanel(panel, {
              type: 'mcpError',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
        }
      } else if (message.type === 'saveMcpConfig') {
        try {
          await this.apiClient.saveMcpConfig(message.payload)
          this.postToPanel(panel, { type: 'mcpSaved' } as ExtensionToWebView)
        } catch (error: any) {
          this.postToPanel(panel, {
            type: 'mcpError',
            payload: { message: extractErrorMessage(error) },
          } as ExtensionToWebView)
        }
      }
    })
  }

  async openCrewPanel(sessionId: string) {
    try {
      const sessionInfo = await this.apiClient.getSession(sessionId)
      const title = sessionInfo?.description || sessionId

      const panel = vscode.window.createWebviewPanel(
        'broca.crews',
        `Broca: 编排管理 - ${title}`,
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
        },
      )

      panel.webview.html = this.getCrewWebviewContent(panel.webview, sessionId)

      // Store crew panel reference
      this.crewPanels.set(sessionId, panel)

      panel.onDidDispose(() => {
        this.crewPanels.delete(sessionId)
        // If no chat panel is open either, fully dispose the socket
        if (!this.panels.has(sessionId)) {
          this.disposeSession(sessionId)
        }
      })

      const crewRouter = this.createPanelRouter(panel, this.chatPanelOverrides(sessionId, panel))
      panel.webview.onDidReceiveMessage(async (message: WebViewMessage) => {
        if ((await crewRouter.handleMessage(message, { sessionId })) === 'envelope') return
        console.log('[CrewPanel] received:', message.type)
        await this.handleWebViewMessage(sessionId, panel, message)
      })

      // Ensure Socket connection exists for real-time crew events
      // (chat panel's initializeSession also creates one, but crew panel may open standalone)
      if (!this.socketClients.has(sessionId)) {
        this.initializeCrewSocket(sessionId, panel)
      }
    } catch (error: any) {
      showErrorNotification(error, '打开编排管理失败')
    }
  }

  private async initializeCrewSocket(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const socketClient = new SocketClient(this.configManager, () => this.authManager.token)
      socketClient.onAuthError = this._onAuthError
      this.socketClients.set(sessionId, socketClient)

      socketClient.setEventHandlers({
        onConnect: () => {
          console.log('[CrewSocket] connected for', sessionId)
        },
        onDisconnect: () => {
          console.log('[CrewSocket] disconnected for', sessionId)
        },
        onMessage: (msg) => {
          // Only forward crew events to the crew panel. The payload is the whole
          // Message: the shared `crewSlice` parses `data.crew_event` /
          // `data.payload` (the very shape Web dispatches on `crewEvent`).
          if (isCrewEventMessage(msg)) this.postToPanel(panel, crewEventDownlink(msg))
        },
        onError: (error) => {
          console.error('[CrewSocket] error:', error.message)
        },
      })

      await socketClient.connect()
      // Subscribe only to crew channel (not chat)
      const unsub = await socketClient.subscribe(sessionId)
      this.socketUnsubs.set(sessionId, unsub)
      console.log('[CrewSocket] subscribed to crew:', sessionId)
    } catch (error: any) {
      console.warn('[CrewSocket] initialization failed:', error)
    }
  }

  async openCreateSessionDialog(onSessionCreated?: (created: CreatedSession) => void) {
    // Close existing panel if any
    if (this.createSessionPanel) {
      try {
        this.createSessionPanel.dispose()
      } catch {}
      this.createSessionPanel = null
    }

    const panel = vscode.window.createWebviewPanel(
      'broca.createSession',
      '创建会话',
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
      },
    )

    this.createSessionPanel = panel
    panel.onDidDispose(() => {
      this.createSessionPanel = null
    })

    // Get workspace path for pre-fill
    const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || ''

    panel.webview.html = this.getCreateSessionHtml(workspacePath)

    // envelope path first; the legacy switch below stays for the
    // inline create-session webview that still posts `{ type, payload }`.
    const createSessionRouter = this.createPanelRouter(
      panel,
      this.createSessionPanelOverrides(panel, workspacePath, onSessionCreated),
    )
    panel.webview.onDidReceiveMessage(async (message: WebViewMessage) => {
      if ((await createSessionRouter.handleMessage(message)) === 'envelope') return
      switch (message.type) {
        case 'getProviders':
          try {
            const providers = await this.apiClient.getLLMProviders()
            this.postToPanel(panel, { type: 'providers', payload: providers } as ExtensionToWebView)
          } catch (error: any) {
            this.postToPanel(panel, {
              type: 'error',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
          break

        case 'getModels':
          try {
            const models = await this.apiClient.getLLMModels(message.payload.provider)
            this.postToPanel(panel, { type: 'models', payload: models } as ExtensionToWebView)
          } catch (error: any) {
            this.postToPanel(panel, {
              type: 'error',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
          break

        case 'createSession':
          try {
            const result = await this.apiClient.createSession(message.payload)
            this.postToPanel(panel, { type: 'sessionCreated', payload: result } as ExtensionToWebView)
            vscode.window.showInformationMessage('会话创建成功')
            panel.dispose()
            onSessionCreated?.({
              sessionId: result.session_id,
              category: message.payload?.category ?? 'normal',
            })
          } catch (error: any) {
            this.postToPanel(panel, {
              type: 'error',
              payload: { message: extractErrorMessage(error, '创建会话失败') },
            } as ExtensionToWebView)
          }
          break

        case 'cancel':
          panel.dispose()
          break

        case 'browseWorkspace':
          try {
            const defaultUri = workspacePath ? vscode.Uri.file(workspacePath) : undefined
            const uris = await vscode.window.showOpenDialog({
              canSelectFolders: true,
              canSelectFiles: false,
              canSelectMany: false,
              defaultUri,
              title: '选择工作空间目录',
            })
            if (uris && uris.length > 0) {
              this.postToPanel(panel, { type: 'workspacePath', payload: uris[0].fsPath } as ExtensionToWebView)
            }
          } catch (error: any) {
            this.postToPanel(panel, {
              type: 'error',
              payload: { message: extractErrorMessage(error) },
            } as ExtensionToWebView)
          }
          break
      }
    })
  }

  private getCreateSessionHtml(workspacePath: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Create Session</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 13px;
      background: var(--vscode-editor-background, #1e1e1e);
      color: var(--vscode-editor-foreground, #cccccc);
      padding: 20px;
    }
    .container { max-width: 480px; margin: 0 auto; }
    h1 { font-size: 18px; font-weight: 600; margin-bottom: 20px; }
    .field { margin-bottom: 16px; }
    label {
      display: block;
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 4px;
      color: var(--vscode-descriptionForeground, #888);
    }
    input, select {
      width: 100%;
      padding: 8px 10px;
      background: var(--vscode-input-background, #3c3c3c);
      color: var(--vscode-input-foreground, #cccccc);
      border: 1px solid var(--vscode-input-border, #555);
      border-radius: 4px;
      font-size: 13px;
      outline: none;
    }
    input:focus, select:focus {
      border-color: var(--vscode-focusBorder, #007fd4);
    }
    input::placeholder { color: var(--vscode-input-placeholderForeground, #888); }
    .hint { font-size: 11px; color: var(--vscode-descriptionForeground, #888); margin-top: 3px; }
    .buttons {
      display: flex;
      gap: 8px;
      margin-top: 24px;
      justify-content: flex-end;
    }
    button {
      padding: 8px 20px;
      border: none;
      border-radius: 4px;
      font-size: 13px;
      cursor: pointer;
      font-weight: 500;
    }
    .btn-primary {
      background: var(--vscode-button-background, #007acc);
      color: var(--vscode-button-foreground, #fff);
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground, #005a9e); }
    .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-secondary {
      background: var(--vscode-button-secondaryBackground, #3a3d41);
      color: var(--vscode-button-secondaryForeground, #ccc);
    }
    .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
    .error {
      color: var(--vscode-errorForeground, #f48771);
      font-size: 12px;
      margin-top: 8px;
      display: none;
    }
    .category-group { margin-bottom: 20px; }
    .category-option {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      margin-bottom: 8px;
      border: 1px solid var(--vscode-input-border, #555);
      border-radius: 6px;
      cursor: pointer;
      transition: border-color 0.2s, background 0.2s;
    }
    .category-option:hover {
      border-color: var(--vscode-focusBorder, #007fd4);
      background: var(--vscode-list-hoverBackground, #2a2d2e);
    }
    .category-option.selected {
      border-color: var(--vscode-focusBorder, #007fd4);
      background: var(--vscode-list-activeSelectionBackground, #04395e);
    }
    .category-option input[type="radio"] {
      margin-top: 2px;
      accent-color: var(--vscode-focusBorder, #007fd4);
      width: auto;
      flex-shrink: 0;
    }
    .category-label { font-weight: 500; font-size: 13px; }
    .category-desc { font-size: 11px; color: var(--vscode-descriptionForeground, #888); margin-top: 2px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>创建会话</h1>

    <div class="field">
      <label>会话类型</label>
      <div class="category-group">
        <div class="category-option selected" data-category="normal" onclick="selectCategory(this)">
          <input type="radio" name="category" value="normal" checked>
          <div>
            <div class="category-label">普通会话</div>
            <div class="category-desc">创建内置Agent，适合日常对话和任务</div>
          </div>
        </div>
        <div class="category-option" data-category="agent-orchestration" onclick="selectCategory(this)">
          <input type="radio" name="category" value="agent-orchestration">
          <div>
            <div class="category-label">Agent编排会话</div>
            <div class="category-desc">从工作空间加载自定义Agent，适合多Agent编排工作流</div>
          </div>
        </div>
      </div>
    </div>

    <div class="field">
      <label for="description">描述</label>
      <input id="description" type="text" placeholder="例如：调试登录问题（可选）" />
      <div class="hint">可选，留空则跳过</div>
    </div>

    <div class="field">
      <label for="provider">LLM 提供商</label>
      <select id="provider">
        <option value="">-- 使用 LLM 配置默认 --</option>
      </select>
      <div class="hint">选择提供商，留空则使用默认配置</div>
    </div>

    <div class="field">
      <label for="model">LLM 模型</label>
      <select id="model" disabled>
        <option value="">-- 请先选择提供商 --</option>
      </select>
      <div class="hint">选择模型，留空则使用提供商默认模型</div>
    </div>

    <div class="field">
      <label for="workspace">工作空间</label>
      <div style="display:flex;gap:6px;">
        <input id="workspace" type="text" value="${workspacePath}" placeholder="工作空间路径" style="flex:1;" />
        <button id="browseBtn" class="btn-secondary" style="white-space:nowrap;padding:8px 12px;flex-shrink:0;">浏览...</button>
      </div>
      <div class="hint">会话的工作目录，可直接输入或点击「浏览」选择文件夹</div>
    </div>

    <div class="error" id="errorMsg"></div>

    <div class="buttons">
      <button class="btn-secondary" id="cancelBtn">取消</button>
      <button class="btn-primary" id="createBtn">创建会话</button>
    </div>
  </div>

  <script>
    (function() {
      const vscode = acquireVsCodeApi();
      const providerSelect = document.getElementById('provider');
      const modelSelect = document.getElementById('model');
      const createBtn = document.getElementById('createBtn');
      const cancelBtn = document.getElementById('cancelBtn');
      const errorMsg = document.getElementById('errorMsg');
      const descriptionInput = document.getElementById('description');
      const workspaceInput = document.getElementById('workspace');
      const browseBtn = document.getElementById('browseBtn');
      const categoryInputs = document.querySelectorAll('input[name="category"]');

      let providers = [];
      let models = [];

      function selectCategory(el) {
        document.querySelectorAll('.category-option').forEach(opt => opt.classList.remove('selected'));
        el.classList.add('selected');
        el.querySelector('input[type="radio"]').checked = true;
      }

      // Request providers on load
      vscode.postMessage({ type: 'getProviders' });

      // Listen for messages
      window.addEventListener('message', (event) => {
        const msg = event.data;
        switch (msg.type) {
          case 'providers':
            providers = msg.payload || [];
            renderProviders();
            break;
          case 'models':
            models = msg.payload || [];
            renderModels();
            break;
          case 'sessionCreated':
            createBtn.disabled = false;
            createBtn.textContent = '创建会话';
            break;
          case 'workspacePath':
            workspaceInput.value = msg.payload;
            break;
          case 'error':
            createBtn.disabled = false;
            createBtn.textContent = '创建会话';
            errorMsg.textContent = msg.payload?.message || 'Unknown error';
            errorMsg.style.display = 'block';
            break;
        }
      });

      function renderProviders() {
        providerSelect.innerHTML = '<option value="">-- 使用 LLM 配置默认 --</option>';
        providers.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.name || p.id;
          providerSelect.appendChild(opt);
        });
      }

      function renderModels() {
        modelSelect.innerHTML = '<option value="">-- 使用 LLM 配置默认 --</option>';
        models.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.name || m.id;
          modelSelect.appendChild(opt);
        });
        modelSelect.disabled = false;
      }

      // When provider changes, fetch models
      providerSelect.addEventListener('change', () => {
        const provider = providerSelect.value;
        modelSelect.disabled = true;
          modelSelect.innerHTML = '<option value="">加载中...</option>';
        models = [];
        if (provider) {
          vscode.postMessage({ type: 'getModels', payload: { provider } });
        } else {
          modelSelect.innerHTML = '<option value="">-- 请先选择提供商 --</option>';
        }
      });

      // Browse button — open VS Code directory picker
      browseBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'browseWorkspace' });
      });

      createBtn.addEventListener('click', () => {
        createBtn.disabled = true;
        createBtn.textContent = '创建中...';
        errorMsg.style.display = 'none';

        const description = descriptionInput.value.trim() || undefined;
        const provider = providerSelect.value || undefined;
        const model = modelSelect.value || undefined;
        const workspace = workspaceInput.value.trim() || undefined;
        const category = document.querySelector('input[name="category"]:checked')?.value || 'normal';

        vscode.postMessage({
          type: 'createSession',
          payload: { description, workspace, provider, model, category }
        });
      });

      cancelBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'cancel' });
      });
    })();
  </script>
</body>
</html>`
  }

  private async handleWebViewMessage(sessionId: string, panel: vscode.WebviewPanel, message: WebViewMessage) {
    switch (message.type) {
      case 'ready':
        await this.initializeSession(sessionId, panel)
        break

      case 'sendMessage':
        await this.handleSendMessage(sessionId, panel, message.payload)
        break

      case 'loadHistory':
        await this.handleLoadHistory(sessionId, panel, message.payload)
        break

      case 'respondPermission':
        await this.handlePermissionResponse(sessionId, message.payload)
        break

      case 'respondAgentQuery':
        await this.handleAgentQueryResponse(sessionId, message.payload)
        break

      case 'redo':
        await this.sendCommand(sessionId, 'redo', message.payload)
        break

      case 'undo':
        await this.sendCommand(sessionId, 'undo', message.payload)
        break

      case 'abort':
        await this.sendCommand(sessionId, 'abort', message.payload)
        break

      case 'openCrewPanel':
        this.openCrewPanel(sessionId)
        break

      case 'openChat':
        // `newPanel`（会话管理里双击卡片）→ 本列新开一个 tab（VS Code 的 webview 面板
        // 同列共存为 tab，不分屏）；否则沿用默认列。目标会话已有面板时 `openChat`
        // 只 reveal，不会再开第二个。
        await this.openChat(
          message.payload.sessionId,
          message.payload.executionId,
          planOpenInNewPanel(message.payload) ? (panel.viewColumn ?? vscode.ViewColumn.One) : undefined,
        )
        break

      case 'sessionChanged':
        await this.handleSessionChanged(panel, message.payload)
        break

      case 'runnerAction':
        await this.handleRunnerAction(sessionId, panel, message.payload)
        break

      case 'fetchRunnerStatus':
        await this.handleFetchRunnerStatus(sessionId, panel)
        break

      case 'fetchSessionStats':
        await this.handleFetchSessionStats(sessionId, panel)
        break

      case 'getSession':
        await this.handleGetSession(sessionId, panel)
        break

      case 'fetchAgents':
        await this.handleFetchAgents(sessionId, panel)
        break

      case 'openFile':
        this.handleOpenFile(message.payload)
        break

      case 'uploadFile':
        await this.handleUploadFile(panel, message.payload)
        break

      case 'refreshChat':
        await this.handleRefreshChat(sessionId, panel)
        break

      case 'fetchTasks':
        await this.handleFetchTasks(panel, message.payload)
        break

      case 'fetchTaskDetail':
        await this.handleFetchTaskDetail(panel, message.payload)
        break

      case 'createTask':
        await this.handleCreateTask(panel, message.payload)
        break

      case 'updateTask':
        await this.handleUpdateTask(panel, message.payload)
        break

      case 'deleteTask':
        await this.handleDeleteTask(panel, message.payload)
        break

      case 'addTaskComment':
        await this.handleAddTaskComment(panel, message.payload)
        break

      case 'fetchJobs':
        await this.handleFetchJobs(panel, message.payload)
        break

      case 'fetchJobDetail':
        await this.handleFetchJobDetail(panel, message.payload)
        break

      case 'executeJob':
        await this.handleExecuteJob(panel, message.payload)
        break

      case 'pauseJob':
        await this.handlePauseJob(panel, message.payload)
        break

      case 'resumeJob':
        await this.handleResumeJob(panel, message.payload)
        break

      case 'deleteJob':
        await this.handleDeleteJob(panel, message.payload)
        break

      // ==================== Crew (Orchestration) handlers ====================
      case 'fetchCrewExecutions':
        await this.handleFetchCrewExecutions(panel, message.payload)
        break

      case 'fetchCrewDetail':
        await this.handleFetchCrewDetail(panel, message.payload)
        break

      case 'submitCrew':
        await this.handleSubmitCrew(panel, message.payload)
        break

      case 'abortCrew':
        await this.handleAbortCrew(panel, message.payload)
        break

      case 'deleteCrew':
        await this.handleDeleteCrew(panel, message.payload)
        break

      case 'fetchCrewConfigs':
        await this.handleFetchCrewConfigs(panel, message.payload)
        break

      case 'fetchCrewConfigDetail':
        await this.handleFetchCrewConfigDetail(panel, message.payload)
        break

      case 'saveCrewConfig':
        await this.handleSaveCrewConfig(panel, message.payload)
        break

      case 'openCrewConfigFile':
        await this.handleOpenCrewConfigFile(message.payload)
        break

      case 'confirmAction':
        await this.handleConfirmAction(panel, message.payload)
        break

      // ==================== Agent Config handlers ====================
      case 'fetchAgentConfig':
        await this.handleFetchAgentConfig(sessionId, panel, message.payload)
        break

      case 'updateAgentConfig':
        await this.handleUpdateAgentConfig(sessionId, panel, message.payload)
        break

      case 'fetchLLMProviders':
        await this.handleFetchLLMProviders(panel)
        break

      case 'fetchLLMModels':
        await this.handleFetchLLMModels(panel, message.payload)
        break

      case 'fetchAvailableTools':
        await this.handleFetchAvailableTools(sessionId, panel)
        break

      case 'fetchAvailableSkills':
        await this.handleFetchAvailableSkills(sessionId, panel)
        break

      // ==================== Commands handlers ====================
      case 'fetchCommands':
        await this.handleFetchCommands(panel)
        break

      // ==================== Files completion handlers ====================
      case 'listFiles':
        await this.handleListFiles(panel, sessionId, message.payload)
        break

      // ==================== Turn summary (concise mode) handlers ====================
      case 'fetchTurns':
        await this.handleFetchTurns(panel, message.payload)
        break

      // ==================== Search handlers ====================
      case 'searchMessages':
        await this.handleSearchMessages(panel, sessionId, message.payload)
        break

      case 'getSearchFilters':
        await this.handleGetSearchFilters(panel, sessionId)
        break

      // ==================== File diff handlers ====================
      case 'viewDiff':
        await this.handleViewFileDiff(panel, sessionId, message.payload)
        break

      // ==================== Voice input handlers ====================
      case 'checkVoiceInput':
        await this.handleCheckVoiceInput(panel)
        break

      case 'startVoiceInput':
        await this.handleStartVoiceInput(panel)
        break

      case 'stopVoiceInput':
        this.handleStopVoiceInput(panel)
        break
    }
  }

  private async initializeSession(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      // If socket already exists (e.g., created by crew panel), skip reconnection
      if (this.socketClients.has(sessionId)) {
        // Register chat panel handlers on the existing socket
        const existingClient = this.socketClients.get(sessionId)!
        existingClient.on('onConnect', 'chat', () => {
          this.postToPanel(panel, { type: 'connected', payload: { connected: true } } as ExtensionToWebView)
        })
        existingClient.on('onDisconnect', 'chat', () => {
          this.postToPanel(panel, { type: 'connected', payload: { connected: false } } as ExtensionToWebView)
        })
        existingClient.on('onMessage', 'chat', (msg) => {
          // Crew events belong to the `crew:<session_id>` subscription: they are
          // delivered by the socket's default (crew) handler, never as chat messages.
          if (isCrewEventMessage(msg)) return
          this.postToPanel(panel, { type: 'message', payload: msg } as ExtensionToWebView)
        })
        existingClient.on('onError', 'chat', (error) => {
          const errorInfo = (error as any)?.data || {}
          this.postToPanel(panel, {
            type: 'error',
            payload: {
              message: errorInfo.content || errorInfo.message || extractErrorMessage(error),
              severity: errorInfo.severity || 'error',
              recovery_hint: errorInfo.recovery_hint,
            },
          } as ExtensionToWebView)
        })
        // `SocketClient.on()` 不重放已发生的事件：复用已有 socket 时（crew 面板先建、
        // 或 panel reload），`onConnect` 早已触发过，必须显式补发当前状态，否则
        // webview 的 Realtime store 永远停在「连接中」（输入框显示「停止」、发不出消息）。
        this.postConnectionState(panel, existingClient.connected)
        // Still need to fetch agents and history for the chat panel
        await this.fetchAgentsAndHistory(sessionId, panel)
        return
      }

      // Create socket client
      const socketClient = new SocketClient(this.configManager, () => this.authManager.token)
      socketClient.onAuthError = this._onAuthError
      this.socketClients.set(sessionId, socketClient)

      // Set up socket event handlers
      socketClient.setEventHandlers({
        onConnect: () => this.postConnectionState(panel, true),
        onDisconnect: () => this.postConnectionState(panel, false),
        onMessage: (msg) => {
          // Crew events ride the `crew:<session_id>` subscription only (Web never
          // routes them into the chat stream either). Forward them to the crew
          // panel when it exists, and never let them into the chat message list.
          if (isCrewEventMessage(msg)) {
            const crewPanel = this.crewPanels.get(sessionId)
            if (crewPanel) this.postToPanel(crewPanel, crewEventDownlink(msg))
            return
          }
          this.postToPanel(panel, { type: 'message', payload: msg } as ExtensionToWebView)
        },
        onError: (error) => {
          const errorInfo = (error as any)?.data || {}
          this.postToPanel(panel, {
            type: 'error',
            payload: {
              message: errorInfo.content || errorInfo.message || extractErrorMessage(error),
              severity: errorInfo.severity || 'error',
              recovery_hint: errorInfo.recovery_hint,
            },
          } as ExtensionToWebView)
        },
      })

      // Connect and subscribe
      console.log('[ChatWebView] Connecting socket...')
      await socketClient.connect()
      // 幂等补发一次状态：`connect()` 在 socket 已连接时会提前返回、不再触发
      // `onConnect`，只靠回调会让 webview 停在「连接中」。
      this.postConnectionState(panel, socketClient.connected)
      console.log('[ChatWebView] Socket connected, subscribing...')
      const unsub = await socketClient.subscribe(sessionId)
      this.socketUnsubs.set(sessionId, unsub)
      console.log('[ChatWebView] Subscribed to', sessionId)

      // Fetch session agents, history, and start polling
      await this.fetchAgentsAndHistory(sessionId, panel)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, 'Failed to initialize') },
      } as ExtensionToWebView)
    }
  }

  private async fetchAgentsAndHistory(sessionId: string, panel: vscode.WebviewPanel) {
    // Fetch session agents and send default agent ID to WebView
    try {
      console.log('[ChatWebView] Fetching agents for', sessionId)
      const agents = await this.apiClient.getSessionAgents(sessionId)
      console.log(
        '[ChatWebView] Agents:',
        JSON.stringify(agents.map((a: any) => ({ id: a.agent_id, role: a.role, name: a.name }))),
      )
      const defaultAgentId =
        agents.find((a: any) => a.role === 'main_agent' || a.role === 'main-agent')?.agent_id || agents[0]?.agent_id
      console.log('[ChatWebView] defaultAgentId:', defaultAgentId)
      if (defaultAgentId) {
        this.postToPanel(panel, {
          type: 'agents',
          payload: { agents, defaultAgentId },
        } as ExtensionToWebView)
      }
    } catch (e) {
      console.error('[ChatWebView] Failed to fetch agents:', e)
    }

    // Load initial history (with executionId filter if set)
    const execId = this.sessionExecutionIds.get(sessionId)
    await this.handleLoadHistory(sessionId, panel, { skip: 0, limit: 50, executionId: execId })

    // Start runner polling
    this.startRunnerPolling(sessionId, panel)
  }

  private async handleSendMessage(
    sessionId: string,
    panel: vscode.WebviewPanel,
    payload: { content: string; receiverId?: string; subscription?: string; files?: any[]; messageId?: string },
  ) {
    const socketClient = this.socketClients.get(sessionId)
    console.log('[ChatWebView] handleSendMessage:', {
      sessionId,
      hasSocket: !!socketClient,
      receiverId: payload.receiverId,
      subscription: payload.subscription,
      content: payload.content?.substring(0, 50),
    })

    if (!socketClient) {
      console.log('[ChatWebView] No socket client for session:', sessionId)
      this.postToPanel(panel, { type: 'error', payload: { message: 'Not connected' } } as ExtensionToWebView)
      return
    }

    // Use the messageId from the WebView so echoes can be deduplicated
    const messageId = payload.messageId || `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`

    try {
      console.log('[ChatWebView] Calling socket.sendUserMessage...')
      await socketClient.sendUserMessage({
        messageId,
        content: payload.content,
        receiverId: payload.receiverId,
        subscription: payload.subscription,
        files: payload.files,
      })
      console.log('[ChatWebView] socket.sendUserMessage completed successfully')
    } catch (error: any) {
      console.log('[ChatWebView] socket.sendUserMessage FAILED:', error.message)
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, 'Send failed') },
      } as ExtensionToWebView)
    }
  }

  private async handleLoadHistory(
    sessionId: string,
    panel: vscode.WebviewPanel,
    payload: { skip: number; limit: number; executionId?: string },
  ) {
    try {
      const response = await this.apiClient.getSessionMessages(
        sessionId,
        payload.skip,
        payload.limit,
        payload.executionId,
      )
      this.postToPanel(panel, {
        type: 'historyLoaded',
        payload: {
          messages: response.messages,
          total: response.total,
          skip: payload.skip,
          limit: payload.limit,
        },
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, 'Failed to load history') },
      } as ExtensionToWebView)
    }
  }

  private async handlePermissionResponse(
    sessionId: string,
    payload: { granted: boolean; session_action?: string; requestId?: string; receiverId?: string },
  ) {
    const socketClient = this.socketClients.get(sessionId)
    if (!socketClient) return

    try {
      await socketClient.sendPermissionResponse({
        granted: payload.granted,
        session_action: payload.session_action,
        requestId: payload.requestId,
        receiverId: payload.receiverId,
        subscription: sessionId,
      })
    } catch (error: any) {
      console.error('Failed to send permission response:', error)
    }
  }

  private async handleAgentQueryResponse(
    sessionId: string,
    payload: { answer: string; requestId?: string; receiverId?: string },
  ) {
    const socketClient = this.socketClients.get(sessionId)
    if (!socketClient) return

    try {
      await socketClient.sendUserAnswer({
        answer: payload.answer,
        requestId: payload.requestId,
        receiverId: payload.receiverId,
        subscription: sessionId,
      })
    } catch (error: any) {
      console.error('Failed to send agent query response:', error)
    }
  }

  private async sendCommand(
    sessionId: string,
    command: string,
    payload?: { receiverId?: string; targetMessageId?: string; level?: string },
  ) {
    const socketClient = this.socketClients.get(sessionId)
    if (!socketClient) return

    try {
      await socketClient.sendCommand({
        command,
        arguments: payload ? { target_message_id: payload.targetMessageId, level: payload.level } : undefined,
        receiverId: payload?.receiverId,
        subscription: sessionId,
      })
    } catch (error: any) {
      console.error(`Failed to send ${command} command:`, error)
    }
  }

  private async handleRunnerAction(
    sessionId: string,
    panel: vscode.WebviewPanel,
    payload: { action: 'start' | 'stop' | 'restart'; sessionId: string },
  ) {
    try {
      if (payload.action === 'stop') {
        await this.apiClient.stopRunner(sessionId)
        // 轮询确认 runner 真正退出（最多 10 次 × 1s = 10s）
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 1000))
          try {
            const status = await this.apiClient.getRunnerStatus(sessionId)
            if (status) {
              this.postToPanel(panel, { type: 'runnerStatus', payload: status } as ExtensionToWebView)
              if (status.status === 'dead' || status.status === 'none') break
            } else {
              break // runner 已完全移除
            }
          } catch {
            break
          }
        }
      } else {
        await this.apiClient.restartRunner(sessionId)
        // 轮询等待 runner 真正变为 alive（最多等 30 秒，每 2 秒检查一次）
        // 避免立即 getRunnerStatus() 时 runner 尚在 'starting' 状态，
        // 导致 WebView 中 runnerAlive computed 未变为 true，AgentSidebar 的自动轮询无法启动
        for (let i = 0; i < 15; i++) {
          try {
            const status = await this.apiClient.getRunnerStatus(sessionId)
            if (status) {
              this.postToPanel(panel, { type: 'runnerStatus', payload: status } as ExtensionToWebView)
              if (status.status === 'alive') {
                break
              }
            }
          } catch {}
          await new Promise((r) => setTimeout(r, 2000))
        }
      }
      this.postToPanel(panel, { type: 'runnerActionResult', payload: { success: true } } as ExtensionToWebView)
    } catch (error: any) {
      showErrorNotification(error, 'Runner action failed')
      this.postToPanel(panel, {
        type: 'runnerActionResult',
        payload: { success: false, error: extractErrorMessage(error) },
      } as ExtensionToWebView)
    }
  }

  private async handleFetchRunnerStatus(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const status = await this.apiClient.getRunnerStatus(sessionId)
      this.postToPanel(panel, { type: 'runnerStatus', payload: status } as ExtensionToWebView)
    } catch (error: any) {
      console.error('Failed to fetch runner status:', error)
    }
  }

  private async handleFetchSessionStats(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const stats = await this.apiClient.getSessionStats(sessionId)
      this.postToPanel(panel, { type: 'sessionStats', payload: stats } as ExtensionToWebView)
    } catch (error: any) {
      console.error('Failed to fetch session stats:', error)
    }
  }

  private async handleGetSession(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const session = await this.apiClient.getSession(sessionId)
      this.postToPanel(panel, { type: 'session', payload: session } as ExtensionToWebView)
    } catch (error: any) {
      console.error('Failed to fetch session:', error)
    }
  }

  private async handleFetchAgents(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const agents = await this.apiClient.getSessionAgents(sessionId)
      const defaultAgentId =
        agents.find((a: any) => a.role === 'main_agent' || a.role === 'main-agent')?.agent_id || agents[0]?.agent_id
      this.postToPanel(panel, {
        type: 'agents',
        payload: { agents, defaultAgentId },
      } as ExtensionToWebView)
    } catch (error: any) {
      console.error('Failed to fetch agents:', error)
    }
  }

  private async handleFetchTurns(
    panel: vscode.WebviewPanel,
    payload: { sessionId: string; skip: number; limit: number; executionId?: string },
  ) {
    try {
      const { sessionId, skip, limit, executionId } = payload
      const execId = executionId || this.sessionExecutionIds.get(sessionId)
      const response = await this.apiClient.getSessionTurns(sessionId, skip, limit, execId)
      this.postToPanel(panel, { type: 'turnsData', payload: response } as ExtensionToWebView)
    } catch (error: any) {
      console.error('Failed to fetch turns:', error)
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: error.message || 'Failed to fetch turns' },
      } as ExtensionToWebView)
    }
  }

  private handleOpenFile(payload: { path: string }) {
    if (payload.path) {
      const fileUri = vscode.Uri.file(payload.path)
      vscode.commands.executeCommand('vscode.open', fileUri)
    }
  }

  private async handleUploadFile(
    panel: vscode.WebviewPanel,
    payload: { fileName: string; fileType: string; base64Data: string; fileSize: number },
  ) {
    try {
      // 生成唯一文件名和路径（不依赖 userId，使用 uploads/日期 路径）
      const parts = payload.fileName.split('.')
      const extension = parts.length > 1 ? parts.pop() : ''
      const nameWithoutExt = parts.join('.')
      const uniqueId = Math.random().toString(36).substring(6)
      // 使用 encodeURIComponent 编码非 ASCII 字符（如中文），避免 S3 Key 编码问题
      const sanitizedName = encodeURIComponent(nameWithoutExt)
      const safeFilename = extension ? `${sanitizedName}_${uniqueId}.${extension}` : `${sanitizedName}_${uniqueId}`

      const now = new Date()
      const year = now.getFullYear()
      const month = String(now.getMonth() + 1).padStart(2, '0')
      const day = String(now.getDate()).padStart(2, '0')
      const path = `uploads/${year}${month}${day}/${safeFilename}`

      // 将 base64 转为 Buffer
      const buffer = Buffer.from(payload.base64Data, 'base64')

      // 从后端 API 获取 storage 配置（与 Web 端一致）
      const general = await this.apiClient.getGeneralConfig()
      const storage = general?.storage
      let s3Endpoint: string
      let s3Bucket: string
      let s3Credentials: { accessKeyId: string; secretAccessKey: string }
      let publicUrlBase: string

      if (
        storage?.backend === 'cloudflare' &&
        storage.cloudflare_account_id &&
        storage.cloudflare_access_key_id &&
        storage.cloudflare_secret_access_key
      ) {
        // Cloudflare R2
        const accountId = storage.cloudflare_account_id
        s3Endpoint = `https://${accountId}.r2.cloudflarestorage.com`
        s3Bucket = storage.cloudflare_bucket || 'upload'
        s3Credentials = {
          accessKeyId: storage.cloudflare_access_key_id,
          secretAccessKey: storage.cloudflare_secret_access_key,
        }
        publicUrlBase = storage.cloudflare_public_url || `https://${s3Bucket}.${accountId}.r2.dev`
      } else if (
        storage?.backend === 'supabase' &&
        storage.supabase_url &&
        storage.supabase_s3_access_key_id &&
        storage.supabase_s3_secret_access_key
      ) {
        // Supabase Storage (S3 兼容端点)
        const supabaseUrl = storage.supabase_url
        s3Endpoint = `${supabaseUrl}/storage/v1/s3`
        s3Bucket = storage.supabase_bucket || 'upload'
        s3Credentials = {
          accessKeyId: storage.supabase_s3_access_key_id,
          secretAccessKey: storage.supabase_s3_secret_access_key,
        }
        publicUrlBase = `${supabaseUrl}/storage/v1/object/public/${s3Bucket}`
      } else {
        // 未配置云存储 → 与 Web 端一致，走后端本地落盘通道（`POST /api/files/upload`）。
        // 这样「无云存储」环境下 VS Code 的 📎 / 粘贴上传也不再整体失败。
        await this.uploadFileToBackend(panel, payload)
        return
      }

      // 统一使用 S3 兼容 API 上传
      const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3')
      const s3Client = new S3Client({
        region: 'auto',
        endpoint: s3Endpoint,
        credentials: s3Credentials,
        forcePathStyle: true,
      })

      await s3Client.send(
        new PutObjectCommand({
          Bucket: s3Bucket,
          Key: path,
          Body: buffer,
          ContentType: payload.fileType,
        }),
      )

      const url = `${publicUrlBase}/${path}`

      const sha = createHash('sha256').update(buffer).digest('hex')
      this.postToPanel(panel, {
        type: 'fileUploaded',
        payload: {
          name: payload.fileName,
          url,
          path,
          size: payload.fileSize,
          type: payload.fileType,
          storageKey: path,
          sha256: sha,
        },
      } as ExtensionToWebView)
    } catch (error: any) {
      console.error('[UploadFile] Failed:', error.message)
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, 'Upload failed'), fileName: payload.fileName },
      } as ExtensionToWebView)
    }
  }

  /**
   * 无云存储时的兜底通道：`POST /api/files/upload`（后端本地落盘）。
   *
   * 返回的 `url` 是后端产出的 API 相对地址（`/api/files/raw?path=…`），webview 侧
   * 用 `mediaBaseUrl`（`${serverUrl}/api`）解析成绝对地址后渲染缩略图；`local_path`
   * + `sha256` 让后端能构造 `local` media ref（LLM 侧按需读盘物化）。
   */
  private async uploadFileToBackend(
    panel: vscode.WebviewPanel,
    payload: { fileName: string; fileType: string; base64Data: string; fileSize: number },
  ): Promise<void> {
    const form = new FormData()
    const mime = payload.fileType || 'application/octet-stream'
    form.append('file', new Blob([Buffer.from(payload.base64Data, 'base64')], { type: mime }), payload.fileName)

    const response = await this.apiClient.client.post<ApiUploadedFile>('/files/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120_000,
    })
    const data = response.data
    this.postToPanel(panel, {
      type: 'fileUploaded',
      payload: {
        name: payload.fileName,
        url: data.url,
        path: data.path,
        size: data.size ?? payload.fileSize,
        type: data.type || mime,
        localPath: data.local_path,
        sha256: data.sha256,
      },
    } as ExtensionToWebView)
  }

  private async handleRefreshChat(sessionId: string, panel: vscode.WebviewPanel) {
    console.log('[ChatWebView] Refreshing chat session:', sessionId)
    // Remember the current view column so the new panel opens in the same spot
    const viewColumn = panel.viewColumn ?? vscode.ViewColumn.One
    // Close current panel — onDidDispose cleans up socket + poll timers
    panel.dispose()
    // Open a brand new chat panel in the same column to avoid jumping to other tabs
    await this.openChat(sessionId, undefined, viewColumn)
  }

  private async handleFetchTasks(
    panel: vscode.WebviewPanel,
    payload: {
      skip?: number
      limit?: number
      status?: string
      priority?: string
      keyword?: string
      session_id?: string
    },
  ) {
    try {
      const response = await this.apiClient.client.get('/task/tasks', {
        params: {
          skip: payload.skip ?? 0,
          limit: payload.limit ?? 50,
          status: payload.status,
          priority: payload.priority,
          keyword: payload.keyword,
          session_id: payload.session_id,
          order_by: 'created_at desc',
        },
      })
      this.postToPanel(panel, { type: 'tasks', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchTaskDetail(panel: vscode.WebviewPanel, payload: { taskId: string }) {
    try {
      const response = await this.apiClient.client.get(`/task/${payload.taskId}`, {
        params: { include_comments: true },
      })
      this.postToPanel(panel, { type: 'taskDetail', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleCreateTask(panel: vscode.WebviewPanel, payload: any) {
    try {
      const response = await this.apiClient.client.post('/task/', payload)
      this.postToPanel(panel, { type: 'taskCreated', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleUpdateTask(panel: vscode.WebviewPanel, payload: { taskId: string; data: any }) {
    try {
      await this.apiClient.client.put(`/task/${payload.taskId}`, payload.data)
      this.postToPanel(panel, { type: 'taskUpdated', payload: { taskId: payload.taskId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleDeleteTask(panel: vscode.WebviewPanel, payload: { taskId: string }) {
    try {
      await this.apiClient.client.delete(`/task/${payload.taskId}`)
      this.postToPanel(panel, { type: 'taskDeleted', payload: { taskId: payload.taskId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleAddTaskComment(
    panel: vscode.WebviewPanel,
    payload: { taskId: string; author: string; content: string },
  ) {
    try {
      const response = await this.apiClient.client.post(`/task/${payload.taskId}/comments`, {
        author: payload.author,
        content: payload.content,
      })
      this.postToPanel(panel, { type: 'taskCommentAdded', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchJobs(
    panel: vscode.WebviewPanel,
    payload: {
      skip?: number
      limit?: number
      status?: string
      job_type?: string
      keyword?: string
      session_id?: string
    },
  ) {
    try {
      const response = await this.apiClient.client.get('/job/jobs', {
        params: {
          skip: payload.skip ?? 0,
          limit: payload.limit ?? 50,
          status: payload.status,
          job_type: payload.job_type,
          keyword: payload.keyword,
          session_id: payload.session_id,
          order_by: 'created_at desc',
        },
      })
      this.postToPanel(panel, { type: 'jobs', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchJobDetail(panel: vscode.WebviewPanel, payload: { jobId: string }) {
    try {
      const response = await this.apiClient.client.get(`/job/${payload.jobId}`, {
        params: { execution_limit: 50 },
      })
      this.postToPanel(panel, { type: 'jobDetail', payload: response.data } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleExecuteJob(panel: vscode.WebviewPanel, payload: { jobId: string }) {
    try {
      await this.apiClient.client.post(`/job/${payload.jobId}/execute`)
      this.postToPanel(panel, { type: 'jobExecuted', payload: { jobId: payload.jobId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handlePauseJob(panel: vscode.WebviewPanel, payload: { jobId: string }) {
    try {
      await this.apiClient.client.post(`/job/${payload.jobId}/pause`)
      this.postToPanel(panel, { type: 'jobPaused', payload: { jobId: payload.jobId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleResumeJob(panel: vscode.WebviewPanel, payload: { jobId: string }) {
    try {
      await this.apiClient.client.post(`/job/${payload.jobId}/resume`)
      this.postToPanel(panel, { type: 'jobResumed', payload: { jobId: payload.jobId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleDeleteJob(panel: vscode.WebviewPanel, payload: { jobId: string }) {
    try {
      await this.apiClient.client.delete(`/job/${payload.jobId}`)
      this.postToPanel(panel, { type: 'jobDeleted', payload: { jobId: payload.jobId } } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  // ==================== Crew Handler Methods ====================

  private async handleFetchCrewExecutions(
    panel: vscode.WebviewPanel,
    payload?: { session_id?: string; status?: string },
  ) {
    try {
      const result = await this.apiClient.getCrews(payload)
      this.postToPanel(panel, { type: 'crewExecutions', payload: result } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchCrewDetail(panel: vscode.WebviewPanel, payload: { executionId: string }) {
    try {
      const result = await this.apiClient.getCrewDetail(payload.executionId)
      this.postToPanel(panel, { type: 'crewDetail', payload: result } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleSubmitCrew(
    panel: vscode.WebviewPanel,
    payload: { yaml_content?: string; yaml_path?: string; session_id: string },
  ) {
    try {
      await this.apiClient.submitCrew(payload)
      // Fetch full execution list to get all records (including previous ones)
      const listResult = await this.apiClient.getCrews({ session_id: payload.session_id })
      this.postToPanel(panel, { type: 'crewExecutions', payload: listResult } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleAbortCrew(panel: vscode.WebviewPanel, payload: { executionId: string }) {
    try {
      await this.apiClient.abortCrew(payload.executionId)
      // No local `crewEvent` here: the store refreshes itself after the REST call,
      // and a hand-made partial execution would replace the row with a field-less
      // record. The real event arrives as a whole Message on `crew:<session_id>`.
      vscode.window.showInformationMessage('编排已中止')
    } catch (error: any) {
      showErrorNotification(error, '中止失败')
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleDeleteCrew(panel: vscode.WebviewPanel, payload: { executionId: string }) {
    try {
      await this.apiClient.deleteCrew(payload.executionId)
      // Same as abort: the panel drops the row itself (`crewSlice.deleteExecution`).
      vscode.window.showInformationMessage('编排已删除')
    } catch (error: any) {
      showErrorNotification(error, '删除失败')
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchCrewConfigs(
    panel: vscode.WebviewPanel,
    payload: { workspace?: string; session_id?: string },
  ) {
    try {
      // Resolve workspace from session_id if not provided directly
      let workspace = payload.workspace
      if (!workspace && payload.session_id) {
        const session = await this.apiClient.getSession(payload.session_id)
        workspace = session.workspace || ''
      }
      if (!workspace) {
        this.postToPanel(panel, { type: 'crewConfigs', payload: { configs: [], total: 0 } } as ExtensionToWebView)
        return
      }
      const result = await this.apiClient.listCrewConfigs(workspace)
      this.postToPanel(panel, { type: 'crewConfigs', payload: result } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleFetchCrewConfigDetail(
    panel: vscode.WebviewPanel,
    payload: { filename: string; workspace: string },
  ) {
    try {
      const result = await this.apiClient.getCrewConfig(payload.filename, payload.workspace)
      this.postToPanel(panel, { type: 'crewConfigDetail', payload: result } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleSaveCrewConfig(
    panel: vscode.WebviewPanel,
    payload: { filename: string; workspace: string; content: string },
  ) {
    try {
      const result = await this.apiClient.saveCrewConfig(payload.filename, payload.workspace, payload.content)
      this.postToPanel(panel, { type: 'crewConfigDetail', payload: result } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, { type: 'error', payload: { message: extractErrorMessage(error) } } as ExtensionToWebView)
    }
  }

  private async handleOpenCrewConfigFile(payload: { sessionId: string; crewName: string }) {
    try {
      // Get session workspace
      const session = await this.apiClient.getSession(payload.sessionId)
      const workspace = session?.workspace
      if (!workspace) {
        vscode.window.showErrorMessage('该会话没有关联的工作空间')
        return
      }

      // List crew configs and find matching file
      const result = await this.apiClient.listCrewConfigs(workspace)
      const matching = result.configs.find((cfg) => cfg.name === payload.crewName)
      if (!matching) {
        vscode.window.showErrorMessage(`未找到编排 '${payload.crewName}' 对应的配置文件`)
        return
      }

      // Open file in VS Code
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(matching.path))
      vscode.window.showTextDocument(doc)
    } catch (error: any) {
      showErrorNotification(error, '打开配置文件失败')
    }
  }

  private async handleConfirmAction(
    panel: vscode.WebviewPanel,
    payload: { action: string; executionId: string; message: string },
  ) {
    const confirmed = await vscode.window.showWarningMessage(payload.message, { modal: true }, '确定')
    if (confirmed !== '确定') return

    // Dispatch to the actual handler
    switch (payload.action) {
      case 'abortCrew':
        await this.handleAbortCrew(panel, { executionId: payload.executionId })
        break
      case 'deleteCrew':
        await this.handleDeleteCrew(panel, { executionId: payload.executionId })
        break
    }
  }

  private async startRunnerPolling(sessionId: string, panel: vscode.WebviewPanel) {
    this.stopRunnerPolling(sessionId)

    // Initial fetch
    try {
      const status = await this.apiClient.getRunnerStatus(sessionId)
      console.log('[ChatWebView] Initial runner status:', status?.status)
      if (status) {
        this.postToPanel(panel, { type: 'runnerStatus', payload: status } as ExtensionToWebView)
      }
    } catch (e: any) {
      console.log('[ChatWebView] Initial runner poll failed:', e.message)
    }

    // Adaptive polling: 1.5s while starting/none, 10s when alive/other
    let stopped = false
    const poll = async () => {
      if (stopped) return
      try {
        const status = await this.apiClient.getRunnerStatus(sessionId)
        if (status) {
          this.postToPanel(panel, { type: 'runnerStatus', payload: status } as ExtensionToWebView)
          const delay = status.status === 'starting' || status.status === 'none' ? 1500 : 10000
          setTimeout(poll, delay)
        } else {
          setTimeout(poll, 5000)
        }
      } catch (e: any) {
        console.log('[ChatWebView] Runner poll failed:', e.message)
        setTimeout(poll, 5000)
      }
    }
    const initialTimer = setTimeout(poll, 500)
    this.runnerPollTimers.set(sessionId, {
      clear: () => {
        stopped = true
        clearTimeout(initialTimer)
      },
    })
  }

  private stopRunnerPolling(sessionId: string) {
    const entry = this.runnerPollTimers.get(sessionId)
    if (entry) {
      entry.clear()
      this.runnerPollTimers.delete(sessionId)
    }
  }

  private disposeSession(sessionId: string) {
    this.stopRunnerPolling(sessionId)

    // 先取消订阅（引用计数归零），再断开连接
    const unsub = this.socketUnsubs.get(sessionId)
    if (unsub) {
      unsub().catch(() => {})
      this.socketUnsubs.delete(sessionId)
    }

    const socketClient = this.socketClients.get(sessionId)
    if (socketClient) {
      socketClient.disconnect()
      this.socketClients.delete(sessionId)
    }
  }

  private getWebviewContent(
    webview: vscode.Webview,
    sessionId: string,
    category?: string,
    executionId?: string,
  ): string {
    const webviewDist = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')
    const htmlPath = vscode.Uri.joinPath(webviewDist, 'index.html')

    // Read the built HTML file
    let html: string
    try {
      html = require('fs').readFileSync(htmlPath.fsPath, 'utf-8')
    } catch {
      return this.getFallbackHtml('Chat', 'Failed to load chat UI')
    }

    // Transform resource paths to webview URIs
    html = this.transformResourcePaths(webview, webviewDist, html)

    // Inject initial data as a JSON script tag (CSP-safe, no inline JS)
    const token = this.authManager.token
    const serverUrl = this.configManager.get('serverUrl')
    const wsUrl = this.configManager.get('wsUrl')

    const initData: Record<string, any> = {
      sessionId,
      token: token || '',
      serverUrl: serverUrl || 'http://localhost:9000',
      wsUrl: wsUrl || 'http://localhost:6868',
    }
    if (category) {
      initData.category = category
    }
    if (executionId) {
      initData.executionId = executionId
    }
    const initTag = `<script type="application/json" id="init-data">${JSON.stringify(initData)}</script>`

    html = html.replace('</head>', initTag + '</head>')
    html = injectFirstFrameTheme(html, this.configManager.theme)
    html = this.addCSP(webview, html)

    return html
  }

  private getConfigWebviewContent(webview: vscode.Webview): string {
    const webviewDist = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')
    const htmlPath = vscode.Uri.joinPath(webviewDist, 'config.html')

    // Read the built HTML file
    let html: string
    try {
      html = require('fs').readFileSync(htmlPath.fsPath, 'utf-8')
    } catch {
      return this.getFallbackHtml('Broca Settings', 'Failed to load settings UI')
    }

    // Transform resource paths to webview URIs
    html = this.transformResourcePaths(webview, webviewDist, html)

    // The settings page edits the local connection settings, so inject them (no session data).
    const initData = {
      serverUrl: this.configManager.serverUrl,
      wsUrl: this.configManager.wsUrl,
    }
    const initTag = `<script type="application/json" id="init-data">${JSON.stringify(initData)}</script>`
    html = html.replace('</head>', initTag + '</head>')
    html = injectFirstFrameTheme(html, this.configManager.theme)
    html = this.addCSP(webview, html)

    return html
  }

  private getCrewWebviewContent(webview: vscode.Webview, sessionId: string): string {
    const webviewDist = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')
    const htmlPath = vscode.Uri.joinPath(webviewDist, 'crew.html')

    let html: string
    try {
      html = require('fs').readFileSync(htmlPath.fsPath, 'utf-8')
    } catch {
      return this.getFallbackHtml('Crew Management', 'Failed to load crew UI')
    }

    html = this.transformResourcePaths(webview, webviewDist, html)

    const token = this.authManager.token
    const serverUrl = this.configManager.get('serverUrl')
    const wsUrl = this.configManager.get('wsUrl')

    const initData = {
      sessionId,
      token: token || '',
      serverUrl: serverUrl || 'http://localhost:9000',
      wsUrl: wsUrl || 'http://localhost:6868',
    }
    const initTag = `<script type="application/json" id="init-data">${JSON.stringify(initData)}</script>`
    html = html.replace('</head>', initTag + '</head>')
    html = injectFirstFrameTheme(html, this.configManager.theme)
    html = this.addCSP(webview, html)

    return html
  }

  private transformResourcePaths(webview: vscode.Webview, distPath: vscode.Uri, html: string): string {
    // Replace relative asset paths with webview URIs
    // Match: src="./assets/..." or href="./assets/..."
    return html.replace(/(src|href)=(["'])(\.\/assets\/[^"']+)\2/g, (_, attr, quote, relativePath) => {
      const uri = webview.asWebviewUri(vscode.Uri.joinPath(distPath, relativePath.replace(/^\.\//, '')))
      return `${attr}=${quote}${uri}${quote}`
    })
  }

  private addCSP(webview: vscode.Webview, html: string): string {
    // `img-src` must allow the backend origin for local-disk attachments
    // (`<serverUrl>/api/files/raw?path=…`, plain http on a dev machine) as well as
    // cloud-storage public URLs (https).
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'unsafe-eval'; img-src ${webview.cspSource} https: http://localhost:* http://127.0.0.1:* data:; connect-src ${webview.cspSource} https: http://localhost ws://localhost;">`
    return html.replace('<head>', `<head>${csp}`)
  }

  private getFallbackHtml(title: string, message: string): string {
    return `<!DOCTYPE html>
<html>
<head><title>${title}</title></head>
<body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;color:#888;">
  <p>${message}</p>
</body>
</html>`
  }

  // ==================== Agent Config Handler Methods ====================

  private async handleFetchAgentConfig(sessionId: string, panel: vscode.WebviewPanel, payload: { agentId: string }) {
    try {
      const config = await this.apiClient.getAgentConfig(sessionId, payload.agentId)
      this.postToPanel(panel, {
        type: 'agentConfig',
        payload: config,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error) },
      } as ExtensionToWebView)
    }
  }

  private async handleUpdateAgentConfig(
    sessionId: string,
    panel: vscode.WebviewPanel,
    payload: { agentId: string; config_content: Record<string, any> },
  ) {
    try {
      const config = await this.apiClient.updateAgentConfig(sessionId, payload.agentId, payload.config_content)
      this.postToPanel(panel, {
        type: 'agentConfigSaved',
        payload: config,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error) },
      } as ExtensionToWebView)
    }
  }

  private async handleFetchLLMProviders(panel: vscode.WebviewPanel) {
    try {
      const providers = await this.apiClient.getLLMProviders()
      this.postToPanel(panel, {
        type: 'providers',
        payload: providers,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error) },
      } as ExtensionToWebView)
    }
  }

  private async handleFetchLLMModels(panel: vscode.WebviewPanel, payload: { provider: string }) {
    try {
      const models = await this.apiClient.getLLMModels(payload.provider)
      this.postToPanel(panel, {
        type: 'models',
        payload: models,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error) },
      } as ExtensionToWebView)
    }
  }

  /**
   * 解析当前 session 的 workspace：与 Web 版一致，优先用 session 记录的 workspace，
   * 这样 workspace 下的 .agents/skills、skills、.broca/tools.py 才会进入候选列表。
   * session 查询失败或没配置时回退到 VSCode 当前打开的文件夹。
   */
  private async resolveConfigWorkspace(sessionId: string): Promise<string | undefined> {
    let sessionWorkspace: string | undefined
    try {
      const session = await this.apiClient.getSession(sessionId)
      sessionWorkspace = session?.workspace
    } catch {
      // session 查询失败时回退到 VSCode 打开的文件夹
    }
    const fallback = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath
    return resolveWorkspacePath(sessionWorkspace, fallback)
  }

  private async handleFetchAvailableTools(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const workspace = await this.resolveConfigWorkspace(sessionId)
      const tools = await this.apiClient.getAvailableTools(workspace)
      this.postToPanel(panel, {
        type: 'availableTools',
        payload: tools,
      } as ExtensionToWebView)
    } catch {
      // Silently fail — webview will keep its existing list
      this.postToPanel(panel, {
        type: 'availableTools',
        payload: [],
      } as ExtensionToWebView)
    }
  }

  private async handleFetchAvailableSkills(sessionId: string, panel: vscode.WebviewPanel) {
    try {
      const workspace = await this.resolveConfigWorkspace(sessionId)
      const skills = await this.apiClient.getAvailableSkills(workspace)
      this.postToPanel(panel, {
        type: 'availableSkills',
        payload: skills,
      } as ExtensionToWebView)
    } catch {
      // Silently fail — webview will keep its existing list
      this.postToPanel(panel, {
        type: 'availableSkills',
        payload: [],
      } as ExtensionToWebView)
    }
  }

  private async handleFetchCommands(panel: vscode.WebviewPanel) {
    try {
      const commands = await this.apiClient.getCommands()
      this.postToPanel(panel, {
        type: 'commands',
        payload: { commands },
      } as ExtensionToWebView)
    } catch {
      // Silently fail — webview has a fallback
      this.postToPanel(panel, {
        type: 'commands',
        payload: { commands: [] },
      } as ExtensionToWebView)
    }
  }

  private async handleListFiles(panel: vscode.WebviewPanel, sessionId: string, payload: { prefix?: string }) {
    try {
      // 获取会话 workspace 作为补全根目录；无则用空串（后端回退 cwd）
      let workspace = ''
      try {
        const session = await this.apiClient.getSession(sessionId)
        workspace = session.workspace || ''
      } catch {
        workspace = ''
      }
      const result = await this.apiClient.completeFiles(workspace, payload?.prefix || '')
      this.postToPanel(panel, {
        type: 'files',
        payload: result,
      } as ExtensionToWebView)
    } catch {
      // Silently fail — webview hides the list when files reply is empty
      this.postToPanel(panel, {
        type: 'files',
        payload: { base: '', prefix: payload?.prefix || '', completions: [], total: 0 },
      } as ExtensionToWebView)
    }
  }

  // ==================== Search handlers ====================

  private async handleSearchMessages(
    panel: vscode.WebviewPanel,
    sessionId: string,
    payload: {
      keyword?: string
      message_type?: string
      sender_id?: string
      tool_name?: string
      order?: string
      skip?: number
      limit?: number
    },
  ) {
    try {
      const result = await this.apiClient.searchSessionMessages(sessionId, {
        keyword: payload.keyword,
        message_type: payload.message_type,
        sender_id: payload.sender_id,
        tool_name: payload.tool_name,
        order: (payload.order as 'desc' | 'asc') || 'desc',
        skip: payload.skip ?? 0,
        limit: payload.limit ?? 20,
      })
      this.postToPanel(panel, {
        type: 'searchMessages',
        payload: result,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, '搜索消息失败') },
      } as ExtensionToWebView)
    }
  }

  private async handleGetSearchFilters(panel: vscode.WebviewPanel, sessionId: string) {
    try {
      const result = await this.apiClient.getSearchFilters(sessionId)
      this.postToPanel(panel, {
        type: 'searchFilters',
        payload: result,
      } as ExtensionToWebView)
    } catch (error: any) {
      this.postToPanel(panel, {
        type: 'error',
        payload: { message: extractErrorMessage(error, '获取搜索筛选选项失败') },
      } as ExtensionToWebView)
    }
  }

  private async handleViewFileDiff(
    panel: vscode.WebviewPanel,
    sessionId: string,
    payload: { turnId: string; filePath: string },
  ) {
    const { turnId, filePath } = payload
    try {
      if (!sessionId) {
        this.postToPanel(panel, {
          type: 'fileDiffResult',
          payload: { filePath, diff: '' },
        } as ExtensionToWebView)
        return
      }
      const result = await this.apiClient.getFileDiff(sessionId, turnId, filePath)
      this.postToPanel(panel, {
        type: 'fileDiffResult',
        payload: { filePath, diff: result.diff || '' },
      } as ExtensionToWebView)
    } catch {
      this.postToPanel(panel, {
        type: 'fileDiffResult',
        payload: { filePath, diff: '' },
      } as ExtensionToWebView)
    }
  }

  // ==================== Voice Input Handler Methods ====================

  /** 检查系统是否支持语音输入（音频采集工具是否可用） */
  private async handleCheckVoiceInput(panel: vscode.WebviewPanel) {
    try {
      const supported = await AudioCapture.isSupported()
      this.postToPanel(panel, { type: 'voiceInputSupported', payload: { supported } } as ExtensionToWebView)
    } catch {
      this.postToPanel(panel, { type: 'voiceInputSupported', payload: { supported: false } } as ExtensionToWebView)
    }
  }

  /** 启动语音输入：连接 ASR WS + 启动音频采集 */
  private async handleStartVoiceInput(panel: vscode.WebviewPanel) {
    // 如果已在录音，先停止
    if (audioCapture.isCapturing) {
      this.handleStopVoiceInput(panel)
    }

    try {
      // 1. 获取后端 URL 和 token
      const serverUrl = this.configManager.get('serverUrl') || 'http://localhost:9000'
      const token = this.authManager.token || ''

      // 2. 连接 ASR WebSocket
      await asrClient.connect(serverUrl, token, (event) => {
        this.postToPanel(panel, { type: 'asrEvent', payload: event } as ExtensionToWebView)
      })

      // 3. 启动音频采集
      await audioCapture.start({
        onAudioFrame: (data: Buffer) => {
          asrClient.sendAudioFrame(data)
        },
        onError: (error: string) => {
          this.postToPanel(panel, {
            type: 'asrEvent',
            payload: { type: 'error', message: error },
          } as ExtensionToWebView)
        },
      })

      console.log('[ChatWebView] Voice input started')
    } catch (error: any) {
      console.error('[ChatWebView] Failed to start voice input:', error.message)
      // 清理已启动的资源
      audioCapture.stop()
      asrClient.disconnect()
      this.postToPanel(panel, {
        type: 'asrEvent',
        payload: { type: 'error', message: error.message || '语音输入启动失败' },
      } as ExtensionToWebView)
    }
  }

  /** 停止语音输入 */
  private handleStopVoiceInput(panel: vscode.WebviewPanel) {
    audioCapture.stop()
    asrClient.disconnect()
    console.log('[ChatWebView] Voice input stopped')
    this.postToPanel(panel, { type: 'voiceInputStopped' } as ExtensionToWebView)
  }

  dispose() {
    // Dispose all panels and resources
    for (const [sessionId] of this.panels) {
      this.disposeSession(sessionId)
    }
    this.panels.clear()
    this.webviewAwayTimestamps.clear()
    // Cleanup voice input resources
    audioCapture.stop()
    asrClient.disconnect()
    // Cleanup window state listener
    if (this._windowStateDisposable) {
      this._windowStateDisposable.dispose()
      this._windowStateDisposable = null
    }
    // Cleanup the theme-broadcast listener
    if (this._configDisposable) {
      this._configDisposable.dispose()
      this._configDisposable = null
    }
    this.settingsPanels.clear()
  }
}
