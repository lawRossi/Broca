/**
 * Task 1.3 — extension host assembly.
 *
 * The host is the only object that owns the *activation lifecycle*: it builds the
 * `ExtensionContext` handed to `activate()`, tracks per-extension state, and makes
 * deactivation a complete release (contributions + component tokens + themes).
 *
 * Two rules are load-bearing:
 * 1. **One runtime** — `activate()` refuses to run unless the shared globals were
 *    bound by the host entry (`sharedGlobals`) and carry the *same* Vue instance the
 *    host uses. A second Vue copy would silently break reactivity across the
 *    extension boundary, so a mismatch is a hard failure instead of a warning.
 * 2. **Failures are contained** — every error (globals mismatch, `activate()` throw)
 *    is caught, the extension's contributions are released, its state becomes
 *    `failed`, and the caller gets `false`. One broken extension never takes down the
 *    host or the other extensions.
 *
 * This module never touches a browser global: the shared-globals lookup is an injected
 * resolver, so `packages/features` stays DOM-free and each host entry owns its own
 * binding of the `__brocaExtensionGlobals` symbol.
 */
import { ref, type Ref } from 'vue'
import type { Component } from 'vue'
import type { CapabilityName, ComponentRegistry, ComponentToken, SlotName, ThemeDefinition } from '@broca/ui'
import type { Message, PlatformContext } from '@broca/protocol'
import type { NavigationPort } from '../navigation'
import type {
  ContributionOptions,
  ExtensionContext,
  ExtensionContributions,
  ExtensionDisposable,
  ExtensionHostKind,
  ExtensionManifest,
  ExtensionModule,
  ExtensionNotify,
  ScreenContributionOptions,
} from './contract'
import { createExtensionRegistry, type ExtensionRegistry } from './registry'

/**
 * The one shared runtime symbol a host binds and an extension bundle consumes under the
 * name `__brocaExtensionGlobals`: `{ vue, ui, features, protocol }`.
 *
 * Declared here (not in the apps) so both hosts and the runtime loader speak the
 * same shape; only the *lookup* is host-specific.
 */
export interface ExtensionRuntimeGlobals {
  readonly vue: typeof import('vue')
  readonly ui: typeof import('@broca/ui')
  readonly features: typeof import('@broca/features')
  readonly protocol: typeof import('@broca/protocol')
}

/**
 * The shared runtime as it exists at **first paint**: `vue` is bound synchronously (the
 * `activate()` instance check has to be meaningful before the first extension runs),
 * while the three module namespaces are attached later by `completeSharedGlobals()` —
 * see `bindSharedGlobals` / `completeSharedGlobals` in `./globals`.
 *
 * Why the split is load-bearing: `@broca/ui`, `@broca/features` and `@broca/protocol` are
 * **barrels**, and handing a namespace object to something that escapes (a `window`
 * global, a context handed to user code) keeps *every* export alive — tree-shaking stops
 * at the escape point. Bound statically on the Web entry they added ~427 kB to the
 * initial chunk (174 kB → 601 kB, i.e. a 2.3× first-paint regression that no unit test
 * notices, only `scripts/frontend/__tests__/bundle-budget.test.mjs`). The only consumer
 * of these three members is a **runtime-loaded** extension bundle, and the loader completes
 * the runtime *before* it injects that bundle's script — so no extension ever observes
 * this partial state.
 */
export type SharedRuntime = Pick<ExtensionRuntimeGlobals, 'vue'> & Partial<Omit<ExtensionRuntimeGlobals, 'vue'>>

/**
 * What the extension host itself needs from `@broca/ui`: one class plus the two theme
 * functions behind `contributions.theme()`.
 *
 * Narrow on purpose — the host reads the *named imports* so the rest of the barrel is
 * still tree-shakeable. Passing `import * as ui` here (as the first cut did) threw the
 * whole UI barrel into the initial chunk; see `SharedRuntime`.
 */
