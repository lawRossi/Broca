// Canonical user types. Source: broca-web/frontend/src/api/user.ts (payloads use unknown instead of any).

export interface LoginForm {
  username: string
  password: string
}

export interface AuthResult {
  token: string
  user_id: string
  username: string
}

export interface UserInfo {
  id: string
  name: string
  avatar: string
}

/**
 * Where the shell keeps the auth credential (`localStorage` on Web,
 * `globalState` in VS Code).
 *
 * Single source of truth on purpose: `userSlice` (writer/reader) and the Web
 * HTTP transport (the layer that has to *erase* the credential on 401) used to
 * carry separate literals. The transport removed only the legacy aliases while
 * the store kept restoring `broca_auth_token` — so an expired session was
 * "still logged in" and the `/auth` redirect bounced straight back to `/chat`.
 */
export const authStorageKeys = {
  token: 'broca_auth_token',
  userId: 'broca_auth_user_id',
  username: 'broca_auth_username',
} as const

/** Pre-upgrade aliases, still written/read for rollback (C14 compatibility). */
export const legacyAuthStorageKeys = {
  token: 'token',
  userId: 'user_id',
  username: 'username',
} as const
