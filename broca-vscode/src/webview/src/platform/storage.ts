/**
 * Task 3.5b — webview storage backed by VS Code `getState`/`setState`.
 * C14: double-write new + legacy keys; legacy keys remain readable for rollback.
 */
import type { StoragePort } from '@broca/protocol'
import { getVSCodeAPI } from './vscodeApi'

export function createStorage(): StoragePort {
  const api = getVSCodeAPI()
  return {
    get<T>(key: string): T | null {
      const state = api.getState() as Record<string, unknown> | null
      return (state?.[key] as T) ?? null
    },
    set<T>(key: string, value: T, options?: { readonly legacyKeys?: readonly string[] }): void {
      const state = (api.getState() as Record<string, unknown>) || {}
      state[key] = value
      for (const legacy of options?.legacyKeys ?? []) state[legacy] = value
      api.setState(state)
    },
    remove(key: string): void {
      const state = (api.getState() as Record<string, unknown>) || {}
      delete state[key]
      api.setState(state)
    },
  }
}
