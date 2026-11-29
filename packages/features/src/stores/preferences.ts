// C14: persisted preference compatibility.
// New canonical keys are written together with every legacy key (Web browser storage
// `broca_display_mode_<sid>`, VS Code getState snapshot, theme legacy keys). Legacy
// copies are never deleted, so a 4.4 rollback can still read the pre-upgrade value.
// All access goes through the StoragePort; no browser/VS Code globals here.
import type { PlatformContext } from '@broca/protocol'

export const DISPLAY_MODE_KEY = 'broca_display_mode'
export type DisplayMode = 'detail' | 'concise'

export function displayModeLegacyKey(sessionId: string): string {
  return `${DISPLAY_MODE_KEY}_${sessionId}`
}

function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'detail' || value === 'concise'
}

/** New key first, then per-session legacy key (Web browser storage / VS Code getState). */
export function readDisplayMode(ctx: PlatformContext, sessionId: string): DisplayMode {
  const candidates: unknown[] = [
    ctx.storage.get<unknown>(DISPLAY_MODE_KEY),
    sessionId ? ctx.storage.get<unknown>(displayModeLegacyKey(sessionId)) : null,
  ]
  for (const candidate of candidates) {
    if (isDisplayMode(candidate)) return candidate
  }
  return 'concise'
}

/** Double-write: canonical key + legacy per-session copy (kept for rollback). */
export function writeDisplayMode(ctx: PlatformContext, sessionId: string, mode: DisplayMode): void {
  const legacyKeys = sessionId ? [displayModeLegacyKey(sessionId)] : []
  ctx.storage.set(DISPLAY_MODE_KEY, mode, { legacyKeys })
}
