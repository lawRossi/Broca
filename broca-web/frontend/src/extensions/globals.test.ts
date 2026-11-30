/**
 * Web host — the two-phase shared extension runtime.
 *
 * Regression under test: the entry used to publish
 * `bindSharedGlobals({ vue, ui, features, protocol })` with `import * as ui/features/protocol`.
 * A namespace object that escapes into `window` cannot be tree-shaken, so every barrel
 * export became part of the initial chunk: measured 174 kB → 601 kB (2.3×) on the Web
 * entry, i.e. a first-paint regression that no behavioural test noticed. The three
 * namespaces are now attached by `completeSharedRuntime()` on demand — the only consumer
 * is a *runtime-loaded* extension bundle — while `vue` stays synchronous so
 * `ExtensionHost.activate()` keeps a meaningful double-instance check.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import * as features from '@broca/features'
import {
  bindSharedGlobals,
  completeSharedRuntime,
  ensureSharedGlobals,
  hasSharedGlobals,
  sharedRuntimeIsComplete,
} from './globals'

afterEach(() => {
  // Host-level state; without the reset the next case would see a completed runtime.
  delete window.__brocaExtensionGlobals
})

describe('Web shared extension runtime', () => {
  it('binds vue only at first paint, then completes the same object on demand', async () => {
    bindSharedGlobals({ vue })

    expect(hasSharedGlobals()).toBe(true)
    // What a built-in extension needs is there immediately…
    expect(window.__brocaExtensionGlobals?.vue).toBe(vue)
    // …the barrels are not, so they cannot be part of the initial chunk.
    expect(sharedRuntimeIsComplete()).toBe(false)
    const bound = window.__brocaExtensionGlobals

    await completeSharedRuntime()

    // Same object: an extension that is already live must keep the runtime it captured.
    expect(window.__brocaExtensionGlobals).toBe(bound)
    expect(sharedRuntimeIsComplete()).toBe(true)
    // Identity with the host's own instances — a second copy would break reactivity.
    expect(bound?.ui).toBe(ui)
    expect(bound?.features).toBe(features)
    expect(bound?.protocol).toBe(protocol)
    expect(bound?.vue).toBe(vue)
  })

  it('completion is idempotent (one fetch, one runtime)', async () => {
    bindSharedGlobals({ vue })
    const [first, second] = await Promise.all([completeSharedRuntime(), completeSharedRuntime()])

    expect(second).toBe(first)
    expect(sharedRuntimeIsComplete()).toBe(true)
  })

  it('the first binding wins (a second entry point cannot swap the Vue instance)', () => {
    const first = bindSharedGlobals({ vue })
    // A hot reload / a second entry point on the same page: same object, same Vue.
    const second = bindSharedGlobals({ vue: { ...vue } as typeof vue })

    expect(second).toBe(first)
    expect(window.__brocaExtensionGlobals).toBe(first)
    // Reference equality is the whole point — a copy would break reactivity silently.
    expect(window.__brocaExtensionGlobals?.vue).toBe(vue)
  })

  it('reading the runtime before it was bound fails loudly', () => {
    // Skipping this check would make `ExtensionHost.activate()`'s double-instance guard
    // vacuous, which is the worst outcome: components render once and never update.
    expect(() => ensureSharedGlobals()).toThrow('host runtime globals missing')
  })
})
