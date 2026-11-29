import type { InjectionKey } from 'vue'

export interface DropdownContext {
  select(command: unknown): void
  close(): void
}

export const DROPDOWN_CONTEXT: InjectionKey<DropdownContext> = Symbol('broca-dropdown')
