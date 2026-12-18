/**
 * Extension Host ASR WebSocket 客户端（Node.js）—— VOICE-INPUT 扩展的 VS Code 宿主实现
 *
 * 连接后端 /api/asr/stream WebSocket 端点，发送音频帧，接收识别结果。
 * 与 Web 前端（`src/frontend/asrClient.ts`）协议一致，但使用 Node.js `ws` 模块。
 *
 * 落位：`extensions/voice-input/vscode/`，由 broca-vscode 扩展宿主通过
 * `@broca/ext-voice-input/vscode` 引入。
 *
 * 协议（服务端 → 客户端）:
 *   { type: 'status',  state: 'loading' | 'ready' | 'done' }
 *   { type: 'partial', text: '...' }
 *   { type: 'final',   text: '...' }
 *   { type: 'error',   message: '...' }
 * `{ type:'status', state:'done' }` 是对上行 `{ type:'stop' }` 的应答 —— 收到后 `finish()`
 * 立即结束等待（否则靠超时兜底）。
 */

import WebSocket from 'ws'

export type AsrEvent =
  | { type: 'status'; state: 'loading' | 'ready' | 'done' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; message: string }

class AsrClient {
  private ws: WebSocket | null = null
  private _isConnected = false
  private _isReady = false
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
   * @param serverUrl 后端基础 URL，如 http://localhost:9000
   * @param token JWT token
   * @param onEvent 事件回调
   */
  async connect(serverUrl: string, token: string, onEvent: (e: AsrEvent) => void): Promise<void> {
    // 断开已有连接
    if (this.ws) {
      this.disconnect()
    }

    // 构建 WS URL: http(s) → ws(s)
    let wsBase = serverUrl.replace(/^http/, 'ws')
    if (wsBase.endsWith('/')) {
      wsBase = wsBase.slice(0, -1)
    }
    const tokenParam = token ? `?token=${encodeURIComponent(token)}` : ''
    const wsUrl = `${wsBase}/api/asr/stream${tokenParam}`

    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      this.ws = ws

      const timeout = setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close()
          reject(new Error('ASR 连接超时 (10s)'))
        }
      }, 10000)

      ws.on('open', () => {
        clearTimeout(timeout)
        this._isConnected = true
        console.log('[AsrClient] WebSocket connected')
        resolve()
      })

      ws.on('message', (data: WebSocket.RawData) => {
        const str = typeof data === 'string' ? data : data.toString('utf-8')
        try {
          const msg = JSON.parse(str) as AsrEvent
          if (msg.type === 'status') {
            this._isReady = msg.state === 'ready'
            if (msg.state === 'done') {
              // 服务端已 flush 完并回 done → 结束 finish() 的等待。
              this._finishSettle?.()
            }
          }
          onEvent(msg)
        } catch (e) {
          console.warn('[AsrClient] Failed to parse message:', str, e)
        }
      })

      ws.on('close', () => {
        clearTimeout(timeout)
        this._isConnected = false
        this._isReady = false
        this.ws = null
        console.log('[AsrClient] WebSocket closed')
      })

      ws.on('error', (err: Error) => {
        clearTimeout(timeout)
        if (!this._isConnected) {
          // 连接失败
          reject(new Error(`ASR 连接失败: ${err.message}`))
        } else {
          onEvent({ type: 'error', message: `ASR 连接错误: ${err.message}` })
        }
      })
    })
  }

  /**
   * 发送音频帧（16kHz Int16 PCM Buffer）。
   * 连接未建立或模型未就绪时静默忽略。
   */
  sendAudioFrame(data: Buffer): void {
    if (this.ws?.readyState === WebSocket.OPEN && this._isReady) {
      this.ws.send(data)
    }
  }

  /**
   * 收尾：通知服务端 flush VAD 里残余的语音段并等待其回 `done`（或超时）。
   *
   * 非流式引擎下，用户停止录音时若还没静音满端点阈值，最后一句会滞留在服务端 VAD 缓冲里；
   * 先发 `{"type":"stop"}` 让服务端把尾段作为 `final` 吐出来，再断开，避免丢最后一句
   * （与 Web 前端 `src/frontend/asrClient.ts::finish` 完全一致）。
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

  /** 断开连接 */
  disconnect(): void {
    // 若 finish() 正在等 done，先结算，避免调用方悬挂。
    this._finishSettle?.()
    if (this.ws) {
      this.ws.removeAllListeners()
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close()
      }
      this.ws = null
    }
    this._isConnected = false
    this._isReady = false
  }
}

export const asrClient = new AsrClient()
