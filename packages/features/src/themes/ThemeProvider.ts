/**
 * Task 3.6 — ThemeProvider: installs the shared theme API into a Vue app and
 * supports auto / follow-system / follow-IDE modes. Platform-independent: uses
 * only `usePlatform()` ports and the shared @broca/ui theme registry.
 */
import { inject, type App, type InjectionKey, type Plugin } from 'vue'
import { registerTheme, type ThemeDefinition } from '@broca/ui'
import { useTheme, type UseThemeReturn } from './useTheme'

export const ThemeApiKey: InjectionKey<UseThemeReturn> = Symbol('broca-theme-api')

export interface ThemeProviderOptions {
  readonly themes?: readonly ThemeDefinition[]
  readonly mode?: 'auto' | 'system' | 'ide'
}

export const ThemeProvider: Plugin<[ThemeProviderOptions?]> = {
  install(app: App, options: ThemeProviderOptions = {}) {
    for (const theme of options.themes ?? []) registerTheme(theme)
    const api = useTheme()
    app.provide(ThemeApiKey, api)
    if (options.mode === 'system') api.followSystem()
    if (options.mode === 'ide') api.followIDE()
  },
}

export function useThemeApi(): UseThemeReturn {
  const api = inject(ThemeApiKey)
  if (!api) throw new Error('ThemeProvider has not been installed')
  return api
}
