/**
 * Task 1.3 — the VS Code webview's shared extension runtime.
 *
 * Same symbol and same shape as the Web host, even though the webview has no runtime
 * loader today: built-in extensions are assembled statically, but
 * `createExtensionHost.activate()` still asserts that the shared Vue instance is the one
 * the host uses. Without the binding that assertion would always fail here (or, worse,
 * be silently skipped).
 *
 * All semantics live in `@broca/features`'s `extensions/globals.ts`; this file only
 * binds them to `window`. Do not re-implement anything here — a second copy is exactly
 * how the two hosts drifted apart before.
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

declare global {
  interface Window {
    __brocaExtensionGlobals?: SharedRuntime
  }
}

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
 * Lazy for the same reason as the Web host (`broca-web/frontend/src/extensions/globals.ts`):
 * the three barrels are only needed by a runtime-loaded bundle. The webview has no such
 * loader yet, so on VS Code this resolves only if/when one is added — until then it costs
 * chunks that are never fetched.
 *
 * Not memoised: `import()` is deduped by the module registry and `completeSharedGlobals`
 * never overwrites, so concurrent calls are safe and a failure stays retryable.
 */
export async function completeSharedRuntime(): Promise<SharedRuntime> {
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
