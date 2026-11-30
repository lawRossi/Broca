/**
 * Task 3.7 — the single plugin contract consumed by Phase 4.
 *
 * `createBrocaPlugin` is a strict superset of `createUIPlugin`: it delegates
 * theme/registry injection to the UI plugin (reusing its provide keys), then
 * provides the platform, navigation and feedback ports. It never touches the
 * DOM, router, or app entry files.
 */
import type { App, Component, InjectionKey, Plugin } from 'vue'
import {
  BrocaCapabilitiesKey,
  BrocaRegistryKey,
  BrocaThemeKey,
  createUIPlugin,
  type CapabilityName,
  type CapabilityProvider,
} from '@broca/ui'
import {
  BrocaPlatformKey,
  providePlatform,
  resetPlatformForTests,
  usePlatform as protocolUsePlatform,
  type FeedbackPort,
  type PlatformContext,
} from '@broca/protocol'
import type { ThemeDefinition } from '@broca/ui'
import type { ComponentToken } from '@broca/ui'
import { BrocaNavigationKey, type NavigationPort } from './navigation'
import { DEFAULT_MEDIA_BASE, MEDIA_BASE_KEY } from './components/message/mediaUrl'
import { ThemeProvider } from './themes/ThemeProvider'
import type { ExtensionHost } from './extensions/host'
import { BrocaChatActionsKey, BrocaExtensionHostKey, BrocaExtensionsKey } from './extensions/keys'

/** Same injection key as @broca/protocol; no second inject system. */
export const BrocaFeedbackKey: InjectionKey<FeedbackPort> = Symbol.for('broca.feedback')

/**
 * Capability flags shaped exactly like `PlatformContext.capabilities`
 * (`nativeAudio`/`nativeFilePicker`/`treeView`/`diffEditor`/`clipboard`).
 * This is the shape the extension guide recommends (`capabilities: platform.capabilities`).
 */
export type CapabilityFlagsInput = Partial<Record<CapabilityName, boolean>>

/** Either a ready provider (`has()`) or the platform flags it should be derived from. */
export type CapabilitySource = CapabilityProvider | CapabilityFlagsInput

/**
 * R2/Critical#3 — normalise a capability source into the `CapabilityProvider`
 * consumed by `CapabilityGate`. Passing the platform flags directly (the shape
 * shown in docs/frontend-extension-development.md) works, so an entry can never
 * "declare capabilities but forget to wire `has()`" again.
 */
export function capabilityProviderFrom(source?: CapabilitySource | null): CapabilityProvider {
  if (source && typeof (source as CapabilityProvider).has === 'function') {
    return source as CapabilityProvider
  }
  const flags = (source ?? {}) as CapabilityFlagsInput
  return { has: (name: string) => flags[name as CapabilityName] === true }
}

export interface CreateBrocaPluginOptions {
  readonly platform: PlatformContext
  readonly navigation: NavigationPort
  readonly themes?: readonly ThemeDefinition[]
  readonly components?: Partial<Record<ComponentToken, Component>>
  /** Optional override; defaults to the provider derived from `platform.capabilities`. */
  readonly capabilities?: CapabilitySource
  /**
   * API base used to resolve backend-relative display URLs (`/api/files/raw?path=…`)
   * for `<img src>` in the message list: `'/api'` on Web (same-origin proxy) or
   * `` `${serverUrl}/api` `` in a VS Code webview (different origin).
   */
  readonly mediaBaseUrl?: string
  /**
   * Extension host (Task 1.3). When present, its contribution registry is provided
   * under `BrocaExtensionsKey` / `BrocaChatActionsKey` and its component registry is
   * the one `createUIPlugin` provides — so `contributions.component()` overrides are
   * visible to `useComponent()` and revocable when the extension is disabled.
   */
  readonly extensions?: ExtensionHost
}

export type BrocaPlugin = Plugin & {
  readonly usePlatform: () => PlatformContext
  /** Same host instance that was passed in, so callers can activate extensions. */
  readonly extensions?: ExtensionHost
}

/**
 * Install order is part of the contract: UI plugin first (themes + registry),
 * then platform/navigation/feedback ports. Tests assert key identity.
 *
 * Critical#3 (Phase 4 review): capabilities are derived from
 * `options.platform.capabilities` unless an explicit provider is supplied, so
 * every entry that declares platform capabilities automatically gets working
 * `CapabilityGate`s (VS Code nativeAudio/nativeFilePicker were hidden before).
 */
export function createBrocaPlugin(options: CreateBrocaPluginOptions): BrocaPlugin {
  const capabilities = capabilityProviderFrom(options.capabilities ?? options.platform.capabilities)
  const extensions = options.extensions
  const uiPlugin = createUIPlugin({
    themes: options.themes,
    components: options.components,
    capabilities,
    // Shared instance: an extension's token override is the app's token override.
    ...(extensions ? { registry: extensions.componentRegistry } : {}),
  })
  const plugin: BrocaPlugin = {
    install(app: App) {
      uiPlugin.install?.(app)
      providePlatform(options.platform)
      app.provide(BrocaPlatformKey, options.platform)
      app.provide(BrocaNavigationKey, options.navigation)
      app.provide(BrocaFeedbackKey, options.platform.feedback)
      app.provide(MEDIA_BASE_KEY, options.mediaBaseUrl ?? DEFAULT_MEDIA_BASE)
      if (extensions) {
        // Both keys carry the same registry: it is the contribution table *and* the
        // chat-action handler table (Task 1.2).
        app.provide(BrocaExtensionsKey, extensions.registry)
        app.provide(BrocaChatActionsKey, extensions.registry)
        // Task 5.2: the settings panel needs `states` / `setEnabled`, not just the registry.
        app.provide(BrocaExtensionHostKey, extensions)
      }
      app.use(ThemeProvider)
    },
    usePlatform: () => protocolUsePlatform(),
    extensions,
  }
  return plugin
}

/** Re-export — identical function object as @broca/protocol's (no parallel context). */
export const usePlatform = protocolUsePlatform
export { BrocaPlatformKey, BrocaNavigationKey, BrocaThemeKey, BrocaRegistryKey, BrocaCapabilitiesKey }
export { DEFAULT_MEDIA_BASE, MEDIA_BASE_KEY, resolveMediaUrl, useMediaBase } from './components/message/mediaUrl'
export { resetPlatformForTests }

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 4 integration example (documentation only — real app entries are owned
 * by 4.1 Web main.ts and 3.5b VS Code main.ts; do not edit those here).
 *
 * Web (3 lines):
 *   const platform = createWebPlatform()             // @/platform
 *   const navigation = vueRouterNavigation(router)   // NavigationPort adapter
 *   app.use(createBrocaPlugin({ platform, navigation }))
 *
 * VS Code (shared snippet for main.ts / config.main.ts / crew.main.ts):
 *   const platform = createWebviewPlatform()         // ./platform
 *   const navigation = currentPageNavigation()       // NavigationPort adapter
 *   app.use(createBrocaPlugin({ platform, navigation }))
 *
 * Capabilities (R3.2): both shapes below are equivalent; the first one matches
 * docs/frontend-extension-development.md §1 and is auto-derived when omitted.
 *   app.use(createBrocaPlugin({ platform, navigation, capabilities: platform.capabilities }))
 *   app.use(createBrocaPlugin({ platform, navigation, capabilities: { has: (n) => platform.capabilities[n] === true } }))
 *
 * Phase 4 only consumes `createBrocaPlugin`; no API changes are expected.
 * ─────────────────────────────────────────────────────────────────────────────
 */