export interface ExtensionUiPort {
  readonly ComponentRegistry: typeof import('@broca/ui').ComponentRegistry
  readonly registerTheme: typeof import('@broca/ui').registerTheme
  readonly unregisterTheme: typeof import('@broca/ui').unregisterTheme
}

/** Lifecycle state of one extension. */
export type ExtensionStateStatus = 'active' | 'disabled' | 'unsupported' | 'failed'

export interface ExtensionStateEntry {
  readonly id: string
  readonly status: ExtensionStateStatus
  readonly name?: string
  readonly version?: string
  /** Why it could not run: the failure message (`failed`), or the missing capabilities (`unsupported`). */
  readonly error?: string
}

export interface CreateExtensionHostOptions {
  readonly platform: PlatformContext
  readonly navigation: NavigationPort
  readonly host: ExtensionHostKind
  readonly vue: typeof import('vue')
  /**
   * The `@broca/ui` members the host itself uses (registry + themes). Pass named
   * imports (`{ ComponentRegistry, registerTheme, unregisterTheme }`), never
   * `import * as ui` — see `ExtensionUiPort`.
   */
  readonly ui: ExtensionUiPort
  readonly registry?: ExtensionRegistry
  /** Only the Web host passes `true`; otherwise `contributions.screen()` is a no-op. */
  readonly screenHost?: boolean
  /** Initial enable policy; defaults to "enabled" (built-in extensions are on). */
  readonly enabled?: (manifest: ExtensionManifest) => boolean
  /**
   * Resolver for the shared runtime globals, e.g. a thunk reading the host's
   * `__brocaExtensionGlobals` global (each host passes its own).
   *
   * A resolver (not a value) so the host observes a binding that happens later, and
   * so this package never names a browser global. It may be **partially** bound until
   * the host loads the module namespaces (see `SharedRuntime`) — `ui` / `features` are
   * read through `ExtensionContext` getters, so a missing member only fails the
   * extension that actually asked for it.
   */
  readonly sharedGlobals?: () => SharedRuntime | undefined
  /** Notification sink handed to extensions; defaults to `platform.feedback`. */
  readonly notify?: ExtensionNotify
}

export interface ExtensionHost {
  readonly registry: ExtensionRegistry
  /**
   * Component-token registry the extension host registers into.
   *
   * `createBrocaPlugin` hands this very instance to `createUIPlugin({ registry })`,
   * so `contributions.component()` overrides are visible to `useComponent()` and can
   * be revoked (Task 1.1 added the injection point for exactly this).
   */
  readonly componentRegistry: ComponentRegistry
  activate(module: ExtensionModule, manifest: ExtensionManifest): Promise<boolean>
  deactivate(extensionId: string): Promise<void>
  setEnabled(extensionId: string, enabled: boolean): Promise<void>
  readonly states: Ref<readonly ExtensionStateEntry[]>
  disposeAll(): void
}

/** Error texts are part of the contract (the plan asserts them verbatim). */
const GLOBALS_MISSING = 'host runtime globals missing'
const VUE_MISMATCH = 'vue instance mismatch'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Create the extension host for one app instance. The host owns its registry, so
 * `states` and the injected `BrocaExtensionsKey` always describe the same set of
 * contributions.
 */
