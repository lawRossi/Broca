/**
 * ASR WebSocket 客户端
 *
 * The stream path comes from the protocol table (ASR_STREAM_PATH); no endpoint
 * literal lives here. Protocol: binary 16kHz Int16 PCM frames in, JSON events out.
 *
 * 消息格式（服务端 → 客户端）:
 *   { type: 'status',  state: 'loading' | 'ready' }
 *   { type: 'partial', text: '...' }
 *   { type: 'final',   text: '...' }
 *   { type: 'error',   message: '...' }
 */

// ==================== 类型定义 ====================

export type AsrEvent =
  | { type: 'status'; state: 'loading' | 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; message: string }

import { ASR_STREAM_PATH } from '@broca/protocol'
import { API_BASE_PATH } from '@/platform/constants'
import { readAuthToken } from '@/platform/authSession'

// ==================== URL 构建 ====================

/**
 * 构建 ASR WebSocket URL。
 *
 * 优先级：
 *   1. VITE_ASR_WS_URL（完整 WebSocket 基础地址，如 ws://localhost:9001）
 *   2. 从 VITE_API_BASE_URL 推导
 *   3. 默认使用当前页面 origin
 */
function getAsrWsUrl(): string {
  const explicit = import.meta.env.VITE_ASR_WS_URL as string | undefined
  if (explicit) {
    return `${explicit.replace(/\/+$/, '')}${API_BASE_PATH}${ASR_STREAM_PATH}`
  }

  const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) || API_BASE_PATH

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
// 每次 onopen 都清零，MAX_RECONNECT_ATTEMPTS 的封顶永远不会生效（R3 整改 O-1）。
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

  /** 断开连接并清理所有状态 */
  disconnect(): void {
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
    }
    this._emit(msg)
  }

  private _emit(e: AsrEvent): void {
    this._onEvent?.(e)
  }
}

/** 单例导出 */
export const asrClient = new AsrClient()
