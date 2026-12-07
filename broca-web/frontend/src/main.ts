import { createApp } from 'vue'
import * as vue from 'vue'
// Named imports only: `import * as ui` / `features` / `protocol` keeps every barrel
// export alive (they end up on `window.__brocaExtensionGlobals`) and cost ~427 kB of
// first paint. The full namespaces are attached lazily by `completeSharedRuntime()`.
import { ComponentRegistry, registerTheme, unregisterTheme } from '@broca/ui'
import { createPinia } from 'pinia'
import { createBrocaPlugin, createExtensionHost, resolveBootEnablement } from '@broca/features'
import type { ExtensionHost } from '@broca/features'
// Built-in extensions (Phase 3): statically imported, so they ship in the same bundle
// and need no runtime loader. Order is deliberate — screenshot (overlay) → message
// search (dialogs slot) → file preview (screen + header entry) → voice input (the
// `AudioInput` component token the shared `ChatInput` mounts) → message stats (the
// chat page's right-sidebar panel).
import { extension as screenshotExtension, manifest as screenshotManifest } from '@broca/ext-screenshot'
import { extension as messageSearchExtension, manifest as messageSearchManifest } from '@broca/ext-message-search'
import { extension as filePreviewExtension, manifest as filePreviewManifest } from '@broca/ext-file-preview'
import { extension as voiceInputExtension, manifest as voiceInputManifest } from '@broca/ext-voice-input'
import { extension as messageStatsExtension, manifest as messageStatsManifest } from '@broca/ext-message-stats'
import router from './router'
import App from './App.vue'
import { createWebPlatform, ensureWebPlatform, webPlatformNavigation } from '@/platform'
import { applyWebFirstFrameTheme } from '@/platform/theme-firstframe'
import { bindSharedGlobals, completeSharedRuntime } from './extensions/globals'
import { bootstrapWebExtensions } from './extensions/loader'
import { useWebExtensions } from './extensions/state'

// Shared CSS tokens/themes; no Element Plus (removed in Task 4.1).
import './styles/index.css'
// KaTeX 的排版样式与字体（`dist/fonts/*.woff2`，由 Vite 作为资源随包发出）。
// 消息正文里的公式由 `@broca/protocol` 的 `renderMarkdown()` 生成 KaTeX DOM，
// 样式必须由宿主引入 —— 放在 `@broca/protocol` 里会把 `.css` 拖进 VS Code
// extension host 的 esbuild bundle（那是 Node 侧的纯 JS 产物）。
import 'katex/dist/katex.min.css'

// Review R3.1 (Phase 4 Critical #5): persisted theme must be on <html> before the
// first render, otherwise a dark-theme user sees a light flash on every reload.
applyWebFirstFrameTheme()
ensureWebPlatform()

// Extension runtime: one Vue / @broca/ui / @broca/features / @broca/protocol instance
// for the host *and* for runtime-loaded bundles. Must be bound before any extension
// activates, otherwise `createExtensionHost` reports `host runtime globals missing`.
// `vue` is the part first paint needs (the double-instance check); the three module
// namespaces arrive via `completeSharedRuntime()` when an external extension is loaded.
bindSharedGlobals({ vue })

const app = createApp(App)
const platform = createWebPlatform()
const navigation = webPlatformNavigation(router)
/** Built by `boot()` once the enablement gate has answered; see the boot order there. */
let extensions: ExtensionHost

/**
 * Activate the five built-in extensions (Phase 3 ownership: the host no longer contains
 * the screenshot overlay, the message-search dialog, the `/files` page, the microphone or
 * the right-sidebar message-statistics card).
 *
 * Awaited before `mount()` on purpose: `activate()` only yields microtasks (manifest
 * parse + synchronous contribution registration), so this does not delay first paint,
 * and the first render already contains every contribution — no empty-slot flash.
 * Activation failures are contained by the host (it reports `false` and marks the
 * extension's state), so a broken extension cannot keep the app from mounting.
 *
 * An extension the user turned off is not activated here: the host was built with the
 * `enabled` policy from the boot gate, so these calls return `false` and contribute nothing
 * (state `disabled`, which is what 设置 → 扩展 renders).
 */
