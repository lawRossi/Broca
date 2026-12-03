/**
 * Task 1.3 — extension host lifecycle.
 *
 * The host is where "one broken extension must not break the app" is decided, so the
 * interesting cases are the failure paths: a missing shared runtime, a Vue instance
 * mismatch, and an `activate()` that throws must all end as `failed` + a clean
 * registry, without throwing into the host entry.
 *
 * `sharedGlobals` is injected (never read from a global) because this package is
 * DOM-free — the same reason `packages/features/src/extensions` contains no
 * `window`/`document` reference at all.
 */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import type { PlatformContext } from '@broca/protocol'
import * as features from '../index'
import { createNavigation } from '../navigation'
import type { ExtensionContext, ExtensionManifest, ExtensionModule } from './contract'
import {
  createExtensionHost,
  type CreateExtensionHostOptions,
  type ExtensionHost,
  type ExtensionRuntimeGlobals,
} from './host'

const Probe = defineComponent({ name: 'Probe', setup: () => () => h('span', 'probe') })
const Dialogs = defineComponent({ name: 'Dialogs', setup: () => () => h('div', 'dialogs') })

function platform(): PlatformContext {
  return {
    platform: 'web',
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    // Real flags, not a cast: `requires` is enforced before activation, so an empty object
    // would silently gate every extension that declares one.
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
      screenCapture: true,
    },
  }
}

function globals(): ExtensionRuntimeGlobals {
  return { vue, ui, features, protocol }
}

/**
 * The three `@broca/ui` members the host uses itself. Deliberately not the namespace
 * object: passing `import * as ui` is what dragged the whole barrel into the initial
 * chunk (see `ExtensionUiPort`).
 */
const uiPort = {
  ComponentRegistry: ui.ComponentRegistry,
  registerTheme: ui.registerTheme,
  unregisterTheme: ui.unregisterTheme,
}

function manifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return { id: 'alpha', name: 'Alpha', version: '1.0.0', apiVersion: 1, loading: 'builtin', ...overrides }
}

function createHost(options: Partial<CreateExtensionHostOptions> = {}): ExtensionHost {
  return createExtensionHost({
    platform: platform(),
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: uiPort,
    sharedGlobals: () => globals(),
    screenHost: true,
    ...options,
  })
}

/** An extension module that contributes one of everything and records its lifecycle. */
function fullModule(): {
  module: ExtensionModule
  activate: ReturnType<typeof vi.fn>
  deactivate: ReturnType<typeof vi.fn>
  context: () => ExtensionContext
} {
  const activate = vi.fn((context: ExtensionContext) => {
    context.contributions.root(Probe)
    context.contributions.slot('header-actions', Probe)
    context.contributions.slot('dialogs', Dialogs)
    context.contributions.screen('files', Probe)
    context.contributions.chatAction('search', vi.fn())
  })
  const deactivate = vi.fn()
  let captured: ExtensionContext | undefined
  const module: ExtensionModule = {
    activate: (context) => {
      captured = context
      activate(context)
    },
    deactivate,
  }
  return { module, activate, deactivate, context: () => captured as ExtensionContext }
}

