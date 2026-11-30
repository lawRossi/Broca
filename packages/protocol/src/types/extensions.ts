// Canonical extension-management types (Phase 2 / Task 2.2).
//
// Mirrors the backend `GET /api/extensions` and `PUT /api/extensions/{id}`
// payloads (`broca-web/backend/app/api/extensions.py`). Types only — the
// management surface is plain REST on both hosts, so nothing here may touch a
// platform API or the extension runtime.

/** How the host obtains an extension's code. */
export type ExtensionLoadingMode = 'builtin' | 'external'

/**
 * One row of the extension management list: what the backend discovered from
 * `extensions/<id>/extension.json` merged with the persisted enable/disable
 * overrides from `extensions.json`.
 */
export interface ExtensionSummary {
  /** Directory name; identical to `extension.json` `id`. */
  readonly id: string
  readonly name: string
  readonly version: string
  readonly loading: ExtensionLoadingMode
  /** Hosts the extension supports (`web` / `vscode`). */
  readonly hosts: readonly string[]
  readonly description: string
  /** Persisted override, defaulting to `true` when never toggled. */
  readonly enabled: boolean
  /** Why the extension failed to load; `null` when it loaded (or is disabled). */
  readonly error: string | null
  /** Whether `extension.json` declares a `backend.entry` that exists on disk. */
  readonly has_backend: boolean
}

export interface ExtensionListResponse {
  readonly extensions: readonly ExtensionSummary[]
}

/** Body of `PUT /extensions/{extensionId}`. */
export interface ExtensionToggleRequest {
  readonly enabled: boolean
}

/** Response of `PUT /extensions/{extensionId}`. */
export interface ExtensionToggleResult {
  readonly id: string
  readonly enabled: boolean
  /** Routers are assembled at startup, so a toggle only takes effect after a restart. */
  readonly restartRequired: boolean
}
