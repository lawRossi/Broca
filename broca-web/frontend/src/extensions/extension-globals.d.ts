/**
 * Task 5.1 — the two window symbols the extension platform shares with extension code.
 *
 * Declared **here and only here**, and deliberately only these two names. Earlier drafts
 * of the plan published the Vue namespace and each barrel as *separate* globals (a bare
 * `Vue`, plus one name per package); none of those names exists anywhere in the codebase,
 * and a second spelling of the shared runtime is exactly how two hosts drift into "one
 * writes A, the other asserts B". `docs/extensions-development.md` documents this file.
 *
 * The invariant is grep-able: no source or doc file outside this one mentions such a
 * global (a second spelling would be a bug, not a convenience).
 *
 * Both symbols are optional: a page with no external extension never sees either one, and
 * code that reads them must handle "not there yet" (that is what `hasSharedGlobals()` and
 * the loader's handshake reset are for).
 */
import type { ExtensionModule, SharedRuntime } from '@broca/features'

declare global {
  interface Window {
    /** The one shared runtime: `{ vue, ui, features, protocol }` (see `./globals`). */
    __brocaExtensionGlobals?: SharedRuntime
    /**
     * Load-time handshake installed by the runtime loader before it injects a bundle.
     *
     * An IIFE bundle has no import graph, so this is the only way it can hand its
     * `ExtensionModule` back to the host. `register()` is single-shot per injection and
     * rejects an id that does not match the manifest the loader injected for.
     */
    __brocaExtensionHost?: {
      register(extensionId: string, module: ExtensionModule): void
    }
  }
}

export {}