describe('createExtensionHost — activation', () => {
  it('activates an extension and reports it as active', async () => {
    const host = createHost()
    const { module } = fullModule()

    await expect(host.activate(module, manifest())).resolves.toBe(true)

    expect(host.states.value).toEqual([{ id: 'alpha', status: 'active', name: 'Alpha', version: '1.0.0' }])
    expect(host.registry.roots().map((entry) => entry.extensionId)).toEqual(['alpha'])
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
    expect(host.registry.contributionsFor('dialogs')).toHaveLength(1)
    expect(host.registry.screenFor('files')?.extensionId).toBe('alpha')
    expect(host.registry.chatActionFor('search')).toBeTypeOf('function')
  })

  it('activates two extensions into the same registry without mixing them', async () => {
    const host = createHost()
    await host.activate(fullModule().module, manifest())
    await host.activate(fullModule().module, manifest({ id: 'beta', name: 'Beta' }))

    expect(host.registry.roots().map((entry) => entry.extensionId)).toEqual(['alpha', 'beta'])
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(2)
    expect(host.states.value.map((entry) => entry.id)).toEqual(['alpha', 'beta'])
  })

  it('skips activation when the enable policy says no', async () => {
    const host = createHost({ enabled: (entry) => entry.id !== 'alpha' })
    const { module, activate } = fullModule()

    await expect(host.activate(module, manifest())).resolves.toBe(false)
    expect(activate).not.toHaveBeenCalled()
    expect(host.states.value[0]?.status).toBe('disabled')
    expect(host.registry.extensionIds()).toEqual([])
  })

  it('treats a re-activation as a replacement, not a duplicate', async () => {
    const host = createHost()
    await host.activate(fullModule().module, manifest())
    await host.activate(fullModule().module, manifest())

    expect(host.registry.roots()).toHaveLength(1)
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
  })

  /**
   * `requires` used to be enforced by the *external* loader only, so a **built-in** whose
   * capabilities the host lacks activated anyway: it registered nothing and reported through
   * `ctx.notify('warn', …)` — the screenshot extension did exactly that on every boot of an
   * insecure origin (http over a LAN IP), including for users who had disabled it.
   */
  it('marks an extension whose `requires` the host lacks as unsupported and never activates it', async () => {
    const host = createHost({
      platform: { ...platform(), capabilities: { ...platform().capabilities, screenCapture: false } },
    })
    const { module, activate } = fullModule()

    await expect(host.activate(module, manifest({ requires: ['clipboard', 'screenCapture'] }))).resolves.toBe(false)

    expect(activate).not.toHaveBeenCalled()
    expect(host.registry.extensionIds()).toEqual([])
    expect(host.states.value[0]).toMatchObject({ id: 'alpha', status: 'unsupported', error: 'missing screenCapture' })
  })

  it('an explicit toggle cannot bypass a missing capability', async () => {
    const host = createHost({
      platform: { ...platform(), capabilities: { ...platform().capabilities, screenCapture: false } },
    })
    await host.activate(fullModule().module, manifest({ requires: ['screenCapture'] }))

    await host.setEnabled('alpha', true)

    expect(host.states.value[0]?.status).toBe('unsupported')
    expect(host.registry.extensionIds()).toEqual([])
  })

  it('activates normally when every required capability is declared', async () => {
    const host = createHost({
      platform: {
        ...platform(),
        capabilities: { ...platform().capabilities, clipboard: true, screenCapture: true },
      },
    })

    await expect(
      host.activate(fullModule().module, manifest({ requires: ['clipboard', 'screenCapture'] })),
    ).resolves.toBe(true)
    expect(host.states.value[0]?.status).toBe('active')
  })
})

describe('createExtensionHost — the shared modules on the context', () => {
  /**
   * `ui` / `features` on the context are the *shared* module instances a runtime-loaded
   * bundle consumes, so they can only be read once the host attached them to the shared
   * runtime (lazy, ~427 kB of barrels otherwise — see `SharedRuntime`). A built-in
   * extension imports `@broca/ui` / `@broca/features` directly instead, which stays
   * tree-shakeable.
   */
  it('reads ui and features from the shared runtime, not from host options', async () => {
    const host = createHost()
    const { module, context } = fullModule()
    await host.activate(module, manifest())

    // The very instances the globals carry — identity is the whole point.
    expect(context().ui).toBe(ui)
    expect(context().features).toBe(features)
    expect(context().vue).toBe(vue)
  })

  it('built_in_activation_survives_a_runtime_that_is_not_completed_yet', async () => {
    // What the Web entry publishes at first paint: `{ vue }` only.
    const host = createHost({ sharedGlobals: () => ({ vue }) })
    const { module } = fullModule()

    await expect(host.activate(module, manifest())).resolves.toBe(true)
    expect(host.states.value[0]?.status).toBe('active')
  })

  it('reading an uncompleted member fails the extension with the contract text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = createHost({ sharedGlobals: () => ({ vue }) })
    const needsFeatures: ExtensionModule = {
      activate: (context) => {
        // A built-in that reaches for the shared store must not get `undefined`.
        void context.features
      },
    }

    await expect(host.activate(needsFeatures, manifest())).resolves.toBe(false)
    expect(host.states.value[0]?.error).toBe('host runtime globals missing')
    expect(host.registry.extensionIds()).toEqual([])
    warn.mockRestore()
  })
})

