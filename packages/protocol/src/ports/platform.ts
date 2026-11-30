import type { ApiClient } from './apiClient.ts'
import type { Realtime } from './realtime.ts'
import type { HostBridge } from './hostBridge.ts'
import type { Platform } from './bindings.ts'

export interface StoragePort {
  get<T>(key: string): T | null
  /** C14: double-write new + legacy keys; legacy keys stay readable for rollback. */
  set<T>(key: string, value: T, options?: { readonly legacyKeys?: readonly string[] }): void
  remove(key: string): void
}

export interface FeedbackPort {
  /** 成功提示（两端均为应用内 toast，由各平台 adapter 映射到 @broca/ui）。 */
  success(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  confirm(message: string): Promise<boolean>
}

export interface CapabilityFlags {
  readonly nativeAudio: boolean
  readonly nativeFilePicker: boolean
  readonly treeView: boolean
  readonly diffEditor: boolean
  readonly clipboard: boolean
}

export interface PlatformContext {
  readonly platform: Platform
  readonly apiClient: ApiClient
  readonly realtime: Realtime
  readonly hostBridge: HostBridge
  readonly storage: StoragePort
  readonly feedback: FeedbackPort
  readonly capabilities: CapabilityFlags
}

export const BrocaPlatformKey = Symbol.for('broca.platform')

/**
 * A scope owns its own context instead of mutating a module-level singleton.
 * Task 3.7 can hand a scope to Vue `provide/inject`; tests and multi-app hosts
 * can keep independent scopes without clobbering each other.
 */
export interface PlatformScope {
  provide(context: PlatformContext): void
  use(): PlatformContext
  reset(): void
}

export function createPlatformScope(): PlatformScope {
  let current: PlatformContext | undefined
  return {
    provide(context) {
      current = context
    },
    use() {
      if (!current) throw new Error('PlatformContext has not been provided')
      return current
    },
    reset() {
      current = undefined
    },
  }
}

/** Default scope retained for the current single-app adapters. */
const defaultScope = createPlatformScope()

/** Framework-agnostic provider/use pair; Vue version is layered on in Task 3.7. */
export function providePlatform(context: PlatformContext): void {
  defaultScope.provide(context)
}

export function usePlatform(): PlatformContext {
  return defaultScope.use()
}

export function resetPlatformForTests(): void {
  defaultScope.reset()
}
