/** Task 3.4 — non-endpoint platform constants. REST paths come from the protocol table. */
export const AUTH_ROUTE = '/auth'
/**
 * Default API base path (not a REST endpoint; ops come from the protocol table).
 */
export const API_BASE_PATH = '/api'
// Auth credential keys deliberately do NOT live here: they come from
// `@broca/protocol`'s `authStorageKeys` (see `./authSession.ts`). A second copy in
// this file is exactly what let the 401 handler miss `broca_auth_token` and bounce
// the user back to `/chat`.