describe('createExtensionHost — isolated failures', () => {
  it('activate_throw_is_isolated', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = createHost()
    const boom: ExtensionModule = {
      activate: (context) => {
        // Half-applied contributions must not survive a failed activation.
        context.contributions.root(Probe)
        context.contributions.slot('header-actions', Probe)
        throw new Error('activate exploded')
      },
    }

    await expect(host.activate(boom, manifest())).resolves.toBe(false)

    expect(host.states.value).toEqual([
      { id: 'alpha', status: 'failed', name: 'Alpha', version: '1.0.0', error: 'activate exploded' },
    ])
    expect(host.registry.extensionIds()).toEqual([])
    expect(host.registry.roots()).toEqual([])
    expect(host.registry.contributionsFor('header-actions')).toEqual([])
    expect(warn).toHaveBeenCalledWith('[broca-extension] alpha failed: activate exploded')

    // The host is still usable: the next extension activates normally.
    await expect(host.activate(fullModule().module, manifest({ id: 'beta', name: 'Beta' }))).resolves.toBe(true)
    expect(host.states.value.map((entry) => entry.status)).toEqual(['failed', 'active'])
    warn.mockRestore()
  })

  it('fails when the shared runtime was never bound', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = createHost({ sharedGlobals: () => undefined })

    await expect(host.activate(fullModule().module, manifest())).resolves.toBe(false)

    expect(host.states.value[0]?.status).toBe('failed')
    expect(host.states.value[0]?.error).toBe('host runtime globals missing')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('host runtime globals missing'))
    expect(host.registry.extensionIds()).toEqual([])
    warn.mockRestore()
  })

  it('fails when the shared runtime carries another Vue instance', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = createHost({
      sharedGlobals: () => ({ ...globals(), vue: { createApp: () => undefined } as unknown as typeof vue }),
    })

    await expect(host.activate(fullModule().module, manifest())).resolves.toBe(false)
    expect(host.states.value[0]?.error).toBe('vue instance mismatch')
    expect(host.registry.extensionIds()).toEqual([])
    warn.mockRestore()
  })
})

