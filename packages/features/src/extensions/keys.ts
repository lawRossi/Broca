/**
 * Task 1.2 — injection keys for the extension surface.
 *
 * `Symbol.for(...)` mirrors the existing `BrocaFeedbackKey`: a runtime-loaded
 * extension bundle gets the very same symbol because it is registered in the global
 * symbol registry, so contributions injected by the host are visible to an external
 * bundle as long as both share one Vue instance (see the shared-globals contract).
 */
import { inject, type InjectionKey } from 'vue'
import type { ExtensionHost } from './host'
import type { ExtensionRegistry } from './registry'

export const BrocaExtensionsKey: InjectionKey<ExtensionRegistry> = Symbol.for('broca.extensions')

/**
 * The host itself (Task 5.2), so a screen can ask "is it on?" and turn it off.
 *
 * `BrocaExtensionsKey` only carries the *registry* (contributions); a settings panel also
 * needs `states` / `setEnabled`, which live on the host. Injected as the host object (not
 * a new store) so both hosts hand out the very instance they activated extensions with.
 */
export const BrocaExtensionHostKey: InjectionKey<ExtensionHost> = Symbol.for('broca.extensionHost')

/**
 * Alias key for chat actions. The registry itself is the handler table, so both
 * keys carry the same object — `ChatWorkspace`/`useChatShell` inject this one.
 */
export const BrocaChatActionsKey: InjectionKey<ExtensionRegistry> = Symbol.for('broca.chatActions')

/**
 * Registry injected by `createBrocaPlugin({ extensions })`.
 *
 * Throws when missing: a screen that silently renders nothing (or a dialog that
 * never opens) is much harder to diagnose than an explicit wiring error.
 */
export function useExtensionRegistry(): ExtensionRegistry {
  const registry = inject(BrocaExtensionsKey, null)
  if (!registry) {
    throw new Error('[broca/features] extension registry not provided; install createBrocaPlugin({ extensions }) first')
  }
  return registry
}

/** Registry or `null` — for components that must render nothing when no host is present. */
export function useExtensionRegistryOrNull(): ExtensionRegistry | null {
  return inject(BrocaExtensionsKey, null)
}

/** The extension host, or `null` — for screens that must degrade when no host is installed. */
export function useExtensionHostOrNull(): ExtensionHost | null {
  return inject(BrocaExtensionHostKey, null)
}
