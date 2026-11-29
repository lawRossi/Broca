/**
 * Task 3.4 — Web HostBridge implementation. Native/browser capabilities stay
 * behind this port; REST access goes through the protocol-driven apiClient.
 */
import { asrClient, type AsrEvent } from './asrClient'
import { audioRecorder } from './audioRecorder'
import { uploadFile as uploadToStorage } from './upload'
import { THEME_ATTRIBUTE } from './theme-firstframe'
import type { HostBridge, UploadResult } from '@broca/protocol'

type AsrPortEvent = { readonly type: string; readonly text?: string; readonly error?: string }
type AsrPortHandler = (event: AsrPortEvent) => void

/**
 * 单一订阅者（`ChatInput` 挂载时注册）。
 *
 * 关键：注册订阅 **不能** 建连。`ChatInput` 挂载即调用 `onEvent`，若在这里 `connect()`
 * 就等于每个页面加载都去握手一条 ASR WebSocket —— 服务端没开 ASR 时浏览器控制台报
 * `WebSocket connection failed`，正常的 REST 路由也会被这次握手污染（真实页 smoke
 * 门禁就是这么挂的）。改成「订阅只登记回调，`start()` 才建连」后行为才符合端口语义。
 */
let asrHandler: AsrPortHandler | null = null
/** 是否已经为本次录音建连（避免多次 `start()` 反复重建 socket）。 */
let asrStarted = false

function forwardAsrEvent(event: AsrEvent): void {
  const handler = asrHandler
  if (!handler) return
  handler(
    event.type === 'error'
      ? { type: event.type, error: event.message }
      : 'text' in event
        ? { type: event.type, text: event.text }
        : { type: event.type },
  )
}

/** getUserMedia 的 DOMException → 用户可读文案（对齐 main 的提示语）。 */
function toMicError(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return new Error('麦克风权限被拒绝')
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('未找到麦克风设备')
  return error instanceof Error ? error : new Error(String(error))
}

const asr = {
  get supported(): boolean {
    // 语音输入需要「ASR WebSocket」+「浏览器麦克风采集」两条链路，任一缺失都算不支持。
    return (
      typeof window !== 'undefined' &&
      typeof WebSocket !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    )
  },
  async start(options?: { readonly locale?: string }): Promise<void> {
    void options
    if (asrStarted) return
    asrStarted = true
    try {
      // 1. 连接 ASR WebSocket（模型加载完成前 sendAudioFrame 会被静默丢弃）。
      await asrClient.connect(forwardAsrEvent)
      // 2. 启动麦克风采集，把 16k Int16 PCM 帧灌进 ASR 通道。
      //    缺了这一步就只是「连上了 ASR 但一帧音频都没发」，表现为点了麦克风没反应。
      await audioRecorder.start((frame) => asrClient.sendAudioFrame(frame))
    } catch (error) {
      asrStarted = false
      audioRecorder.stop()
      asrClient.disconnect()
      throw toMicError(error)
    }
  },
  async stop(): Promise<void> {
    asrStarted = false
    audioRecorder.stop()
    asrClient.disconnect()
  },
  onEvent(handler: AsrPortHandler): () => void {
    asrHandler = handler
    return () => {
      if (asrHandler === handler) asrHandler = null
      asrStarted = false
      audioRecorder.stop()
      asrClient.disconnect()
    }
  },
}

const theme = {
  async get(): Promise<string | null> {
    if (typeof document === 'undefined') return null
    return document.documentElement.getAttribute(THEME_ATTRIBUTE) ?? null
  },
  subscribe(handler: (value: string) => void): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = (event: MediaQueryListEvent): void => handler(event.matches ? 'dark' : 'light')
    media.addEventListener?.('change', listener)
    return () => media.removeEventListener?.('change', listener)
  },
}

export const webHostBridge: HostBridge = {
  async openFile(path: string): Promise<void> {
    window.open(path, '_blank', 'noopener,noreferrer')
  },
  async viewDiff(request): Promise<void> {
    // Diff rendering is owned by the host; Web opens the file via the browser.
    window.open(request.filePath, '_blank', 'noopener,noreferrer')
  },
  async selectWorkspace(): Promise<string | null> {
    return null // browser sandbox cannot choose a workspace folder
  },
  async uploadFile(request): Promise<UploadResult> {
    const content = request.content
    const file =
      content instanceof File
        ? content
        : new File([content instanceof Blob ? content : new Blob([String(content)])], request.name)
    // C07: S3 direct upload with sha256 when configured, backend local disk otherwise.
    const result = await uploadToStorage(file, request.path)
    return {
      path: result.path,
      sha256: result.sha256,
      url: result.url,
      size: result.size ?? file.size,
      type: result.type || file.type,
      storageKey: result.storage_key,
      localPath: result.local_path,
    }
  },
  asr,
  theme,
}

export default webHostBridge
