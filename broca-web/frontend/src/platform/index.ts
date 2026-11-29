/**
 * The single Web PlatformContext.
 *
 * All browser/platform concerns live here. Shared stores consume the context
 * through `@broca/protocol`'s `usePlatform()`; no shared module imports a Web
 * adapter directly. `ensureWebPlatform()` is the only `providePlatform()` call
 * site in the Web app and is idempotent (tests/plugin setups may provide first).
 */
import { ref } from 'vue'
import { providePlatform, usePlatform, type PlatformContext } from '@broca/protocol'
import {
  screenForPath,
  screenRoute,
  setNavigationHooks,
  type NavigationPort,
  type NavigationRef,
} from '@broca/features'
import { apiClient } from './apiClient'
import { webFeedback } from './feedback'
import { webHostBridge } from './hostBridge'
import { createWebRealtime } from './realtimeAdapter'
import { webStorage } from './storage'

export function createWebPlatform(): PlatformContext {
  return {
    platform: 'web',
    // Local CallOptions is a superset (silent/params/headers) used by legacy api facades;
    // the protocol port only exposes timeout/signal. Cast at the adapter boundary.
    apiClient: apiClient as unknown as PlatformContext['apiClient'],
    realtime: createWebRealtime(),
    storage: webStorage,
    feedback: webFeedback,
    hostBridge: webHostBridge,
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
    },
  }
}

export const webPlatformContext: PlatformContext = createWebPlatform()

let installed = false

/** Install the platform context once, plus Web navigation hooks for shared screens. */
/** Read the active session id from the browser URL (`/chat/:sessionId` or `?session_id=`). */
function readWebSessionId(): string {
  if (typeof window === 'undefined') return ''
  const match = window.location.pathname.match(/\/chat\/([^/?]+)/)
  return match?.[1] ?? new URLSearchParams(window.location.search).get('session_id') ?? ''
}

/**
 * Reactive Web session id. The shared store derives
 * `urlSessionId = computed(() => currentRouteSessionId())`; that computed is
 * only reactive when `currentRouteSessionId()` reads a Vue reactive source.
 * The Web host has no reactive route object at this layer, so we back the
 * `sessionId` hook with a `ref` kept in sync with vue-router (below). Without
 * this the store's `urlSessionId` computed never recomputed after a
 * navigation, so `autoConnectAndSubscribe` — and therefore runner
 * start/stop, history/agent loads — silently no-oped once `sessionId` went
 * empty. This was the "启动进程 点了没反应" Web regression (VS Code already
 * wrote its session into a reactive ref, so it was unaffected).
 */
export const webRouteSessionId = ref(readWebSessionId())

export function ensureWebPlatform(): void {
  if (installed) return
  installed = true
  try {
    usePlatform()
    return
  } catch {
    // no context yet: install the Web adapter below
  }
  providePlatform(webPlatformContext)
  setNavigationHooks({
    sessionId: () => webRouteSessionId.value,
    navigate: (path) => {
      void import('@/router').then(({ default: router }) => router.push(path)).catch(() => undefined)
    },
    viewportWidth: () => window.innerWidth,
    onResize: (handler) => {
      window.addEventListener('resize', handler)
      return () => window.removeEventListener('resize', handler)
    },
  })
  // Keep webRouteSessionId in sync with vue-router so the shared store's
  // urlSessionId computed stays reactive across every navigation (initial
  // load, deep-link settle, and client-side session switches).
  void import('@/router')
    .then(({ default: router }) => {
      const sync = (): void => {
        webRouteSessionId.value = readWebSessionId()
      }
      sync()
      router.afterEach(sync)
    })
    .catch(() => undefined)
}

/**
 * Bridge a vue-router instance to the shared NavigationPort (Task 4.1).
 * Screens emit `navigate`; this port maps screen names to Web routes so the
 * shared implementation never imports vue-router.
 */
export function webPlatformNavigation(
  router: { push(path: string): unknown; back(): void; currentRoute: { value: { path: string } } },
  fallback: NavigationPort = createFallbackNavigation(),
): NavigationPort {
  const routeFor = (ref: NavigationRef): string => {
    // Shared screen→path table (R3.2) is the single source of truth; it also
    // resolves taskDetail/jobDetail/filePreview, which the old local switch
    // silently dropped to /chat (Phase 4 review Critical #4).
    const known = [
      'chat',
      'sessionDrawer',
      'settings',
      'crew',
      'tasks',
      'taskDetail',
      'jobs',
      'jobDetail',
      'files',
      'filePreview',
      'auth',
    ]
    if (!known.includes(ref.screen)) fallback.navigate(ref)
    return screenRoute(ref)
  }
  return {
    get current(): NavigationRef {
      const route = router.currentRoute.value as { path: string; fullPath?: string }
      // screenForPath needs the query string (task_id/job_id/path) to resolve
      // detail screens; fullPath carries it, path is the fallback for test doubles.
      return screenForPath(route.fullPath ?? route.path)
    },
    navigate(ref) {
      void router.push(routeFor(ref))
    },
    back() {
      router.back()
    },
  }
}

function createFallbackNavigation(): NavigationPort {
  let current: NavigationRef = { screen: 'chat' }
  return {
    get current() {
      return current
    },
    navigate(ref) {
      current = ref
    },
    back() {
      current = { screen: 'chat' }
    },
  }
}

/** Test-only: allow a fresh context in the next `ensureWebPlatform()` call. */
export function resetWebPlatformForTests(): void {
  installed = false
}

export { apiClient, webFeedback, webHostBridge, webStorage, createWebRealtime }
