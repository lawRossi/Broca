/**
 * ASR WebSocket 客户端（**扩展自己的**实现）。
 *
 * 迁移自 `broca-web/frontend/src/platform/asrClient.ts`。三处差异，都是为了不再
 * 依赖 Web 平台的 `@/` 别名：
 *
 * 1. `API_BASE_PATH` 从 `@/platform/constants` 改成这里的常量（值相同，都是 `/api`）；
 * 2. `readAuthToken()` 从 `@/platform/authSession` 改成直接读 `localStorage`，键名一律取自
 *    `@broca/protocol` 的 `authStorageKeys` / `legacyAuthStorageKeys`（本包不复制凭据键名）；
 * 3. 流路径仍取自 `@broca/protocol` 的 `ASR_STREAM_PATH`（`/asr/stream`）—— 它与后端
 *    `ws_router` 的端点、VS Code 扩展宿主的硬编码路径**必须是同一个**。
 *
 * 协议（服务端 → 客户端）:
 *   { type: 'status',  state: 'loading' | 'ready' | 'done' }
 *   { type: 'partial', text: '...' }
 *   { type: 'final',   text: '...' }
 *   { type: 'error',   message: '...' }
 *
 * 识别引擎是 SenseVoice（非流式）+ VAD：服务端按静音切段，每段产出一个 `final`，客户端把
 * 文本拼接进输入框。`partial` 保留兼容（当前引擎不产生 partial）。
 * `{ type:'status', state:'done' }` 是对上行 `{ type:'stop' }` 的应答 —— 收到后 `finish()`
 * 立即结束等待（否则靠超时兜底）。
 */
import { ASR_STREAM_PATH, authStorageKeys, legacyAuthStorageKeys } from '@broca/protocol'

// ==================== 类型定义 ====================

export type AsrEvent =
  | { type: 'status'; state: 'loading' | 'ready' | 'done' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; message: string }

// ==================== URL 构建 ====================

/** 与宿主的 `@/platform/constants` 同值：API 统一挂在 `/api` 下。 */
export const API_BASE_PATH = '/api'

/** 从 `localStorage` 取凭据（键名来自协议表，永不写死字面量）。 */
function readAuthToken(): string {
  try {
    const store = typeof window === 'undefined' ? null : window.localStorage
    if (!store) return ''
    return store.getItem(authStorageKeys.token) ?? store.getItem(legacyAuthStorageKeys.token) ?? ''
  } catch {
    return ''
  }
}

/**
 * Vite 的 `import.meta.env`，**不引入 `vite/client` 类型**。
 *
 * 本扩展的源码同时被 Web 与 VS Code webview 两个 tsconfig 编译，而 webview 那个
 * 没有 `vite/client` 类型（它只 include `src/webview/src/**`，扩展是被 `import` 进来的），
 * 直接写 `import.meta.env.X` 会在 `vue-tsc -p tsconfig.webview.json` 报 TS2339。
 * 用结构化取值：运行时行为与 Vite 完全一致（Vite 会静态替换 `import.meta.env`），
 * 非 Vite 环境下退化成空对象 → 走「当前页面 origin」分支。
 */
