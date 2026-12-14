/**
 * Task 1.2 — extension contract v1 (plan §2). The single source of truth for
 * "what an extension declares" and "what an extension may contribute".
 *
 * Invariants kept here:
 * - Types only plus one constant: this module never touches the host page, the
 *   network or any platform API, so both hosts (Web / VS Code webview) and the
 *   runtime loader can import it (`protocol → ui → features → extensions → app`).
 * - Every contribution returns an {@link ExtensionDisposable}: deactivating an
 *   extension must be able to remove exactly what it added.
 * - No new component token, no new capability flag, no new slot name is declared
 *   here — they all come from `@broca/ui`.
 */
import type { Component } from 'vue'
import type { CapabilityName, ComponentToken, SlotName, ThemeDefinition } from '@broca/ui'
import type { Message, PlatformContext } from '@broca/protocol'
import type { NavigationPort } from '../navigation'

/** Contract version an extension manifest has to declare. */
export const EXTENSION_API_VERSION = 1

/** Host-agnostic notification sink handed to an extension (`platform.feedback` on Web / VS Code). */
export type ExtensionNotify = (type: 'info' | 'warn' | 'error' | 'success', message: string) => void

/**
 * Which host is activating the extension: Web, the VS Code webview, or the TUI
 * (`broca-tui`). Purely a manifest declaration axis — it is not the same type as
 * `Platform` from `@broca/protocol` (transport/port bindings), which TUI does not
 * consume and must not be extended for TUI's sake.
 */
export type ExtensionHostKind = 'web' | 'vscode' | 'tui'

/** Backend half of an extension: a module exporting `router` / `startup` / `shutdown`. */
export interface ExtensionBackendContribution {
  /** Path relative to the extension directory, e.g. `backend/extension.py`. */
  readonly entry: string
  /** Optional mount prefix for the contributed router, e.g. `/session`. Defaults to `''`. */
  readonly prefix?: string
}

/**
 * `extension.json` — the only manifest, shared by both halves of an extension.
 *
 * `id` must equal the extension directory name; `entry` / `style` are relative
 * paths inside that directory (the loader rejects protocol headers and `..`),
 * because an extension is served from its own directory only.
 */
export interface ExtensionManifest {
  /** `^[a-z][a-z0-9-]{1,31}$`, must equal the directory name. */
  readonly id: string
  /** Display name (展示名). */
  readonly name: string
  /** `^\d+\.\d+\.\d+$`. */
  readonly version: string
  /** Must equal {@link EXTENSION_API_VERSION} (checked by the host, not by the parser). */
  readonly apiVersion: number
  /** `builtin` = compiled into the host; `external` = injected at runtime on Web. */
  readonly loading: 'builtin' | 'external'
  /** Required when `loading === 'external'`: `./index.js` (relative, no `..`, no scheme). */
  readonly entry?: string
  /** Optional stylesheet injected by the loader: `./index.css`. */
  readonly style?: string
  /** Capability flags the extension relies on; values must come from `@broca/ui` `CAPABILITIES`. */
  readonly requires?: readonly CapabilityName[]
  /** Hosts this extension supports. Defaults to `['web', 'vscode']`. */
  readonly hosts?: readonly ExtensionHostKind[]
  readonly description?: string
  readonly author?: string
  readonly backend?: ExtensionBackendContribution
}

/** Everything an extension registers is revocable; `dispose()` is idempotent. */
export interface ExtensionDisposable {
  dispose(): void
}

/** Identity + ordering of a `root` / `slot` contribution. */
export interface ContributionOptions {
  /** Defaults to the extension id; unique per extension and per contribution kind. */
  readonly id?: string
  /** Ascending render order (stable for ties); defaults to `0`. */
  readonly order?: number
}

/** Identity of a `screen` contribution. */
export interface ScreenContributionOptions {
  /** Defaults to the extension id. */
  readonly id?: string
}

/**
 * Frontend contribution points: every one is revocable, so deactivating an
 * extension makes its UI disappear completely.
 */
export interface ExtensionContributions {
  /** Global mount without a layout position (overlays, toasts). */
  root(component: Component, options?: ContributionOptions): ExtensionDisposable
  /** Named slot, e.g. `'header-actions'` / `'dialogs'` / `` `tool-${string}` ``. */
  slot(name: SlotName, component: Component, options?: ContributionOptions): ExtensionDisposable
  /**
   * Whole screen (Web only; a host without screens accepts it as a no-op).
   * The host binds `<ExtensionScreen :scope="..." />` onto the contribution, so the
   * component declares those keys as its own props.
   */
  screen(name: string, component: Component, options?: ScreenContributionOptions): ExtensionDisposable
  /** Takes over a chat message action (e.g. `'search'`) — the header 🔍 dispatches here. */
  chatAction(name: string, handler: (message: Message) => void): ExtensionDisposable
  /** Overrides a `@broca/ui` component token; disposing restores the previous implementation. */
  component(token: ComponentToken, implementation: Component): ExtensionDisposable
  /** Registers a theme; disposing unregisters it (falling back to `light` when in use). */
  theme(definition: ThemeDefinition): ExtensionDisposable
}

/**
 * What `activate(context)` receives. Everything the extension needs comes from
 * the host: one Vue instance, one `@broca/ui`, one `@broca/features`, plus the
 * contribution handle. No global is read by the extension itself.
 */
export interface ExtensionContext {
  readonly manifest: ExtensionManifest
  readonly extensionId: string
  readonly host: ExtensionHostKind
  readonly vue: typeof import('vue')
  readonly ui: typeof import('@broca/ui')
  readonly features: typeof import('@broca/features')
  readonly platform: PlatformContext
  readonly navigation: NavigationPort
  readonly contributions: ExtensionContributions
  readonly notify: ExtensionNotify
  /** Registered cleanup callback, run (LIFO) when the extension is removed. */
  onDispose(fn: () => void): void
}

/** Default export shape of `extensions/<id>/src/frontend/index.ts`. */
export interface ExtensionModule {
  activate(context: ExtensionContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}
