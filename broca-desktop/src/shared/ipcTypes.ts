import type { VoiceConfig } from './config'

export interface SaveAck {
  ok: boolean
  config: VoiceConfig
  errors: string[]
}

/** 主进程代理 REST GET 的原始结果（主进程 fetch 不受浏览器 CORS 限制）。 */
export interface RestGetResult {
  ok: boolean
  status: number
  /** 原始响应体文本；渲染进程侧再 JSON.parse 为 {code,msg,data} 信封。 */
  body: string
  /** 连接层错误信息（status=0 时）。 */
  error?: string
}

export interface WindowInit {
  config: VoiceConfig
  warnings: string[]
  ballSize: number
  /** process.platform（'darwin' 等）。 */
  platform: string
}

/** Edge TTS 合成结果（主进程经 IPC 回传；audio 为 base64 编码的 MP3）。 */
export interface TtsSynthesizeResult {
  ok: boolean
  /** base64 编码的 MP3 音频（ok=true 时存在）。 */
  audio?: string
  /** 失败原因（ok=false 时）；aborted 表示被主动打断。 */
  error?: string
  /** 库错误码（如 NO_AUDIO=文本无可朗读内容/语种不匹配）；aborted 时为 undefined。 */
  code?: string
  /** 库错误状态码（如 HANDSHAKE 时的 HTTP 状态 429=限流）；非 HTTP 层错误为 undefined。 */
  status?: number
  aborted?: boolean
}

/** preload 通过 contextBridge 暴露给渲染进程的 API。 */
export interface VoiceApi {
  readConfig(): Promise<VoiceConfig>
  saveConfig(config: unknown): Promise<SaveAck>
  getWindowInit(): Promise<WindowInit>
  /** 经主进程代理 REST GET（绕开渲染进程 app:// origin 的浏览器 CORS 限制）。 */
  restGet(url: string): Promise<RestGetResult>
  /** 经主进程代理任意方法 REST 请求（POST / DELETE 等，body 为 JSON 可序列化值）。 */
  restRequest(method: string, url: string, body?: unknown): Promise<RestGetResult>
  /**
   * 经主进程代理 multipart 文件上传（POST /api/files/upload）。
   * 渲染进程把 File 读成字节数组传过来，主进程拼 multipart 后 net.fetch（绕开渲染进程 CORS）。
   */
  restUpload(url: string, name: string, contentType: string, bytes: Uint8Array): Promise<RestGetResult>
  setIgnoreMouse(ignore: boolean): void
  /** 按屏幕像素增量移动窗口（悬浮球拖动）。 */
  moveWindowBy(dx: number, dy: number): void
  onConfigChanged(cb: (config: VoiceConfig) => void): () => void
  /**
   * 订阅悬浮球窗口可见性变化（主进程在 `show` / `hide` 时通知）。
   * `visible=false`（隐藏）时渲染进程应停止录音；`true`（显示）时按需恢复。
   * 返回取消订阅函数。
   */
  onVisibilityChanged(cb: (visible: boolean) => void): () => void
  /** 合成一段文本为 MP3（Edge TTS，主进程执行 WebSocket 请求）。reqId 用于打断定位。 */
  ttsSynthesize(reqId: string, text: string, voice?: string): Promise<TtsSynthesizeResult>
  /** 中止单个合成请求（打断时释放网络/计算）。 */
  ttsAbort(reqId: string): void
  /** 中止所有进行中的合成请求（停止播报 / barge-in / 新回复抢占）。 */
  ttsAbortAll(): void
}
