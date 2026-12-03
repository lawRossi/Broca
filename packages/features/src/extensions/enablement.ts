/**
 * Boot-time enablement gate — the shared answer to "was this extension turned off?".
 *
 * ## The bug this exists for
 *
 * Both entries activate the built-in extensions **before `mount()`** (a statically imported
 * extension must not make first paint wait for the network). The persisted on/off truth,
 * however, lives in the backend (`GET /api/extensions`). The Web entry reconciled *after*
 * mount, which costs one flash of a disabled built-in on every reload; the VS Code webview
 * never reconciled at boot at all — only when the user happened to open 设置, so a disabled
 * extension kept rendering (`right`-slot stats card, 🔍 entry, microphone) for the whole
 * life of the panel.
 *
 * So the reconciliation has to be *an input to activation*, not a correction after it:
 * fetch the list once, hand `createExtensionHost` an `enabled` policy, and a disabled
 * built-in is never activated in the first place. Zero flash, one source of truth.
 *
 * ## Failure semantics (load-bearing)
 *
 * This is the one piece of the boot path that talks to the network, so it is **fail-open in
 * both dimensions** and never throws:
 *
 * | Situation | Result |
 * |---|---|
 * | backend answered | `enabled(policy)` = `summary.enabled !== false` |
 * | **id missing from the list** | `true` — the backend discovers extensions from a
 *   directory (`BROCA_EXTENSIONS_DIR` / `<home>/web/extensions`), so a misconfigured or
 *   empty list must not silently kill every built-in |
 * | request failed / timed out / malformed | `enabled === undefined` → the host behaves
 *   exactly as before (everything on) |
 *
 * A "keep the page exactly as the user left it" rule (the one `syncFromBackend` follows
 * after mount) would be wrong *here*: at boot there is no local state to keep, and
 * defaulting to "off" on a network blip would empty the UI. The direction of the failure
 * must favour showing something.
 *
 * The timeout is bounded on purpose: the result is awaited **before** `mount()`, so an
 * unresponsive backend must degrade into "activate everything" after
 * {@link BOOT_ENABLEMENT_TIMEOUT_MS} rather than into a blank webview (the VS Code host's
 * own HTTP timeout is 30s, far beyond anything a first paint may wait).
 */
import type { ExtensionSummary, PlatformContext } from '@broca/protocol'
import type { ExtensionManifest } from './contract'

/**
 * How long the boot gate may delay the first frame.
 *
 * One round-trip to a local backend is single-digit milliseconds; this ceiling only exists
 * so a hung request cannot hold `mount()` hostage. Exceeding it is not an error — it just
 * means "no policy", i.e. the pre-existing behaviour.
 */
export const BOOT_ENABLEMENT_TIMEOUT_MS = 1200

/** The `enabled` policy `createExtensionHost` accepts, derived from the backend list. */
export type EnablePolicy = (manifest: ExtensionManifest) => boolean

export interface BootEnablement {
  /**
   * What to pass as `createExtensionHost({ enabled })`.
   *
   * `undefined` = the backend did not answer. Never a policy that returns `false` for
   * everything: an unanswered question must not be read as "the user turned it all off".
   */
  readonly enabled: EnablePolicy | undefined
  /** The backend list when it answered — reusable to seed the settings store. */
  readonly summaries: readonly ExtensionSummary[] | undefined
  /** Why `enabled` is `undefined` (unreachable / timed out / malformed). Debugging only. */
  readonly reason?: string
}

export interface ResolveBootEnablementOptions {
  /** Override the {@link BOOT_ENABLEMENT_TIMEOUT_MS} ceiling (tests). */
  readonly timeoutMs?: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Rejects after `ms`; the abandoned request resolves into nothing (its rejection is handled by `race`). */
function delay(ms: number): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
  })
  return { promise, cancel: () => clearTimeout(timer) }
}

/**
 * One `GET /api/extensions`, translated into an activation policy.
 *
 * Never rejects: every failure mode collapses into `{ enabled: undefined }`.
 */
export async function resolveBootEnablement(
  platform: Pick<PlatformContext, 'apiClient'>,
  options: ResolveBootEnablementOptions = {},
): Promise<BootEnablement> {
  const timeoutMs = options.timeoutMs ?? BOOT_ENABLEMENT_TIMEOUT_MS
  const timeout = delay(timeoutMs)
  let response: unknown
  try {
    response = await Promise.race([platform.apiClient.call('listExtensions', undefined as never), timeout.promise])
  } catch (error) {
    timeout.cancel()
    const reason = errorMessage(error)
    console.info(`[broca-extension] boot enablement unknown (${reason}); every built-in stays enabled`)
    return { enabled: undefined, summaries: undefined, reason }
  }
  timeout.cancel()

  const summaries = (response as { extensions?: unknown } | null | undefined)?.extensions
  if (!Array.isArray(summaries)) {
    const reason = 'malformed extension list'
    console.info(`[broca-extension] boot enablement unknown (${reason}); every built-in stays enabled`)
    return { enabled: undefined, summaries: undefined, reason }
  }

  // Only an explicit `false` turns an extension off: a row without the flag, or an id the
  // backend does not know, must keep the pre-existing "on" default.
  const disabled = new Set(
    (summaries as readonly ExtensionSummary[])
      .filter((summary) => summary?.enabled === false)
      .map((summary) => summary.id),
  )
  return {
    enabled: (manifest) => !disabled.has(manifest.id),
    summaries: summaries as readonly ExtensionSummary[],
  }
}
