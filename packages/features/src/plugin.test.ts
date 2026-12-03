import { describe, it, expect, beforeEach } from 'vitest'
import { createApp, h, inject } from 'vue'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import { BrocaPlatformKey as ProtocolPlatformKey, resetPlatformForTests, type PlatformContext } from '@broca/protocol'
import { BrocaRegistryKey, BrocaThemeKey, themeApi as uiThemeApi, type ComponentToken } from '@broca/ui'
import { createBrocaPlugin, BrocaFeedbackKey, usePlatform } from './plugin'
import { DEFAULT_MEDIA_BASE, MEDIA_BASE_KEY } from './components/message/mediaUrl'
import { BrocaNavigationKey, createNavigation } from './navigation'
import { ThemeApiKey } from './themes/ThemeProvider'
import * as features from './index'
import { createExtensionHost } from './extensions/host'
import {
  BrocaChatActionsKey,
  BrocaExtensionsKey,
  useExtensionRegistry,
  useExtensionRegistryOrNull,
} from './extensions/keys'

function platform(): PlatformContext {
  return {
    platform: 'web',
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    capabilities: {} as PlatformContext['capabilities'],
  }
}

describe('Task 3.7 createBrocaPlugin', () => {
  beforeEach(() => {
    resetPlatformForTests()
  })

  it('provides all four ports with shared keys (no second inject system)', () => {
    const ctx = platform()
    const nav = createNavigation()
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: ctx, navigation: nav }))
    let seen: unknown[] = []
    app.runWithContext(() => {
      seen = [
        inject(ProtocolPlatformKey),
        inject(BrocaNavigationKey),
        inject(BrocaFeedbackKey),
        inject(BrocaThemeKey),
        inject(BrocaRegistryKey),
        inject(ThemeApiKey),
      ]
    })
    expect(seen[0]).toBe(ctx)
    expect(seen[1]).toBe(nav)
    expect(seen[2]).toBe(ctx.feedback)
    expect(seen[3]).toBe(uiThemeApi)
    expect(seen[4]).toBeTruthy()
    expect(seen[5]).toBeTruthy()
    expect(usePlatform()).toBe(ctx)
  })

  it('provides the attachment media base (host-mounted API prefix)', () => {
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: platform(), navigation: createNavigation() }))
    let fallback: unknown
    app.runWithContext(() => {
      fallback = inject(MEDIA_BASE_KEY)
    })
    expect(fallback).toBe(DEFAULT_MEDIA_BASE)

    const app2 = createApp({ render: () => h('div') })
    app2.use(
      createBrocaPlugin({
        platform: platform(),
        navigation: createNavigation(),
        mediaBaseUrl: 'http://backend.test:9000/api',
      }),
    )
    let mounted: unknown
    app2.runWithContext(() => {
      mounted = inject(MEDIA_BASE_KEY)
    })
    expect(mounted).toBe('http://backend.test:9000/api')
  })

  it('component overrides are registered on the shared UI registry', () => {
    const override = { render: () => h('span', 'override') }
    const components = { Feedback: override } as Partial<Record<ComponentToken, typeof override>>
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: platform(), navigation: createNavigation(), components }))
    app.runWithContext(() => {
      const registry = inject(BrocaRegistryKey)
      expect(registry?.resolve('Feedback')).toBe(override)
    })
  })

  it('third-party themes are registered via the shared UI theme API', () => {
    const theme = { id: 'acme-dark', label: 'ACME Dark', css: ':root{}', colorScheme: 'dark' as const }
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: platform(), navigation: createNavigation(), themes: [theme] }))
    app.runWithContext(() => {
      expect(inject(BrocaThemeKey)?.get('acme-dark')).toEqual(theme)
    })
  })

  it('navigation port is injected and emits screen refs', () => {
    const nav = createNavigation()
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: platform(), navigation: nav }))
    app.runWithContext(() => {
      const injected = inject(BrocaNavigationKey)
      injected?.navigate({ screen: 'settings' })
      expect(nav.current.screen).toBe('settings')
      injected?.back()
      expect(nav.current.screen).toBe('chat')
    })
  })

  /**
   * Task 1.3 — the extension host is provided under both keys, and its component
   * registry is the same instance `createUIPlugin` hands to `useComponent()`. Sharing
   * one instance is what makes an extension's token override visible to the app *and*
   * revocable when the extension is disabled.
   */
  it('provides the extension host registry under both extension keys', () => {
    const ctx = platform()
    const nav = createNavigation()
    const extensions = createExtensionHost({
      platform: ctx,
      navigation: nav,
      host: 'web',
      vue,
      ui: {
        ComponentRegistry: ui.ComponentRegistry,
        registerTheme: ui.registerTheme,
        unregisterTheme: ui.unregisterTheme,
      },
      screenHost: true,
      sharedGlobals: () => ({ vue, ui, features, protocol }),
    })
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: ctx, navigation: nav, extensions }))

    let extensionsKey: unknown
    let chatActionsKey: unknown
    app.runWithContext(() => {
      extensionsKey = inject(BrocaExtensionsKey)
      chatActionsKey = inject(BrocaChatActionsKey)
    })
    expect(extensionsKey).toBe(extensions.registry)
    expect(chatActionsKey).toBe(extensions.registry)
    // Reference equality through the public helper, not just the raw key.
    expect(app.runWithContext(() => useExtensionRegistry())).toBe(extensions.registry)

    let uiRegistry: unknown
    app.runWithContext(() => {
      uiRegistry = inject(BrocaRegistryKey)
    })
    expect(uiRegistry).toBe(extensions.componentRegistry)
  })

  it('leaves extension keys unprovided when no host is installed', () => {
    const app = createApp({ render: () => h('div') })
    app.use(createBrocaPlugin({ platform: platform(), navigation: createNavigation() }))

    let registry: unknown = 'sentinel'
    app.runWithContext(() => {
      registry = useExtensionRegistryOrNull()
    })
    expect(registry).toBeNull()
  })
})
