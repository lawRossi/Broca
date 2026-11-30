/**
 * Task 1.3 — the Web host's shared extension runtime.
 *
 * All semantics (symbol name, shape, idempotency, error text) live in
 * `@broca/features`'s `extensions/globals.ts`; this file only binds them to `window`.
 * Keeping the DOM reference here — and only here — is what lets the shared kernel stay
 * platform-neutral, and keeping the implementation *out* of here is what stops the two
 * hosts from drifting apart (they did, once: a `hasSharedGlobals` helper appeared in
 * the VS Code copy only).
 */
import {
  bindSharedGlobals as bindToTarget,
  completeSharedGlobals as completeOnTarget,
  ensureSharedGlobals as ensureOnTarget,
  hasCompleteSharedGlobals,
  hasSharedGlobals as hasOnTarget,
  type ExtensionRuntimeGlobals,
  type SharedRuntime,
} from '@broca/features'

// `Window.__brocaExtensionGlobals` / `Window.__brocaExtensionHost` are declared once, in
// `./extension-globals.d.ts` (Task 5.1) — never re-declare them here.
// (Named `extension-globals.d.ts`, not `globals.d.ts`: TypeScript drops a `.d.ts` that
// shares a basename with an existing `.ts`, and the collision made the declarations
// invisible to the whole program.)

/** Publish the shared runtime; the first binding wins (idempotent). */
export function bindSharedGlobals(globals: SharedRuntime): SharedRuntime {
  return bindToTarget(window, globals)
}

/** Current shared runtime; throws `host runtime globals missing` when unbound. */
export function ensureSharedGlobals(): SharedRuntime {
  return ensureOnTarget(window)
}

/** True when the shared runtime is already published. */
export function hasSharedGlobals(): boolean {
  return hasOnTarget(window)
}

/** The module namespaces, as a runtime-loaded extension bundle consumes them. */
type RuntimeModules = Pick<ExtensionRuntimeGlobals, 'ui' | 'features' | 'protocol'>

/**
 * Attach `@broca/ui` / `@broca/features` / `@broca/protocol` to the shared runtime.
 *
 * **Dynamic on purpose.** Those three are barrels; putting their namespace objects on
 * `window` keeps every export alive and stops the bundler from tree-shaking them, which
 * measured as ~427 kB on the Web initial chunk (174 kB → 601 kB) — a first-paint
 * regression that only `scripts/frontend/__tests__/bundle-budget.test.mjs` catches. Their
 * only consumer is a runtime-loaded extension bundle, so they are fetched at the moment
 * the first such bundle is about to be injected (the loader awaits this), and never for a
 * page with no external extensions installed.
 *
 * Deliberately *not* memoised: the module registry already dedupes `import()` (one fetch,
 * one instance) and `completeSharedGlobals` never overwrites, so concurrent calls are
 * safe — and a memo would go stale if the binding were ever replaced. A failed fetch
 * therefore stays retryable instead of permanently disabling an installed extension.
 */
export async function completeSharedRuntime(): Promise<SharedRuntime> {
  // Throws `host runtime globals missing`: completing before the host entry published
  // the runtime would create a second runtime that nobody asserts against.
  const globals = ensureSharedGlobals()
  if (hasCompleteSharedGlobals(globals)) return globals
  const [ui, features, protocol] = await Promise.all([
    import('@broca/ui'),
    import('@broca/features'),
    import('@broca/protocol'),
  ])
  return completeOnTarget(window, { ui, features, protocol } satisfies RuntimeModules)
}

/** True once `ui` / `features` / `protocol` are attached (i.e. a bundle may load). */
export function sharedRuntimeIsComplete(): boolean {
  const globals = window.__brocaExtensionGlobals
  return Boolean(globals && hasCompleteSharedGlobals(globals))
}
