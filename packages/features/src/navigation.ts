/**
 * Task 3.3 — shared navigation contract. Lives in @broca/features because
 * protocol (Task 1.3) is already frozen; screens only emit `navigate`.
 */
import type { InjectionKey } from 'vue'

export interface NavigationRef {
  readonly screen: string
  readonly params?: Readonly<Record<string, string | number | boolean | undefined>>
}

export interface NavigationPort {
  readonly current: NavigationRef
  navigate(ref: NavigationRef): void
  back(): void
}

export const BrocaNavigationKey: InjectionKey<NavigationPort> = Symbol('broca-navigation')
export function createNavigation(initial: NavigationRef = { screen: 'chat' }): NavigationPort {
  let current: NavigationRef = initial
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