function viteEnv(): Record<string, string | undefined> {
  return (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {}
}

/**
 * 构建 ASR WebSocket URL。
 *
 * 优先级：
 *   1. `VITE_ASR_WS_URL`（完整 WebSocket 基础地址，如 ws://localhost:9001）
 *   2. 从 `VITE_API_BASE_URL` 推导
 *   3. 默认使用当前页面 origin
 */
export function getAsrWsUrl(): string {
  const env = viteEnv()
  const explicit = env.VITE_ASR_WS_URL
  if (explicit) {
    return `${explicit.replace(/\/+$/, '')}${API_BASE_PATH}${ASR_STREAM_PATH}`
  }

  const apiBase = env.VITE_API_BASE_URL || API_BASE_PATH

  if (apiBase.startsWith('http://') || apiBase.startsWith('https://')) {
    // 绝对 URL：http→ws, https→wss
    const wsBase = apiBase.replace(/^http/, 'ws')
    // 去掉末尾的 /api 后缀
    const base = wsBase.endsWith(API_BASE_PATH) ? wsBase.slice(0, -API_BASE_PATH.length) : wsBase
    return `${base.replace(/\/+$/, '')}${API_BASE_PATH}${ASR_STREAM_PATH}`
  }

  // 相对路径：使用当前页面 origin
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${window.location.host}${API_BASE_PATH}${ASR_STREAM_PATH}`
}

// ==================== 客户端实现 ====================

const RECONNECT_DELAY_MS = 3000
const MAX_RECONNECT_ATTEMPTS = 3
// 只有连接稳定存续超过该时长，重试预算才清零。否则「连上就断」的抖动链路
// 每次 onopen 都清零，MAX_RECONNECT_ATTEMPTS 的封顶永远不会生效。
const STABLE_CONNECTION_MS = 10_000

export class AsrClient {
  private ws: WebSocket | null = null
  private _isConnected = false
  private _isReady = false // 模型加载完成
  private _onEvent: ((e: AsrEvent) => void) | null = null
  private _reconnectAttempts = 0
  private _shouldReconnect = false
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private _stableTimer: ReturnType<typeof setTimeout> | null = null
  /** `finish()` 的结算回调（收到 `status: done` / 超时 / 断开时调用）。 */
  private _finishSettle: (() => void) | null = null

  get isConnected(): boolean {
    return this._isConnected
  }

  get isReady(): boolean {
    return this._isReady
  }

  /**
   * 连接到 ASR 服务。
   *
   * @param onEvent 事件回调（status / partial / final / error）
   */
  async connect(onEvent: (e: AsrEvent) => void): Promise<void> {
    // 如果已连接，先断开
    if (this.ws) {
      this.disconnect()
    }

    this._onEvent = onEvent
    this._reconnectAttempts = 0
    this._shouldReconnect = true

    await this._openSocket()
  }

  /**
   * 发送音频帧（16kHz Int16 PCM 的 ArrayBuffer）。
   * 连接未建立或模型未就绪时静默忽略。
   */
  sendAudioFrame(data: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN && this._isReady) {
      this.ws.send(data)
    }
  }

  /**
   * 收尾：通知服务端 flush VAD 里残余的语音段并等待其回 `done`（或超时）。
   *
   * 非流式引擎下，用户停止录音时若还没静音 350ms，最后一句会滞留在服务端 VAD 缓冲里；
   * 先发 `{"type":"stop"}` 让服务端把尾段作为 `final` 吐出来，再断开，避免丢字。
   * 连接未就绪 / 已断开时直接返回（不阻塞 stop）。
   *
   * @param timeoutMs 等待 `done` 的最长时间（默认 1500ms），超时兜底，绝不悬挂。
   */
  finish(timeoutMs = 1500): Promise<void> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN || !this._isReady) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      let settled = false
      const settle = (): void => {
        if (settled) return
        settled = true
        if (this._finishSettle === settle) this._finishSettle = null
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(settle, timeoutMs)
      this._finishSettle = settle
      try {
        ws.send(JSON.stringify({ type: 'stop' }))
      } catch {
        settle()
      }
    })
  }

  /** 断开连接并清理所有状态 */
  disconnect(): void {
    // 若 finish() 正在等 done，先结算，避免调用方悬挂。
    this._finishSettle?.()
    this._shouldReconnect = false

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer)
      this._reconnectTimer = null
    }
    this._clearStableTimer()

    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onclose = null
      this.ws.onerror = null
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close()
      }
      this.ws = null
    }

    this._isConnected = false
    this._isReady = false
    this._onEvent = null
  }

  // ==================== 内部方法 ====================

  private _openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const token = readAuthToken()
      const url = getAsrWsUrl()
      const wsUrl = token ? `${url}?token=${encodeURIComponent(token)}` : url

      const ws = new WebSocket(wsUrl)
      this.ws = ws

      const timeout = setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close()
          reject(new Error('ASR 连接超时 (10s)'))
        }
      }, 10000)

      ws.onopen = () => {
        clearTimeout(timeout)
        this._isConnected = true
        // 稳定存续后才清零预算：抖动链路（连上立刻断）保留计数，封顶才能生效
        this._clearStableTimer()
        this._stableTimer = setTimeout(() => {
          this._stableTimer = null
          this._reconnectAttempts = 0
        }, STABLE_CONNECTION_MS)
        console.debug('[AsrClient] WebSocket connected')
        resolve()
      }

      ws.onmessage = (event: MessageEvent) => {
        if (typeof event.data !== 'string') return // 忽略非 JSON 消息
        try {
          const msg = JSON.parse(event.data) as AsrEvent
          this._handleMessage(msg)
        } catch (e) {
          console.warn('[AsrClient] Failed to parse message:', event.data, e)
        }
      }

      ws.onclose = () => {
        clearTimeout(timeout)
        // 连接未稳定存续即断开 → 取消清零定时器，保留重试计数
        this._clearStableTimer()
        const wasConnected = this._isConnected
        this._isConnected = false
        this._isReady = false

        // 仅在曾成功连接且应重连时触发重连
        if (wasConnected && this._shouldReconnect && this._reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          this._reconnectAttempts++
          console.debug(
            `[AsrClient] Disconnected, reconnecting (${this._reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`,
          )
          this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null
            if (this._shouldReconnect) {
              this._openSocket().catch((e) => {
                console.warn('[AsrClient] Reconnect failed:', e.message)
              })
            }
          }, RECONNECT_DELAY_MS)
        } else if (wasConnected) {
          // 不再重连（超限或主动断开），通知错误
          this._emit({ type: 'error', message: 'ASR 连接已断开' })
        }
      }

      ws.onerror = () => {
        // onclose 会紧随 onerror 触发，这里不重复处理
        console.debug('[AsrClient] WebSocket error')
      }
    })
  }

  private _clearStableTimer(): void {
    if (this._stableTimer) {
      clearTimeout(this._stableTimer)
      this._stableTimer = null
    }
  }

  private _handleMessage(msg: AsrEvent): void {
    if (msg.type === 'status') {
      this._isReady = msg.state === 'ready'
      if (msg.state === 'done') {
        // 服务端已 flush 完并回 done → 结束 finish() 的等待。
        this._finishSettle?.()
      }
    }
    this._emit(msg)
  }

  private _emit(e: AsrEvent): void {
    this._onEvent?.(e)
  }
}

/** 单例导出 */
export const asrClient = new AsrClient()
