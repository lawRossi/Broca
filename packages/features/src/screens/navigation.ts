/** Screen-level navigation helper: shared screens never import a router/host SDK. */
import { inject } from 'vue'
import { BrocaNavigationKey, type NavigationPort, type NavigationRef } from '../navigation'

export type ScreenName =
  | 'chat'
  | 'sessionDrawer'
  | 'settings'
  | 'crew'
  | 'tasks'
  | 'jobs'
  | 'files'
  | 'taskDetail'
  | 'jobDetail'
  | 'filePreview'

export type EmitNavigation = (event: 'navigate', ref: NavigationRef) => void

export interface ScreenNavigation {
  go(screen: ScreenName, params?: NavigationRef['params']): void
  back(): void
}

/**
 * Always emits `navigate` for host observability, and forwards to the injected
 * (or explicit) NavigationPort when one is available. The two paths are
 * idempotent: hosts normally choose either the event or the port, not both.
 */
export function useScreenNavigation(emit: EmitNavigation, port?: NavigationPort | null): ScreenNavigation {
  const injected = inject(BrocaNavigationKey, null)
  const target = port ?? injected
  return {
    go(screen, params) {
      const ref: NavigationRef = params ? { screen, params } : { screen }
      emit('navigate', ref)
      target?.navigate(ref)
    },
    back() {
      target?.back()
    },
  }
}
