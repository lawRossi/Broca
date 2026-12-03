/**
 * Task 5.1 — the Web host's extension state singleton.
 *
 * The management logic itself lives in `@broca/features` (`extensions/state.ts`) so the
 * VS Code webview cannot drift from it; this file only does the two things a *Web page*
 * adds:
 *
 * 1. **one instance per page** — the host, the platform and the loader callback are
 *    attached once by `main.ts` (`bootstrapWebExtensions`) and every consumer goes
 *    through `useWebExtensions()`;
 * 2. **a reload channel** — the store does not know how to discover extensions (that is
 *    `./loader`, which is DOM/network code), so the loader hands it a callback.
 *
 * Failure semantics live in the shared implementation: downgrade-only reconciliation
 * (`backend_unreachable_keeps_local_disabled_state`) and a rolled-back toggle
 * (`toggle_failure_rolls_back_switch`).
 */
import { computed, shallowRef, type ComputedRef, type Ref } from 'vue'
import { createExtensionSettingsState, type ExtensionSettingsRow, type ExtensionSettingsState } from '@broca/features'
import type { ExtensionStateEntry } from '@broca/features'
import type { ExtensionSummary, PlatformContext } from '@broca/protocol'
import type { ExtensionHost } from '@broca/features'

export type { ExtensionSettingsRow }

export interface WebExtensions {
  /** Live per-extension state, merged: loader verdict → host lifecycle. */
  readonly states: ComputedRef<readonly ExtensionStateEntry[]>
  /** The backend's list (persisted `enabled` flags included). */
  readonly summaries: Ref<readonly ExtensionSummary[]>
  /** Everything the settings panel renders. */
  readonly rows: ComputedRef<readonly ExtensionSettingsRow[]>
  /** Toggle one extension: contributions first, backend second, both rolled back on failure. */
  setEnabled(extensionId: string, enabled: boolean): Promise<{ restartRequired: boolean } | undefined>
  /** Apply the backend's persisted flags (downgrade only; never throws). */
  syncFromBackend(known?: readonly ExtensionSummary[]): Promise<void>
  /** Drop every external extension and load them again from `index.json`. */
  reload(): Promise<void>
}

export interface AttachWebExtensionsOptions {
  readonly extensionHost: ExtensionHost
  readonly platform: PlatformContext
  /** Provided by the loader so `reload()` re-runs discovery without a circular import. */
  readonly reload: () => Promise<void>
}

const settings = shallowRef<ExtensionSettingsState>()
const reloadExtensions = shallowRef<() => Promise<void>>()

const EMPTY_STATES: readonly ExtensionStateEntry[] = []
const EMPTY_SUMMARIES: readonly ExtensionSummary[] = []
const EMPTY_ROWS: readonly ExtensionSettingsRow[] = []

const states = computed<readonly ExtensionStateEntry[]>(() => settings.value?.states.value ?? EMPTY_STATES)
const summaries = computed<readonly ExtensionSummary[]>(() => settings.value?.summaries.value ?? EMPTY_SUMMARIES)
const rows = computed<readonly ExtensionSettingsRow[]>(() => settings.value?.rows.value ?? EMPTY_ROWS)

/** Clear the store and detach everything (tests; the app keeps one instance per page). */
export function resetWebExtensions(): void {
  settings.value = undefined
  reloadExtensions.value = undefined
}

/** Called by the loader with each discovery result. */
export function setLoadedStates(entries: readonly ExtensionStateEntry[]): void {
  settings.value?.setLoadedStates(entries)
}

/** Attach the host/platform and the loader callback; idempotent (last call wins). */
export function attachWebExtensions(options: AttachWebExtensionsOptions): void {
  settings.value = createExtensionSettingsState({
    host: options.extensionHost,
    platform: options.platform,
  })
  reloadExtensions.value = options.reload
}

async function setEnabled(extensionId: string, enabled: boolean): Promise<{ restartRequired: boolean } | undefined> {
  return await settings.value?.setEnabled(extensionId, enabled)
}

async function syncFromBackend(known?: readonly ExtensionSummary[]): Promise<void> {
  await settings.value?.syncFromBackend(known)
}

async function reload(): Promise<void> {
  await reloadExtensions.value?.()
}

/** The single entry point every Web UI consumer uses (settings panel, chat shell). */
export function useWebExtensions(): WebExtensions {
  return { states, summaries, rows, setEnabled, syncFromBackend, reload }
}
