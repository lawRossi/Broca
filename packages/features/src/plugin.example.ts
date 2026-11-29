/**
 * Task 3.7 — compile-checked Phase 4 integration examples (documentation only).
 * These functions are never wired into real app entries in Phase 3; Phase 4
 * consumes `createBrocaPlugin` with the same three-line shape.
 */
import type { App } from 'vue'
import type { PlatformContext } from '@broca/protocol'
import type { NavigationPort } from './navigation'
import { createBrocaPlugin, type CreateBrocaPluginOptions } from './plugin'

/** Web main.ts (4.1): `const platform = createWebPlatform()` + `vueRouterNavigation(router)`. */
export function installWebExample(app: App, platform: PlatformContext, navigation: NavigationPort): void {
  // const platform = createWebPlatform()
  // const navigation = vueRouterNavigation(router)
  app.use(createBrocaPlugin({ platform, navigation }))
}

/** VS Code main.ts / config.main.ts / crew.main.ts shared snippet (4.2). */
export function installVSCodeExample(app: App, platform: PlatformContext, navigation: NavigationPort): void {
  // const platform = createWebviewPlatform()
  // const navigation = currentPageNavigation()
  app.use(createBrocaPlugin({ platform, navigation }))
}

/**
 * Extension-guide snippet (docs/frontend-extension-development.md §1), kept
 * compile-checked so the documented shape cannot drift from the API again
 * (Phase 5 review Medium#3). `capabilities: platform.capabilities` is accepted
 * verbatim — `createBrocaPlugin` derives the `has()` provider from the flags.
 */
export function installGuideExample(
  app: App,
  platform: PlatformContext,
  navigation: NavigationPort,
  options: {
    components?: CreateBrocaPluginOptions['components']
    themes?: CreateBrocaPluginOptions['themes']
  } = {},
): void {
  app.use(
    createBrocaPlugin({
      platform,
      navigation,
      components: options.components,
      themes: options.themes,
      capabilities: platform.capabilities,
    }),
  )
}
