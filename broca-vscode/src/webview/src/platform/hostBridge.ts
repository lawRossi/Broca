/**
 * webview HostBridge: file actions, diff, upload, ASR and theme.
 * All native capabilities go through the extension host via envelope calls.
 */
import { extensionToWebViewChannels, untypedLiteralChannels, webViewToExtensionChannels } from '@broca/protocol'
import type { HostBridge, AsrBridge, ThemeBridge } from '@broca/protocol'
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'
import { uploadFileViaHost } from './upload'

const THEME_CHANGED = extensionToWebViewChannels.themeChanged.name

/**
 * ASR port over the host voice channels.
 *
 * 事件契约与 Web 完全一致（共享 `ChatInput` 只认一套）：扩展把 `asrEvent` 的 **payload**
 * 直接透传（`partial` / `final` / `error` / `status`），另外两条生命周期消息也一并转成
 * `voiceInputStopped` / `voiceInputSupported` 事件，否则共享输入框无法把按钮状态与
 * 「扩展侧已停止采集」「系统没有 sox/ffmpeg」对上。
 */
function createAsr(messenger: Messenger): AsrBridge {
  let handler: ((event: { type: string; text?: string; error?: string; supported?: boolean }) => void) | null = null
  let supported = true // 未知时保持可点（main: voiceSupported = null)

  messenger.onDownlink(extensionToWebViewChannels.asrEvent.name, (data) => {
    const payload = (data ?? { type: 'error' }) as {
      type: string
      text?: string
      message?: string
      error?: string
    }
    // 协议 payload 用 `message`，端口事件统一用 `error`。
    handler?.({
      type: payload.type ?? 'error',
      text: payload.text,
      error: payload.error ?? payload.message,
    })
  })
  messenger.onDownlink(extensionToWebViewChannels.voiceInputStopped.name, () => {
    handler?.({ type: 'voiceInputStopped' })
  })
  messenger.onDownlink(extensionToWebViewChannels.voiceInputSupported.name, (data) => {
    const payload = data as { supported?: boolean } | undefined
    supported = payload?.supported ?? false
    handler?.({ type: 'voiceInputSupported', supported })
  })

  return {
    async start(options) {
      // 让扩展报告采集能力（sox/ffmpeg 是否可用），失败时输入框会显示原因。
      await messenger.call(webViewToExtensionChannels.checkVoiceInput.name, {})
      await messenger.call(webViewToExtensionChannels.startVoiceInput.name, options ?? {})
    },
    async stop() {
      await messenger.call(webViewToExtensionChannels.stopVoiceInput.name, {})
    },
    onEvent(fn) {
      handler = fn
      return () => {
        if (handler === fn) handler = null
      }
    },
    get supported() {
      return supported
    },
  }
}

function createTheme(messenger: Messenger): ThemeBridge {
  let handler: ((theme: string) => void) | null = null
  messenger.onDownlink(THEME_CHANGED, (data) => {
    if (!handler) return
    const payload = data as { theme?: unknown } | string | undefined
    const theme = typeof payload === 'string' ? payload : payload?.theme
    if (typeof theme === 'string' && theme.length > 0) handler(theme)
  })
  return {
    async get() {
      const root = document.documentElement
      return root.getAttribute('data-broca-theme')
    },
    subscribe(fn) {
      handler = fn
      return () => {
        if (handler === fn) handler = null
      }
    },
    /**
     * `setState` 快照是 per-panel 的，主题必须写进宿主配置（`broca.theme`），
     * 宿主再广播 `themeChanged` 给所有面板，Reload Window 后依然保留。
     */
    async set(theme) {
      const response = await messenger.call(webViewToExtensionChannels.setTheme.name, { theme })
      if (!response.ok) throw new Error(response.error.message)
    },
  }
}

export function createHostBridge(messenger: Messenger = getMessenger()): HostBridge {
  return {
    async openFile(path) {
      await messenger.call(webViewToExtensionChannels.openFile.name, { path })
    },
    async viewDiff(request) {
      await messenger.call(untypedLiteralChannels.viewDiff.name, request)
    },
    async selectWorkspace() {
      const response = await messenger.call(untypedLiteralChannels.browseWorkspace.name, {})
      return response.ok ? (response.data as string | null) : null
    },
    /**
     * `File` 不能跨 `postMessage`，所以走 base64 上行（扩展侧直传），
     * 与 Web 的 `hostBridge.uploadFile` 保持同一返回值形状。
     */
    async uploadFile(request) {
      return await uploadFileViaHost(messenger, request)
    },
    asr: createAsr(messenger),
    theme: createTheme(messenger),
  }
}
