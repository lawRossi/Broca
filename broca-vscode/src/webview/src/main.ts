import * as vue from 'vue'
// Named imports only — `import * as ui` / `features` / `protocol` would keep every barrel
// export alive (they end up on `window.__brocaExtensionGlobals`). The full namespaces are
// attached lazily by `completeSharedRuntime()` once a runtime-loaded bundle needs them.
import { ComponentRegistry, registerTheme, unregisterTheme } from '@broca/ui'
import { createBrocaPlugin, createExtensionHost } from '@broca/features'
// Built-in extensions (Phase 3), statically imported — same set, same order as the
// Web entry. `file-preview` activates but contributes nothing here: its `activate()`
// returns early unless `host === 'web'` (the webview has no page router).
import { extension as screenshotExtension, manifest as screenshotManifest } from '@broca/ext-screenshot'
import { extension as messageSearchExtension, manifest as messageSearchManifest } from '@broca/ext-message-search'
import { extension as filePreviewExtension, manifest as filePreviewManifest } from '@broca/ext-file-preview'
import { extension as voiceInputExtension, manifest as voiceInputManifest } from '@broca/ext-voice-input'
import { extension as messageStatsExtension, manifest as messageStatsManifest } from '@broca/ext-message-stats'
import App from './App.vue'
import { createWebviewApp } from './platform'
import { createWebviewNavigation } from './platform/navigation'
import { applyVSCodeTheme } from './platform/theme'
import { getInitialData } from './platform/vscodeApi'
import { bindSharedGlobals } from './extensions/globals'

// Theme first frame is injected by extension/theme.ts; this only subscribes to
// host theme changes. No inline script/eval, CSP unchanged.
applyVSCodeTheme()
const { app, platform } = createWebviewApp(App)
const navigation = createWebviewNavigation('chat')

// Extension runtime: one Vue / @broca/ui / @broca/features / @broca/protocol instance
// for the host and for extensions. Bound before anything can activate, so the
// host's instance check on `activate()` is meaningful on VS Code too. `vue` is the part
// first paint needs; the module namespaces are completed lazily (see the Web entry).
bindSharedGlobals({ vue })

// `screenHost: false` — the webview has no page router, so `contributions.screen()`
// is a documented no-op here.
const extensions = createExtensionHost({
  platform,
  navigation,
  host: 'vscode',
  vue,
  ui: { ComponentRegistry, registerTheme, unregisterTheme },
  screenHost: false,
  sharedGlobals: () => window.__brocaExtensionGlobals,
})

/**
 * Attachment display URLs are API-relative (`/api/files/raw?path=…`). The webview
 * origin is `vscode-webview://`, so they must be resolved against the backend
 * origin from the injected initial data (same `broca.serverUrl` the API client uses).
 */
const serverUrl = (getInitialData()?.serverUrl ?? '').replace(/\/+$/, '')
/**
 * Activate the five built-in extensions (see the Web entry for the rationale). The
 * webview keeps the message-search dialog, the microphone (`voice-input` registers the
 * `AudioInput` token) and the right-sidebar message stats card; awaiting activation
 * before `mount()` avoids a first frame without any of them.
 */
async function activateBuiltins(): Promise<void> {
  await extensions.activate(screenshotExtension, screenshotManifest)
  await extensions.activate(messageSearchExtension, messageSearchManifest)
  await extensions.activate(filePreviewExtension, filePreviewManifest)
  // 语音输入：注册 `AudioInput` 组件 token（共享 `ChatInput` 只挂载注册表里已有的实现）。
  // 本宿主的 `HostBridge.asr` 仍由扩展宿主采集麦克风 → 扩展走 bridge 适配器。
  await extensions.activate(voiceInputExtension, voiceInputManifest)
  // 右侧栏「消息统计」卡片（`right` 槽），与 Web 同一份实现。
  await extensions.activate(messageStatsExtension, messageStatsManifest)
}

app.use(
  createBrocaPlugin({
    platform,
    navigation,
    extensions,
    mediaBaseUrl: serverUrl ? `${serverUrl}/api` : '/api',
  }),
)
void activateBuiltins().finally(() => app.mount('#app'))