export function createExtensionHost(options: CreateExtensionHostOptions): ExtensionHost {
  const registry = options.registry ?? createExtensionRegistry()
  // Built from the host's `ui` module instance — never a second copy of @broca/ui.
  const componentRegistry: ComponentRegistry = new options.ui.ComponentRegistry()
  const states = ref<readonly ExtensionStateEntry[]>([])
  const stateById = new Map<string, ExtensionStateEntry>()
  /** Modules kept after activation so `setEnabled(id, true)` can re-activate them. */
  const activations = new Map<string, { readonly module: ExtensionModule; readonly manifest: ExtensionManifest }>()

  const notify: ExtensionNotify =
    options.notify ??
    ((type, message) => {
      const feedback = options.platform.feedback
      if (type === 'error') feedback.error(message)
      else if (type === 'warn') feedback.warn(message)
      else feedback.info(message)
    })

  function setState(entry: ExtensionStateEntry): void {
    stateById.set(entry.id, entry)
    states.value = [...stateById.values()]
  }

  function dropState(extensionId: string): void {
    if (!stateById.delete(extensionId)) return
    states.value = [...stateById.values()]
  }

  function statusOf(extensionId: string): ExtensionStateStatus | undefined {
    return stateById.get(extensionId)?.status
  }

  /**
   * Contribution surface for one extension: every handle is also a disposer, so
   * `removeExtension` releases component overrides and themes too — not just the
   * registry entries.
   */
  function contributionsFor(extensionId: string): ExtensionContributions {
    const tracked = (handle: ExtensionDisposable): ExtensionDisposable => {
      registry.trackDisposer(extensionId, () => handle.dispose())
      return handle
    }
    return {
      root(component: Component, contributionOptions?: ContributionOptions): ExtensionDisposable {
        return tracked(registry.addRoot(extensionId, component, contributionOptions))
      },
      slot(name: SlotName, component: Component, contributionOptions?: ContributionOptions): ExtensionDisposable {
        return tracked(registry.addSlot(extensionId, name, component, contributionOptions))
      },
      screen(name: string, component: Component, screenOptions?: ScreenContributionOptions): ExtensionDisposable {
        // No screen surface on this host (VS Code): accept and ignore, never throw.
        if (options.screenHost !== true) return { dispose() {} }
        return tracked(registry.addScreen(extensionId, name, component, screenOptions))
      },
      chatAction(name: string, handler: (message: Message) => void): ExtensionDisposable {
        return tracked(registry.addChatAction(extensionId, name, handler))
      },
      component(token: ComponentToken, implementation: Component): ExtensionDisposable {
        const previous = componentRegistry.get(token)
        componentRegistry.register(token, implementation)
        return tracked({
          dispose() {
            // Restore the previous override when there was one, else become a default again.
            if (previous) componentRegistry.register(token, previous)
            else componentRegistry.unregister(token)
          },
        })
      },
      theme(definition: ThemeDefinition): ExtensionDisposable {
        options.ui.registerTheme(definition)
        return tracked({
          dispose() {
            options.ui.unregisterTheme(definition.id)
          },
        })
      },
    }
  }

  /**
   * The context handed to `activate()`.
   *
   * `ui` / `features` are **getters** over the shared runtime instead of values: they
   * are the same module instances a runtime-loaded bundle consumes, and they are only
   * attached once the host actually loads such a bundle. Reading them before that is a
   * host bug (a built-in extension must import `@broca/ui` / `@broca/features` directly,
   * which is tree-shakeable), so it fails with the contract's own error text instead of
   * silently handing out `undefined`.
   */
  function contextFor(manifest: ExtensionManifest, shared: SharedRuntime): ExtensionContext {
    const member = <K extends 'ui' | 'features'>(key: K): ExtensionRuntimeGlobals[K] => {
      const value = shared[key]
      if (!value) throw new Error(GLOBALS_MISSING)
      return value as ExtensionRuntimeGlobals[K]
    }
    return {
      manifest,
      extensionId: manifest.id,
      host: options.host,
      vue: options.vue,
      get ui() {
        return member('ui')
      },
      get features() {
        return member('features')
      },
      platform: options.platform,
      navigation: options.navigation,
      contributions: contributionsFor(manifest.id),
      notify,
      onDispose(fn: () => void): void {
        registry.trackDisposer(manifest.id, fn)
      },
    }
  }

  /** Assert the shared runtime before any extension code runs. */
  function assertSharedRuntime(): SharedRuntime {
    const globals = options.sharedGlobals?.()
    if (!globals) throw new Error(GLOBALS_MISSING)
    if (globals.vue !== options.vue) throw new Error(VUE_MISMATCH)
    return globals
  }

  /** Capability names the manifest requires that this host does not declare. */
  function missingCapabilities(manifest: ExtensionManifest): readonly CapabilityName[] {
    const flags = options.platform.capabilities as Partial<Record<CapabilityName, boolean>>
    return (manifest.requires ?? []).filter((name) => flags[name] !== true)
  }

  async function runActivate(
    entry: { readonly module: ExtensionModule; readonly manifest: ExtensionManifest },
    respectPolicy: boolean,
  ): Promise<boolean> {
    const { module, manifest } = entry
    const extensionId = manifest.id
    /*
     * `requires` is a **hard** fact (the host has no such API), unlike the `enabled` policy
     * below (a preference). So it is checked first and cannot be bypassed by an explicit
     * toggle: activating an extension that will contribute nothing is exactly the bug this
     * avoids — the screenshot extension used to activate on every boot, register nothing and
     * `ctx.notify('warn', …)`, i.e. a toast on every reload on an insecure origin.
     *
     * The status is `unsupported` (not `failed`) so 设置 → 扩展 shows 「不适用」 + reason while
     * the switch keeps expressing the user's own preference.
     */
    const missing = missingCapabilities(manifest)
    if (missing.length > 0) {
      setState({
        id: extensionId,
        status: 'unsupported',
        name: manifest.name,
        version: manifest.version,
        error: `missing ${missing.join(', ')}`,
      })
      return false
    }
    if (respectPolicy && options.enabled?.(manifest) === false) {
      setState({ id: extensionId, status: 'disabled', name: manifest.name, version: manifest.version })
      return false
    }
    try {
      const shared = assertSharedRuntime()
      // Re-activation must not stack duplicates on top of the previous run.
      registry.removeExtension(extensionId)
      await module.activate(contextFor(manifest, shared))
      setState({ id: extensionId, status: 'active', name: manifest.name, version: manifest.version })
      return true
    } catch (error) {
      registry.removeExtension(extensionId)
      const message = errorMessage(error)
      setState({
        id: extensionId,
        status: 'failed',
        name: manifest.name,
        version: manifest.version,
        error: message,
      })
      // Visible in the console as well: a silently failed extension is undebuggable.
      console.warn(`[broca-extension] ${extensionId} failed: ${message}`)
      return false
    }
  }

  async function activate(module: ExtensionModule, manifest: ExtensionManifest): Promise<boolean> {
    const entry = { module, manifest }
    activations.set(manifest.id, entry)
    return await runActivate(entry, true)
  }

  async function deactivate(extensionId: string): Promise<void> {
    const entry = activations.get(extensionId)
    try {
      await entry?.module.deactivate?.()
    } catch (error) {
      // Extension cleanup is best-effort; the release below must still happen.
      console.warn(`[broca-extension] ${extensionId} deactivate failed: ${errorMessage(error)}`)
    }
    registry.removeExtension(extensionId)
    if (statusOf(extensionId) === 'active') {
      const previous = stateById.get(extensionId)
      setState({ ...previous, id: extensionId, status: 'disabled' })
    }
  }

  async function setEnabled(extensionId: string, enabled: boolean): Promise<void> {
    if (enabled) {
      const entry = activations.get(extensionId)
      // No recorded module: nothing to (re)activate — a silently ignored toggle is
      // better than throwing into a settings panel.
      if (!entry) return
      // An explicit user toggle overrides the initial `enabled` policy.
      await runActivate(entry, false)
      return
    }
    await deactivate(extensionId)
    const previous = stateById.get(extensionId)
    if (previous) setState({ ...previous, id: extensionId, status: 'disabled' })
  }

  function disposeAll(): void {
    for (const [extensionId, entry] of [...activations]) {
      try {
        void Promise.resolve(entry.module.deactivate?.()).catch(() => undefined)
      } catch {
        // Ignore: the registry clear below is the authoritative release.
      }
      registry.removeExtension(extensionId)
      dropState(extensionId)
      activations.delete(extensionId)
    }
    registry.clear()
    stateById.clear()
    states.value = []
  }

  return {
    registry,
    componentRegistry,
    activate,
    deactivate,
    setEnabled,
    states,
    disposeAll,
  }
}
