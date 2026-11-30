/**
 * Task 1.3 — the shared extension runtime contract.
 *
 * Why this file exists: the binder used to be **duplicated** in each host
 * (`broca-web/frontend/src/extensions/globals.ts` and the VS Code webview's copy).
 * Within one milestone the two copies had already drifted (a `hasSharedGlobals` helper
 * appeared in only one of them), which is exactly the failure the shared-symbol rule is
 * meant to prevent: an extension bundle written against host A silently breaks on host B.
 * The implementation therefore lives here, once, as pure functions over an injected
 * target — and these cases pin the parts that are a contract.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  EXTENSION_GLOBALS_KEY,
  bindSharedGlobals,
  completeSharedGlobals,
  ensureSharedGlobals,
  hasCompleteSharedGlobals,
  hasSharedGlobals,
  type ExtensionGlobalsTarget,
  type ExtensionRuntimeGlobals,
  type SharedRuntime,
} from './globals'

/** Stand-in for `window`; the module under test must never reach for a real global. */
type Target = ExtensionGlobalsTarget

const globalsOf = (label: string): ExtensionRuntimeGlobals =>
  ({
    vue: { label },
    ui: { label },
    features: { label },
    protocol: { label },
  }) as unknown as ExtensionRuntimeGlobals

describe('shared extension runtime contract', () => {
  let target: Target

  beforeEach(() => {
    target = {}
  })

  it('exports_the_one_symbol_name_extension_bundles_read', () => {
    // A bundle hard-codes this string; changing it here must be a conscious, reviewed act.
    expect(EXTENSION_GLOBALS_KEY).toBe('__brocaExtensionGlobals')
  })

  it('bind_returns_the_globals_in_effect_and_publishes_them', () => {
    const globals = globalsOf('host')
    const published = bindSharedGlobals(target, globals)
    expect(published).toBe(globals)
    expect(ensureSharedGlobals(target)).toBe(globals)
    expect(hasSharedGlobals(target)).toBe(true)
  })

  it('bind_is_idempotent_so_a_reload_cannot_swap_the_live_instance', () => {
    const first = globalsOf('first')
    const second = globalsOf('second')
    bindSharedGlobals(target, first)
    const afterSecondCall = bindSharedGlobals(target, second)
    expect(afterSecondCall).toBe(first)
    expect(target.__brocaExtensionGlobals).toBe(first)
  })

  it('ensure_throws_host_runtime_globals_missing_when_unbound', () => {
    expect(() => ensureSharedGlobals(target)).toThrow('host runtime globals missing')
    expect(hasSharedGlobals(target)).toBe(false)
  })

  it('has_reflects_only_what_was_bound', () => {
    expect(hasSharedGlobals(target)).toBe(false)
    bindSharedGlobals(target, globalsOf('host'))
    expect(hasSharedGlobals(target)).toBe(true)
  })

  it('a_null_like_binding_does_not_count_as_bound', () => {
    // `??=` treats null as "unset", so a corrupting write cannot masquerade as a binding.
    target.__brocaExtensionGlobals = undefined
    expect(hasSharedGlobals(target)).toBe(false)
    expect(() => ensureSharedGlobals(target)).toThrow('host runtime globals missing')
  })

  /**
   * The three module namespaces are attached *after* first paint, because their only
   * consumer is a runtime-loaded extension bundle and holding them from the start cost
   * ~427 kB of initial chunk (see `SharedRuntime`).
   */
  describe('lazy completion of the module namespaces', () => {
    // A fresh object per case: completion mutates the bound object **in place** (that is
    // the point), so a shared literal would leak a completed runtime into the next case.
    const vueOnly = (): SharedRuntime => ({ vue: { label: 'vue' } }) as unknown as SharedRuntime

    it('binds_vue_only_and_reports_incomplete', () => {
      // `{ vue }` is what every host entry publishes synchronously.
      const runtime = vueOnly()
      const published = bindSharedGlobals(target, runtime)
      expect(published.vue).toBe(runtime.vue)
      expect(hasSharedGlobals(target)).toBe(true)
      expect(hasCompleteSharedGlobals(published)).toBe(false)
    })

    it('completes_in_place_so_already_live_extensions_keep_the_same_runtime', () => {
      const runtime = vueOnly()
      const published = bindSharedGlobals(target, runtime)
      const ui = { label: 'ui' } as unknown as ExtensionRuntimeGlobals['ui']
      const features = { label: 'features' } as unknown as ExtensionRuntimeGlobals['features']
      const protocol = { label: 'protocol' } as unknown as ExtensionRuntimeGlobals['protocol']

      const completed = completeSharedGlobals(target, { ui, features, protocol })

      // Same object, not a replacement: `activate()`'s instance check reads this one.
      expect(completed).toBe(published)
      expect(ensureSharedGlobals(target)).toBe(published)
      expect(published.vue).toBe(runtime.vue)
      expect(hasCompleteSharedGlobals(published)).toBe(true)
      expect(published.ui).toBe(ui)
      expect(published.features).toBe(features)
      expect(published.protocol).toBe(protocol)
    })

    it('completion_is_idempotent_and_never_replaces_a_loaded_member', () => {
      const published = bindSharedGlobals(target, vueOnly())
      const first = { label: 'first' } as unknown as ExtensionRuntimeGlobals['ui']
      const second = { label: 'second' } as unknown as ExtensionRuntimeGlobals['ui']
      completeSharedGlobals(target, { ui: first })
      completeSharedGlobals(target, { ui: second })

      // Two live extensions must never hold two different `@broca/ui` instances.
      expect(published.ui).toBe(first)
    })

    it('completing_before_binding_throws_instead_of_creating_a_second_runtime', () => {
      expect(() => completeSharedGlobals(target, {})).toThrow('host runtime globals missing')
      expect(hasSharedGlobals(target)).toBe(false)
    })
  })
})
