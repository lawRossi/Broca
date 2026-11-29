/** Task 3.4 — Web localStorage-backed StoragePort (C14 legacy keys supported). */
import type { StoragePort } from '@broca/protocol'

export const webStorage: StoragePort = {
  get<T>(key: string): T | null {
    try {
      const value = window.localStorage.getItem(key)
      return value === null ? null : (value as T)
    } catch {
      return null
    }
  },
  set<T>(key: string, value: T, options?: { readonly legacyKeys?: readonly string[] }): void {
    try {
      const serialized = typeof value === 'string' ? value : JSON.stringify(value)
      window.localStorage.setItem(key, serialized)
      for (const legacy of options?.legacyKeys ?? []) window.localStorage.setItem(legacy, serialized)
    } catch {
      /* storage unavailable */
    }
  },
  remove(key: string): void {
    try {
      window.localStorage.removeItem(key)
    } catch {
      /* storage unavailable */
    }
  },
}

export default webStorage