describe('createExtensionHost — deactivation', () => {
  it('setEnabled(false) releases every contribution and calls deactivate', async () => {
    const host = createHost()
    const { module, deactivate } = fullModule()
    await host.activate(module, manifest())

    await host.setEnabled('alpha', false)

    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(host.registry.extensionIds()).toEqual([])
    expect(host.registry.roots()).toEqual([])
    expect(host.registry.contributionsFor('dialogs')).toEqual([])
    expect(host.registry.screenFor('files')).toBeUndefined()
    expect(host.registry.chatActionFor('search')).toBeUndefined()
    expect(host.states.value[0]?.status).toBe('disabled')
  })

  it('setEnabled(true) reactivates the recorded module', async () => {
    const host = createHost()
    const { module, activate } = fullModule()
    await host.activate(module, manifest())
    await host.setEnabled('alpha', false)
    await host.setEnabled('alpha', true)

    expect(activate).toHaveBeenCalledTimes(2)
    expect(host.states.value[0]?.status).toBe('active')
    expect(host.registry.roots()).toHaveLength(1)
  })

  it('ignores deactivate() errors and still releases the contributions', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = createHost()
    const module: ExtensionModule = {
      activate: (context) => {
        context.contributions.root(Probe)
      },
      deactivate: () => {
        throw new Error('cleanup exploded')
      },
    }
    await host.activate(module, manifest())

    await expect(host.setEnabled('alpha', false)).resolves.toBeUndefined()

    expect(host.registry.roots()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup exploded'))
    warn.mockRestore()
  })

  it('runs onDispose callbacks when the extension is disabled', async () => {
    const host = createHost()
    const cleanup = vi.fn()
    await host.activate(fullModule().module, manifest())
    // A second extension registering an imperative cleanup through the context.
    const module: ExtensionModule = {
      activate: (context) => {
        context.onDispose(cleanup)
      },
    }
    await host.activate(module, manifest({ id: 'beta', name: 'Beta' }))

    await host.setEnabled('beta', false)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('disposeAll clears contributions, states and recorded modules', async () => {
    const host = createHost()
    const first = fullModule()
    const second = fullModule()
    await host.activate(first.module, manifest())
    await host.activate(second.module, manifest({ id: 'beta', name: 'Beta' }))

    host.disposeAll()

    expect(host.states.value).toEqual([])
    expect(host.registry.extensionIds()).toEqual([])
    expect(first.deactivate).toHaveBeenCalledTimes(1)
    expect(second.deactivate).toHaveBeenCalledTimes(1)
    // Nothing recorded anymore: a late toggle cannot resurrect the extension.
    await host.setEnabled('alpha', true)
    expect(host.registry.extensionIds()).toEqual([])
  })
})

describe('createExtensionHost — contribution adapters', () => {
  it('makes screen() a no-op on a host without screens', async () => {
    const host = createHost({ screenHost: false })
    let disposable: { dispose: () => void } | undefined
    const module: ExtensionModule = {
      activate: (context) => {
        expect(() => {
          disposable = context.contributions.screen('files', Probe)
        }).not.toThrow()
        disposable?.dispose()
        disposable?.dispose()
      },
    }

    await expect(host.activate(module, manifest())).resolves.toBe(true)
    expect(disposable).toBeDefined()
    expect(host.registry.screenFor('files')).toBeUndefined()
  })

  it('overrides a component token and restores the previous implementation on release', async () => {
    const host = createHost()
    const previous = defineComponent({ name: 'Previous', setup: () => () => h('span', 'previous') })
    host.componentRegistry.register('DiffViewer', previous)

    const module: ExtensionModule = {
      activate: (context) => {
        context.contributions.component('DiffViewer', Probe)
      },
    }
    await host.activate(module, manifest())
    expect(host.componentRegistry.get('DiffViewer')).toBe(Probe)

    await host.setEnabled('alpha', false)
    // The override it shadowed comes back — not "a default", the previous override.
    expect(host.componentRegistry.get('DiffViewer')).toBe(previous)

    host.componentRegistry.unregister('DiffViewer')
    const fresh = createHost()
    await fresh.activate(module, manifest())
    expect(fresh.componentRegistry.get('DiffViewer')).toBe(Probe)
    await fresh.setEnabled('alpha', false)
    expect(fresh.componentRegistry.get('DiffViewer')).toBeUndefined()
  })

  it('registers a theme and unregisters it on release', async () => {
    const host = createHost()
    const theme = {
      id: 'host-test-theme',
      label: 'Host test theme',
      css: ":root[data-broca-theme='host-test-theme'] { --broca-color-primary: #010203; }",
      colorScheme: 'dark' as const,
    }
    const module: ExtensionModule = {
      activate: (context) => {
        context.contributions.theme(theme)
      },
    }

    await host.activate(module, manifest())
    expect(ui.listThemes().map((entry) => entry.id)).toContain('host-test-theme')

    await host.setEnabled('alpha', false)
    expect(ui.listThemes().map((entry) => entry.id)).not.toContain('host-test-theme')
  })

  it('exposes the shared component registry to the plugin (same instance, not a copy)', async () => {
    const host = createHost()
    expect(host.componentRegistry).toBeInstanceOf(ui.ComponentRegistry)
    expect(host.componentRegistry.get('DiffViewer')).toBeUndefined()
  })
})
