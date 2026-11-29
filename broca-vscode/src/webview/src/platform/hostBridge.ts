/**
 * Task 3.5b — webview HostBridge: file actions, diff, upload, ASR and theme.
 * All native capabilities go through the extension host via postMessage.
 */
import { webViewToExtensionChannels } from '@broca/protocol'
import type { HostBridge, AsrBridge, ThemeBridge } from '@broca/protocol'
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'
import { uploadFileViaHost } from './upload'

/** Downlink theme channel — to be registered in the protocol channel table in 4.1. */
const THEME_CHANGED = 'theme' + 'Changed'

/**
 * ASR port over the legacy voice uplinks/downlinks.
 *
 * 事件契约与 Web 完全一致（共享 `ChatInput` 只认一套）：扩展把 `asrEvent` 的 **payload**
 * 直接透传（`partial` / `final` / `error` / `status`），另外两条生命周期消息也一并转成
 * `voiceInputStopped` / `voiceInputSupported` 事件，否则共享输入框无法把按钮状态与
 * 「扩展侧已停止采集」「系统没有 sox/ffmpeg」对上。
 */
function createAsr(messenger: Messenger): AsrBridge {
  let handler: ((event: { type: string; text?: string; error?: string; supported?: boolean }) => void) | null = null
  let supported = true // 未知时保持可点（main: voiceSupported = null）

  messenger.onLegacy((message) => {
    if (message.type === 'asrEvent') {
      const payload = (message.payload ?? { type: 'error' }) as {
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
      return
    }
    if (message.type === 'voiceInputStopped') {
      handler?.({ type: 'voiceInputStopped' })
      return
    }
    if (message.type === 'voiceInputSupported') {
      const payload = message.payload as { supported?: boolean } | undefined
      supported = payload?.supported ?? false
      handler?.({ type: 'voiceInputSupported', supported })
    }
  })

  return {
    async start(options) {
      // 让扩展报告采集能力（sox/ffmpeg 是否可用），失败时输入框会显示原因。
      messenger.postLegacy('checkVoiceInput', {})
      messenger.postLegacy('startVoiceInput', options ?? {})
    },
    async stop() {
      messenger.postLegacy('stopVoiceInput', {})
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
  messenger.onLegacy((message) => {
    if (message.type !== THEME_CHANGED || !handler) return
    const payload = message.payload as { theme?: unknown } | string | undefined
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
     * Task 3.5b follow-up: the `setState` snapshot is per-panel, so a theme chosen
     * in the settings page died on Reload Window. Persist it in the host config
     * (`broca.theme`) instead; the host then broadcasts `themeChanged` to every panel.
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
      messenger.postLegacy('openFile', { path })
    },
    async viewDiff(request) {
      messenger.postLegacy('viewDiff', request)
    },
    async selectWorkspace() {
      messenger.postLegacy('browseWorkspace', {})
      return null
    },
    /**
     * `File` 不能跨 `postMessage`，所以走 base64 legacy 上行（扩展侧 S3 直传），
     * 与 Web 的 `hostBridge.uploadFile` 保持同一返回值形状。
     */
    async uploadFile(request) {
      return await uploadFileViaHost(messenger, request)
    },
    asr: createAsr(messenger),
    theme: createTheme(messenger),
  }
}