async function activateBuiltins(): Promise<void> {
  await extensions.activate(screenshotExtension, screenshotManifest)
  await extensions.activate(messageSearchExtension, messageSearchManifest)
  await extensions.activate(filePreviewExtension, filePreviewManifest)
  // Last on purpose: this one registers the `AudioInput` component token, and the
  // shared `ChatInput` only mounts what the registry already holds on first render.
  await extensions.activate(voiceInputExtension, voiceInputManifest)
  // 右侧栏「消息统计」卡片（`right` 槽），原来内建在共享 `ChatInfoSidebar` 里。
  await extensions.activate(messageStatsExtension, messageStatsManifest)
}

app.use(createPinia())
app.use(router)

/**
 * Boot order — the gate, then the host, then activation, then `mount()`.
 *
 * The gate (`resolveBootEnablement`) is the one `GET /api/extensions`, awaited **before**
 * `createExtensionHost` so its answer becomes the host's `enabled` policy: an extension the
 * user turned off is never activated, so it neither flashes on load nor contributes
 * anything. The Web entry used to reconcile only *after* mount, i.e. one flash of a disabled
 * built-in on every reload; the VS Code one had no boot reconciliation at all (documented
 * regression: a disabled `message-stats` kept rendering its `right`-slot card).
 *
 * It cannot reject and it self-limits to ~1.2s: an unreachable / slow / malformed answer
 * degrades to `enabled: undefined`, i.e. the pre-gate behaviour. First paint may depend on
 * one round-trip, never on a *hanging* one.
 */
async function boot(): Promise<void> {
  const enablement = await resolveBootEnablement(platform)
  extensions = createExtensionHost({
    platform,
    navigation,
    host: 'web',
    vue,
    ui: { ComponentRegistry, registerTheme, unregisterTheme },
    screenHost: true,
    sharedGlobals: () => window.__brocaExtensionGlobals,
    enabled: enablement.enabled,
  })
  // Single composition root: UI plugin + platform/navigation/feedback ports.
  // `mediaBaseUrl` is the API base used to resolve backend-relative attachment
  // display URLs (`/api/files/raw?path=…`) — same-origin proxy on Web.
  app.use(
    createBrocaPlugin({
      platform,
      navigation,
      extensions,
      mediaBaseUrl: import.meta.env.VITE_API_BASE_URL || '/api',
    }),
  )
  try {
    await activateBuiltins()
  } finally {
    app.mount('#app')
  }

  /**
   * Runtime extensions (Task 5.1) — deliberately **after** `mount()` and never awaited by
   * it: the built-ins are statically imported, so nothing here is on the first-paint path.
   * `bootstrapWebExtensions()` never rejects and contains every failure per extension, so a
   * broken `public/extensions/index.json` costs nothing but a console.info.
   *
   * `completeRuntime` is handed in rather than imported by the loader: binding
   * `ui`/`features`/`protocol` at first paint would add ~427 kB to the initial chunk (see
   * `./extensions/globals`), and a page with no external extension must never pay for it.
   *
   * `syncFromBackend(...)` runs once the loader is attached, and it is handed the list the
   * gate already fetched — so the page pays for exactly one `GET /api/extensions`, and the
   * pass is still needed here: it is what downgrades an **external** extension the loader
   * just injected (downgrade-only, never re-enables). When the gate could not answer, it
   * falls back to fetching, which doubles as the retry for that timeout.
   */
  void bootstrapWebExtensions({
    extensionHost: extensions,
    platform,
    completeRuntime: completeSharedRuntime,
    capabilities: platform.capabilities,
  }).then(() => useWebExtensions().syncFromBackend(enablement.summaries))
}

void boot()
