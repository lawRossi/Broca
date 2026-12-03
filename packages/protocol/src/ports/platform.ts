import type { ApiClient } from './apiClient.ts'
import type { Realtime } from './realtime.ts'
import type { HostBridge } from './hostBridge.ts'
import type { HttpPort } from './http.ts'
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
  /**
   * Screen capture (`getDisplayMedia`). The one **browser** flag in this list: it is
   * `true` only in a secure context (https / localhost) that implements the API, and
   * `false` in the VS Code webview. Declared per host so an extension can gate itself
   * with `requires` instead of probing and shouting at boot.
   */
  readonly screenCapture: boolean
}

export interface PlatformContext {
  readonly platform: Platform
  readonly apiClient: ApiClient
  readonly realtime: Realtime
  readonly hostBridge: HostBridge
  /**
   * 扩展自己取数的**唯一**出网端口（宿主代为执行，Bearer 只在宿主侧）。
   *
   * 有了它，扩展私有接口不再需要往共享协议表里塞 op —— 上一轮的「消息统计接口」就是被
   * 那个结构逼进表里的（Phase 3 已把它和另外 4 条扩展私有条目一起删掉）。目的地在设计上钉死为宿主后端 `/api`；它**不是**安全边界（扩展仍是
   * 同源同权限代码），详情见 `ports/http.ts` 的模块注释。
   */
  readonly http: HttpPort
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
