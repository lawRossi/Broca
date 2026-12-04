/**
 * Task 5.2 — extension management state, shared by both hosts.
 *
 * The settings panel must answer three questions per row, and they come from two
 * different places. Keeping that split explicit here (instead of in each host) is what
 * stops Web and VS Code from disagreeing about what "enabled" means:
 *
 * | Question | Source |
 * |---|---|
 * | does the user want it on? (`enabled`) | `GET /api/extensions` — persisted truth |
 * | what is it doing right now? (`status`) | `ExtensionHost.states` — this page, this moment |
 * | why did it never load? (`error`) | the loader (`setLoadedStates`) |
 *
 * Written as a factory rather than a module singleton: the Web app wraps it in
 * `src/extensions/state.ts` (one instance per page), the VS Code webview instantiates it
 * in its shell. No `fetch`, no `document` — this package stays platform-neutral.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { ExtensionSummary, ExtensionToggleResult, PlatformContext } from '@broca/protocol'
import type { ExtensionHost, ExtensionStateEntry, ExtensionStateStatus } from './host'

/** One row of the settings list: backend truth + live state, flattened for display. */
export interface ExtensionSettingsRow extends ExtensionSummary {
  readonly status: ExtensionStateStatus
}

export interface ExtensionSettingsState {
  /** The backend's list (persisted `enabled` flags). Empty until the first sync. */
  readonly summaries: Ref<readonly ExtensionSummary[]>
  /** Loader verdict merged with live host state. */
  readonly states: ComputedRef<readonly ExtensionStateEntry[]>
  /** Everything the panel renders, one row per known extension. */
  readonly rows: ComputedRef<readonly ExtensionSettingsRow[]>
  /** Called by the loader with each discovery result (including never-injected ones). */
  setLoadedStates(entries: readonly ExtensionStateEntry[]): void
  /** Toggle: contributions first, backend second, both rolled back on failure. */
  setEnabled(extensionId: string, enabled: boolean): Promise<ExtensionToggleResult | undefined>
  /**
   * Apply the backend's persisted flags — downgrade only, never throws.
   *
   * `known` is the boot gate's already-fetched list (`resolveBootEnablement().summaries`):
   * passing it skips the second `GET /api/extensions` of the same page load. `undefined`
   * (the boot fetch failed or timed out) falls back to fetching here — which doubles as the
   * retry for a boot-time timeout.
   */
  syncFromBackend(known?: readonly ExtensionSummary[]): Promise<void>
}

export interface CreateExtensionSettingsStateOptions {
  readonly host: ExtensionHost
  readonly platform: PlatformContext
}

export function createExtensionSettingsState(options: CreateExtensionSettingsStateOptions): ExtensionSettingsState {
  const loaded = ref<readonly ExtensionStateEntry[]>([])
  const summaries = ref<readonly ExtensionSummary[]>([])

  /**
   * Loader verdict wins for `failed` (it holds the reason); the host wins otherwise
   * (`active` / `disabled` are only ever known by the host, never by the loader).
   */
  const states = computed<readonly ExtensionStateEntry[]>(() => {
    const live = options.host.states.value
    const liveById = new Map(live.map((entry) => [entry.id, entry]))
    const merged: ExtensionStateEntry[] = loaded.value.map((entry) => {
      const current = liveById.get(entry.id)
      if (!current || current.status === 'failed') return entry
      return { ...entry, status: current.status, error: current.error }
    })
    const seen = new Set(merged.map((entry) => entry.id))
    for (const entry of live) if (!seen.has(entry.id)) merged.push(entry)
    return merged
  })

  const rows = computed<readonly ExtensionSettingsRow[]>(() => {
    const summaryById = new Map(summaries.value.map((summary) => [summary.id, summary]))
    const result: ExtensionSettingsRow[] = []
    const seen = new Set<string>()
    for (const entry of states.value) {
      const summary = summaryById.get(entry.id)
      result.push({
        // A frontend-only extension (`screenshot`) has no backend row at all — the live
        // state is the only description of it, and that is enough for the panel.
        id: entry.id,
        name: summary?.name ?? entry.name ?? entry.id,
        version: summary?.version ?? entry.version ?? '',
        loading: summary?.loading ?? 'builtin',
        hosts: summary?.hosts ?? ['web', 'vscode'],
        description: summary?.description ?? '',
        enabled: summary?.enabled ?? entry.status !== 'disabled',
        error: entry.error ?? summary?.error ?? null,
        has_backend: summary?.has_backend ?? false,
        has_config: summary?.has_config ?? false,
        status: entry.status,
      })
      seen.add(entry.id)
    }
    // Backend extensions with no frontend half: listable and toggleable, but the only
    // thing the page can honestly say is "the backend reports it enabled / off".
    for (const summary of summaries.value) {
      if (seen.has(summary.id)) continue
      result.push({
        ...summary,
        status: summary.error ? 'failed' : summary.enabled ? 'active' : 'disabled',
      })
    }
    return result
  })

  function setLoadedStates(entries: readonly ExtensionStateEntry[]): void {
    loaded.value = entries
  }

  async function setEnabled(extensionId: string, enabled: boolean): Promise<ExtensionToggleResult | undefined> {
    const snapshot = summaries.value
    // Optimistic: the switch and the contributed entry change in the same frame, which is
    // what "within 300 ms" measures.
    summaries.value = snapshot.map((summary) => (summary.id === extensionId ? { ...summary, enabled } : summary))
    await options.host.setEnabled(extensionId, enabled)
    let result: ExtensionToggleResult | undefined
    try {
      result = await options.platform.apiClient.call('setExtensionEnabled', { extensionId, enabled })
    } catch (error) {
      // A switch that reports failure must not leave the UI in the state it failed to save.
      await options.host.setEnabled(extensionId, !enabled)
      summaries.value = snapshot
      throw error
    }
    if (result?.error) {
      // The PUT succeeded but the backend failed to mount/unmount: the persisted flag and the
      // live routes disagree, so the switch must not stay where the user put it. Roll back the
      // same two things the `catch` branch rolls back, and say why (this is the only place the
      // reason ever reaches the user).
      options.platform.feedback.error(result.error)
      await options.host.setEnabled(extensionId, !enabled)
      summaries.value = snapshot
    }
    return result
  }

  async function syncFromBackend(known?: readonly ExtensionSummary[]): Promise<void> {
    if (known) {
      // Boot gate already paid for this round-trip; reuse it instead of asking again.
      summaries.value = known
    } else {
      let response: Awaited<ReturnType<PlatformContext['apiClient']['call']>>
      try {
        response = await options.platform.apiClient.call('listExtensions', undefined as never)
      } catch {
        // Backend unreachable: keep the page exactly as the user left it. Re-enabling here
        // would undo their last click after a single network blip.
        return
      }
      summaries.value = (response as { extensions: readonly ExtensionSummary[] }).extensions
    }
    for (const summary of summaries.value) {
      if (summary.enabled) continue
      try {
        await options.host.setEnabled(summary.id, false)
      } catch {
        // Best effort: one extension that refuses to deactivate must not abort the pass.
      }
    }
  }

  return { summaries, states, rows, setLoadedStates, setEnabled, syncFromBackend }
}
