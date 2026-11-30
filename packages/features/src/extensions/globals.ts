/**
 * Task 1.3 — the single source of truth for the shared extension runtime.
 *
 * A runtime-injected (IIFE) extension bundle has no import graph of its own, so it
 * consumes the host modules through exactly one global. That means the *name* of the
 * global, the *shape* of its payload, the idempotency rule and the failure text are a
 * contract between the host and every extension bundle. Those live here, once.
 *
 * This module is deliberately pure: it never touches `window`. Each host passes the
 * object it wants to publish to (in practice `window`), which keeps the DOM reference
 * in the app layer — the extension kernel stays runnable under plain Node, and two
 * hosts cannot drift into "one writes A, the other asserts B" (the failure mode this
 * whole file exists to prevent).
 */
import type { ExtensionRuntimeGlobals, SharedRuntime } from './host'

/** Re-exported so this module is self-contained for hosts and extension bundles. */
export type { ExtensionRuntimeGlobals, SharedRuntime }

/** The one global symbol shared with extension bundles. Never write it elsewhere. */
export const EXTENSION_GLOBALS_KEY = '__brocaExtensionGlobals' as const

/**
 * Host-supplied container for the shared runtime.
 *
 * Structurally satisfied by `window`, so a host writes `bindSharedGlobals(window, …)`
 * without casting and without this package importing any DOM lib type.
 */
export interface ExtensionGlobalsTarget {
  __brocaExtensionGlobals?: SharedRuntime
}

/**
 * Publish the shared runtime and return the globals actually in effect.
 *
 * Idempotent by design: the **first** binding wins. A second call (a hot reload of
 * `main.ts`, a second entry point on the same page) must not swap the Vue instance out
 * from under extensions that are already live — that would silently break reactivity
 * across the boundary.
 *
 * The payload may be **partial** (`{ vue }`): the module namespaces a runtime-loaded
 * bundle needs are attached by `completeSharedGlobals()` when such a bundle is actually
 * loaded. See `SharedRuntime`.
 */
export function bindSharedGlobals(target: ExtensionGlobalsTarget, globals: SharedRuntime): SharedRuntime {
  target.__brocaExtensionGlobals ??= globals
  return target.__brocaExtensionGlobals
}

/**
 * Attach the module namespaces (`ui` / `features` / `protocol`) to the already-published
 * runtime, and return it.
 *
 * Never replaces a member that is already there: two live extensions must not end up
 * holding two different instances of `@broca/ui`. Never replaces `vue` at all — that is
 * the double-instance guard `ExtensionHost.activate()` checks.
 *
 * Throws `host runtime globals missing` when nothing was bound yet (a completer running
 * before its host entry would otherwise create a *second* runtime nobody asserts).
 */
export function completeSharedGlobals(
  target: ExtensionGlobalsTarget,
  modules: Partial<Pick<ExtensionRuntimeGlobals, 'ui' | 'features' | 'protocol'>>,
): SharedRuntime {
  const globals = ensureSharedGlobals(target)
  for (const key of ['ui', 'features', 'protocol'] as const) {
    const value = modules[key]
    if (value && !globals[key]) Object.assign(globals, { [key]: value })
  }
  return globals
}

/**
 * True once every member is attached, i.e. a runtime-loaded extension bundle can be
 * injected. Hosts use this (not a bare `Boolean(globals)`) so "bound" and "usable by a
 * bundle" cannot drift apart.
 */
export function hasCompleteSharedGlobals(globals: SharedRuntime): globals is ExtensionRuntimeGlobals {
  return Boolean(globals.ui && globals.features && globals.protocol)
}

/**
 * The shared runtime the host published.
 *
 * Throws when nothing was bound: silently skipping the check would make the
 * double-Vue-instance guard vacuous, which is the worst possible outcome (components
 * would render once and then stop updating, with no error anywhere).
 */
export function ensureSharedGlobals(target: ExtensionGlobalsTarget): SharedRuntime {
  const globals = target.__brocaExtensionGlobals
  if (!globals) throw new Error('host runtime globals missing')
  return globals
}

/** True when the host already published the shared runtime (used by the runtime loader). */
export function hasSharedGlobals(target: ExtensionGlobalsTarget): boolean {
  return Boolean(target.__brocaExtensionGlobals)
}
