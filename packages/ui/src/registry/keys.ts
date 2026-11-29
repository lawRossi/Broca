import { inject, type Component, type InjectionKey } from 'vue'
import { BROCA_THEME_ATTRIBUTE, applyTheme, getTheme, listThemes, registerTheme } from '../tokens/index.ts'
import { defaultRegistry, type ComponentRegistry } from './registry.ts'
import type { ComponentToken } from './tokens.ts'

export interface ThemeApi {
  readonly attribute: string
  register: typeof registerTheme
  apply: typeof applyTheme
  list: typeof listThemes
  get: typeof getTheme
}

export interface CapabilityProvider {
  has(name: string): boolean
}

export const BrocaRegistryKey: InjectionKey<ComponentRegistry> = Symbol('broca-registry')
export const BrocaThemeKey: InjectionKey<ThemeApi> = Symbol('broca-theme')
export const BrocaCapabilitiesKey: InjectionKey<CapabilityProvider> = Symbol('broca-capabilities')

export const themeApi: ThemeApi = {
  attribute: BROCA_THEME_ATTRIBUTE,
  register: registerTheme,
  apply: applyTheme,
  list: listThemes,
  get: getTheme,
}

/** Resolve a registered (or default) implementation for an extension token. */
export function useComponent(token: ComponentToken): Component {
  const registry = inject(BrocaRegistryKey, defaultRegistry)
  return registry.resolve(token)
}
