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
  /**
   * Whether `<configs.json 同目录>/extensions/<id>/configs.json` exists on disk
   * (legacy `<id>.json` also counts, until it is migrated on first read).
   *
   * Drives the settings page's "配置" button: an extension with no config file has
   * no button and cannot be given one from the UI. The backend only `stat`s here —
   * listing extensions never creates a file.
   */
  readonly has_config: boolean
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
  /**
   * 恒为 false（后端已支持运行期装卸）；保留字段仅为向前兼容 —— 只在多 worker
   * 部署或老后端时才为 true。
   */
  readonly restartRequired: boolean
  /** 后端是否真的把目标状态装到位；装载失败时 false。 */
  readonly applied?: boolean
  /** 装载失败原因；成功为 null。 */
  readonly error?: string | null
}
/**
 * Response of `GET /extensions/{extensionId}/config`.
 *
 * `content` is the file's **verbatim text**, not a parsed object: the editor must
 * preserve the user's key order / indentation, and the backend only reads and hands
 * it over unchanged.
 */
export interface ExtensionConfigDocument {
  readonly id: string
  /** Absolute path of the file, shown read-only above the editor. */
  readonly path: string
  readonly content: string
}

/** Body of `PUT /extensions/{extensionId}/config`. */
export interface ExtensionConfigUpdateRequest {
  readonly content: string
}

/** Response of `PUT /extensions/{extensionId}/config`. */
export interface ExtensionConfigUpdateResult {
  readonly id: string
  readonly path: string
}
