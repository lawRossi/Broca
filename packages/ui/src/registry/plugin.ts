import type { App, Component, Plugin } from 'vue'
import {
  BROCA_THEME_ATTRIBUTE,
  applyTheme,
  currentTheme,
  registerTheme,
  type ThemeDefinition,
} from '../tokens/index.ts'
import { themeApi, BrocaCapabilitiesKey, BrocaRegistryKey, BrocaThemeKey, type CapabilityProvider } from './keys.ts'
import { ComponentRegistry } from './registry.ts'
import type { ComponentToken } from './tokens.ts'

/**
 * Root attribute gating the **Web-only** style base
 * (`broca-web/frontend/src/styles/web-base.css`). The VS Code webview sets it too
 * (same plugin), but none of its CSS relies on it — its document layer is
 * `shell/documentShell.css`, and shared components declare their own reset rules.
 */
export const BROCA_UI_ROOT_ATTRIBUTE = 'data-broca-ui'

export interface CreateUIPluginOptions {
  themes?: readonly ThemeDefinition[]
  components?: Partial<Record<ComponentToken, Component>>
  capabilities?: CapabilityProvider
  /**
   * Registry to provide under `BrocaRegistryKey` instead of installing a fresh one.
   *
   * The injection point exists so `createBrocaPlugin` and the extension runtime can
   * share **one** `ComponentRegistry`: extensions register/unregister component
   * tokens on that instance, so both must observe the same overrides.
   */
  registry?: ComponentRegistry
}

/**
 * Strict subset of the future `createBrocaPlugin` (Task 3.7): only theme/registry
 * provide keys and an optional capability provider. No stores, API or endpoints.
 *
 * The provided `ComponentRegistry` is either `options.registry` (shared with the
 * host, hence revocable by extensions) or a fresh per-app instance.
 */
export function createUIPlugin(options: CreateUIPluginOptions = {}): Plugin {
  return {
    install(app: App) {
      for (const theme of options.themes ?? []) registerTheme(theme)

      const registry = options.registry ?? new ComponentRegistry()
      for (const [token, implementation] of Object.entries(options.components ?? {})) {
        if (implementation) registry.register(token as ComponentToken, implementation)
      }

      app.provide(BrocaRegistryKey, registry)
      app.provide(BrocaThemeKey, themeApi)
      if (options.capabilities) app.provide(BrocaCapabilitiesKey, options.capabilities)

      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute(BROCA_UI_ROOT_ATTRIBUTE, '')
        // A platform may have injected the first-frame theme into `<html>` before any
        // script ran (VS Code). Adopt it — never overwrite it with the default, or a
        // persisted theme would be lost on every reload.
        const injectedTheme = document.documentElement.getAttribute(BROCA_THEME_ATTRIBUTE)
        if (injectedTheme) {
          try {
            applyTheme(injectedTheme)
          } catch {
            // Custom theme not registered yet: keep the injected attribute as-is.
          }
        } else {
          document.documentElement.setAttribute(BROCA_THEME_ATTRIBUTE, currentTheme() ?? 'light')
        }
      }
    },
  }
}
