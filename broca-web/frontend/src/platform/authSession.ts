/**
 * Web auth-session state shared by the HTTP transport and the feedback port.
 *
 * Two problems made an expired login unusable:
 *  1. the 401 handler erased only the *legacy* credential aliases while the user
 *     store restored the canonical key — so the shell kept believing the session
 *     was valid and every `/auth` redirect bounced back to `/chat`;
 *  2. every view on the chat screen reports its own failure, so one expired
 *     session produced a wall of toasts ("加载会话列表失败"/"连接失败"/…).
 *
 * `clearAuthStorage()` fixes (1) by erasing exactly what `userSlice` restores
 * (keys come from `@broca/protocol`, never re-typed here). The squelch window
 * below fixes (2): after a 401 the background noise of the failed burst is
 * swallowed for a few seconds, and the very first 2xx proves the session again.
 */
import { authStorageKeys, legacyAuthStorageKeys } from '@broca/protocol'

/** How long to stay quiet after a 401 (long enough for the in-flight burst). */
const SQUELCH_MS = 5000

let expiredAt = 0

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** Erase every copy of the credential: canonical keys + rollback aliases. */
export function clearAuthStorage(): void {
  const store = storage()
  if (!store) return
  try {
    for (const key of [...Object.values(authStorageKeys), ...Object.values(legacyAuthStorageKeys)]) {
      store.removeItem(key)
    }
  } catch {
    /* storage unavailable */
  }
}

function read(key: string, legacy: string): string {
  const store = storage()
  if (!store) return ''
  try {
    return store.getItem(key) ?? store.getItem(legacy) ?? ''
  } catch {
    return ''
  }
}

/** The credential to present to the ASR socket / socket.io handshake. */
export function readAuthToken(): string {
  return read(authStorageKeys.token, legacyAuthStorageKeys.token)
}

/** Identity sent with the socket.io handshake. */
export function readAuthUserId(): string {
  return read(authStorageKeys.userId, legacyAuthStorageKeys.userId)
}

/**
 * Start the quiet window (called for each 401 that means "session gone").
 * Returns `true` for the first 401 of a burst — the only one worth a message.
 */
export function markSessionExpired(): boolean {
  const firstOfBurst = !isSessionExpired()
  expiredAt = Date.now()
  return firstOfBurst
}

/** A 2xx proves the session is alive again; also used to reset between tests. */
export function clearSessionExpired(): void {
  expiredAt = 0
}

/** True while the failure burst of an expired session should stay silent. */
export function isSessionExpired(): boolean {
  return expiredAt !== 0 && Date.now() - expiredAt < SQUELCH_MS
}
