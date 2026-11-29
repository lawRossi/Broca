// Shared-store plumbing. Platform injection stays in @broca/protocol; there is no
// second inject system here. Navigation/route hooks are plain callbacks supplied by
// the host adapter (Vue Router in Web, webview messaging in VS Code).
import { usePlatform } from '@broca/protocol'
import type { PlatformContext } from '@broca/protocol'

export function useCtx(): PlatformContext {
  return usePlatform()
}

export function errorText(error: unknown, fallback = '未知错误'): string {
  if (error instanceof Error) return error.message || fallback
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message) || fallback
  }
  return fallback
}

export interface NavigationHooks {
  /** Current session id derived from the host router/URL. */
  sessionId(): string
  /** Host navigation (Web: vue-router `push`). */
  navigate(path: string): void
  /** Screen/viewport width used by chat sidebar state. */
  viewportWidth(): number
  onResize(handler: () => void): () => void
}

const noNavigation: NavigationHooks = {
  sessionId: () => '',
  navigate: () => {},
  viewportWidth: () => 1280,
  onResize: () => () => {},
}

let navigation: NavigationHooks = noNavigation

export function setNavigationHooks(hooks: Partial<NavigationHooks>): void {
  navigation = { ...navigation, ...hooks }
}

export function resetNavigationHooks(): void {
  navigation = noNavigation
}

export function currentRouteSessionId(): string {
  return navigation.sessionId()
}

export function navigateTo(path: string): void {
  navigation.navigate(path)
}

export function viewportWidth(): number {
  return navigation.viewportWidth()
}

export function onViewportResize(handler: () => void): () => void {
  return navigation.onResize(handler)
}

/** `never` helper for exhaustiveness in adapter dispatch tables. */
export function assertNever(value: never): never {
  throw new Error(`unhandled case: ${String(value)}`)
}
