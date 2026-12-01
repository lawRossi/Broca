import { computed, shallowRef, type Component, type ComputedRef, type ShallowRef } from 'vue'
import { COMPONENT_TOKENS, type ComponentToken } from './tokens.ts'
import { DEFAULT_COMPONENTS } from './defaults.ts'

const warned = new Set<string>()

function isDev(): boolean {
  // Works in browser (Vite injects import.meta.env), Node and VS Code webview.
  const env = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env
  const mode = env?.NODE_ENV
  return mode === undefined || mode !== 'production'
}

export class ComponentRegistry {
  private readonly overrides = new Map<ComponentToken, Component>()
  /**
   * Reactive revision of the override table (bumped on every **effective** change).
   *
   * Why a counter instead of a `shallowRef` of the map: consumers only need "did any
   * token change?", and a counter lets every derived `computed` stay cheap while the
   * map keeps its `Map` semantics (`get`/`has` never allocate).
   */
  private readonly revision = shallowRef(0)

  /**
   * Read-only view of {@link revision} for reactive consumers (`useComponentToken`).
   *
   * Handed out as `Readonly<ShallowRef<number>>` on purpose: a component must be able
   * to *track* the table, never to bump it (that would silently unsubscribe others).
   */
  get version(): Readonly<ShallowRef<number>> {
    return this.revision
  }

  register(token: ComponentToken, implementation: Component): void {
    if (!COMPONENT_TOKENS.includes(token)) {
      throw new Error(`[broca/ui] unsupported component token: ${String(token)}`)
    }
    this.overrides.set(token, implementation)
    this.revision.value += 1
  }

  unregister(token: ComponentToken): void {
    // Only an *effective* removal counts as a change: revoking a token nobody
    // registered must not re-render every component that tracks the table.
    if (this.overrides.delete(token)) this.revision.value += 1
  }

  /** Returns the override or the built-in default; warns once per token in dev. */
  resolve(token: ComponentToken): Component {
    const override = this.overrides.get(token)
    if (override) return override
    if (isDev() && !warned.has(token)) {
      warned.add(token)
      console.warn(`[broca/ui] ${token} has no registered implementation; using default`)
    }
    return DEFAULT_COMPONENTS[token]
  }

  has(token: ComponentToken): boolean {
    return this.overrides.has(token)
  }

  /**
   * Returns the registered override, or `undefined` when nobody registered one.
   *
   * Unlike `resolve`, this never falls back to `DEFAULT_COMPONENTS`: an extension
   * host has to tell "already overridden" from "still the platform default" to
   * snapshot and restore token overrides correctly.
   */
  get(token: ComponentToken): Component | undefined {
    return this.overrides.get(token)
  }
}

export const defaultRegistry = new ComponentRegistry()

/**
 * Reactive `get(token)`: `null` when nobody registered the token, the component otherwise.
 *
 * `useComponent` resolves *and* falls back to `DEFAULT_COMPONENTS`, which is right for
 * "render something no matter what". An extension mount point needs the opposite
 * question — "is a real implementation registered **right now**?" — so that revoking
 * the token (extension disabled at runtime) removes the UI **without a remount**.
 * Hence a separate function returning `null` instead of a placeholder.
 *
 * Name follows the composable convention (`use*`) even though the registry is passed in:
 * it is meant to be called from `setup()` and returns a `computed`.
 */
export function useComponentToken(registry: ComponentRegistry, token: ComponentToken): ComputedRef<Component | null> {
  return computed(() => {
    // Touch the revision first: this is what makes `register`/`unregister` observable.
    void registry.version.value
    return registry.get(token) ?? null
  })
}
