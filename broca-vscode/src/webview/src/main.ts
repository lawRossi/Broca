import * as vue from 'vue'
// Named imports only — `import * as ui` / `features` / `protocol` would keep every barrel
// export alive (they end up on `window.__brocaExtensionGlobals`).
//
// 与 Web 入口的差别：webview **没有** runtime loader（`extensions/` 下只有 `globals.ts`，
// 内置扩展全部静态装配），所以这里不存在「稍后由 `completeSharedRuntime()` 惰性挂上完整
// 命名空间」这回事 —— 那三个 barrel 在本宿主永远不会被动态抓取。若将来补上 loader，
// 记得同步接回 `@broca/features` 的 `completeSharedGlobals`（语义在那边，不要复制），
// `scripts/frontend/__tests__/bundle-budget.test.mjs` 会自动开始要求这三个动态 import。
import { ComponentRegistry, registerTheme, unregisterTheme } from '@broca/ui'
import { createBrocaPlugin, createExtensionHost, resolveBootEnablement } from '@broca/features'
import type { ExtensionHost } from '@broca/features'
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

/**
 * Attachment display URLs are API-relative (`/api/files/raw?path=…`). The webview
 * origin is `vscode-webview://`, so they must be resolved against the backend
 * origin from the injected initial data (same `broca.serverUrl` the API client uses).
 */
const serverUrl = (getInitialData()?.serverUrl ?? '').replace(/\/+$/, '')

/** Built by `boot()` once the enablement gate has answered; see the boot order there. */
let extensions: ExtensionHost

/**
 * Activate the five built-in extensions (see the Web entry for the rationale). The
 * webview keeps the message-search dialog, the microphone (`voice-input` registers the
 * `AudioInput` token) and the right-sidebar message stats card; awaiting activation
 * before `mount()` avoids a first frame without any of them.
 *
 * An extension the user turned off is **not** activated here — `boot()` hands the host an
 * `enabled` policy built from `GET /api/extensions`, so this call returns `false` and
 * contributes nothing (its state becomes `disabled`, which is what 设置 → 扩展 renders).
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

/**
 * Boot order — the gate, then the host, then activation, then `mount()`.
 *
 * **Why the gate comes first (regression history)**: this entry used to activate all five
 * built-ins unconditionally and never reconcile with the backend at boot. The persisted
 * on/off truth only arrived when the user opened 设置 (`App.vue` watches `screen`), so a
 * disabled extension kept rendering its contributions for the entire life of the panel —
 * 「禁用消息统计后仍能看到统计卡片」. A one-session-per-panel webview
 * (`retainContextWhenHidden: true`) made it look permanent: every 新面板 re-ran
 * `activateBuiltins()` and threw the disable away again.
 *
 * Activating first and correcting afterwards is not good enough either: it would make the
 * card flash on every panel open. So the list is fetched *before* the host exists and
 * becomes its `enabled` policy — a disabled built-in is never activated at all.
 *
 * `resolveBootEnablement` cannot reject: a failed / slow (>1.2s) / malformed response
 * yields `enabled: undefined`, i.e. exactly the pre-gate behaviour (everything on), because
 * a first frame that shows nothing is worse than one that shows something the user had
 * turned off. The manual toggle still overrides the policy (`host.setEnabled(id, true)`
 * re-activates regardless), so nothing becomes permanently unreachable.
 */
async function boot(): Promise<void> {
  const enablement = await resolveBootEnablement(platform)
  // `screenHost: false` — the webview has no page router, so `contributions.screen()`
  // is a documented no-op here.
  extensions = createExtensionHost({
    platform,
    navigation,
    host: 'vscode',
    vue,
    ui: { ComponentRegistry, registerTheme, unregisterTheme },
    screenHost: false,
    sharedGlobals: () => window.__brocaExtensionGlobals,
    enabled: enablement.enabled,
  })
  app.use(
    createBrocaPlugin({
      platform,
      navigation,
      extensions,
      mediaBaseUrl: serverUrl ? `${serverUrl}/api` : '/api',
    }),
  )
  try {
    await activateBuiltins()
  } finally {
    // A failing extension is still contained by the host; only a thrown `createExtensionHost`
    // / plugin install could get here, and that must not leave the panel white either.
    app.mount('#app')
  }
}

void boot()
