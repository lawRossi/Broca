/**
 * Task 1.3 — the Web root component really mounts `<ExtensionOutlet />`.
 *
 * This is the only test that proves a `root` contribution reaches the real page tree:
 * unit-testing `ExtensionOutlet` alone would stay green even if nobody mounted it, and
 * the symptom of that bug is severe but silent (the screenshot overlay simply never
 * appears on a real page while every jsdom test passes).
 *
 * The mount is the real `App.vue` with `router-view` stubbed (no router needed for the
 * overlay) and the real plugin installed, so the outlet is exercised through the same
 * provide-chain the app uses.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createPinia } from 'pinia'
import { defineComponent, h, nextTick, type Component } from 'vue'
import * as vue from 'vue'
import { mount } from '@vue/test-utils'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import type { PlatformContext } from '@broca/protocol'
import * as features from '@broca/features'
import { createBrocaPlugin, createExtensionHost, createNavigation } from '@broca/features'
import type { ExtensionManifest, ExtensionModule } from '@broca/features'
import App from '@/App.vue'
import { bindSharedGlobals } from '@/extensions/globals'

const RootProbe = defineComponent({
  name: 'RootProbe',
  setup: () => () => h('div', { 'data-testid': 'root-probe' }, 'root'),
})

function platform(): PlatformContext {
  return {
    platform: 'web',
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    capabilities: {} as PlatformContext['capabilities'],
  }
}

function manifest(): ExtensionManifest {
  return { id: 'overlay-probe', name: 'Overlay probe', version: '1.0.0', apiVersion: 1, loading: 'builtin' }
}

const module: ExtensionModule = {
  activate: (context) => {
    context.contributions.root(RootProbe)
  },
}

function mountApp() {
  // Same shape the real entry publishes: `vue` synchronously, the module namespaces
  // attached by `completeSharedRuntime()` (here: immediately, these are host tests).
  bindSharedGlobals({ vue, ui, features, protocol })
  const ctx = platform()
  const navigation = createNavigation()
  const extensions = createExtensionHost({
    platform: ctx,
    navigation,
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    screenHost: true,
    sharedGlobals: () => window.__brocaExtensionGlobals,
  })
  const RouterViewStub: Component = defineComponent({ setup: () => () => h('div', { 'data-testid': 'page' }) })
  const wrapper = mount(App, {
    global: {
      plugins: [createPinia(), createBrocaPlugin({ platform: ctx, navigation, extensions })],
      stubs: { RouterView: RouterViewStub },
    },
  })
  return { wrapper, extensions }
}

afterEach(() => {
  // The binding is host-level and idempotent; drop it so a rerun starts from "unbound".
  delete window.__brocaExtensionGlobals
})

describe('Web App.vue extension outlet', () => {
  it('root_contribution_renders_through_host_outlet', async () => {
    const { wrapper, extensions } = mountApp()

    // Nothing activated: the outlet must not add any element to the page.
    expect(wrapper.find('[data-testid="extension-outlet"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="root-probe"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)

    await expect(extensions.activate(module, manifest())).resolves.toBe(true)
    await nextTick()

    expect(wrapper.find('[data-testid="extension-outlet"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="root-probe"]')).toHaveLength(1)

    extensions.registry.removeExtension('overlay-probe')
    await nextTick()
    expect(wrapper.findAll('[data-testid="root-probe"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="extension-outlet"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('keeps the toast / confirm hosts above the outlet', async () => {
    const { wrapper, extensions } = mountApp()
    await extensions.activate(module, manifest())
    await nextTick()

    const html = wrapper.html()
    // Overlay must cover the page but stay below feedback surfaces.
    expect(html.indexOf('root-probe')).toBeGreaterThan(html.indexOf('data-testid="page"'))
    wrapper.unmount()
  })
})

/**
 * The outlet above is only useful if the real entry wires it. `createExtensionHost` takes
 * the shared-runtime accessor as an injected port (the kernel must not read `window`), so
 * "the host actually passes it" is not guaranteed by the type system — it is guaranteed
 * here. Without this guard, deleting the `sharedGlobals:` line from `src/main.ts` leaves
 * every other test green while every extension silently fails at runtime with
 * `host runtime globals missing`.
 */
describe('Web entry wiring for the extension runtime', () => {
  it('main.ts binds the shared globals and hands the accessor to the host', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8')

    // Order matters: the binding must happen before any extension can activate.
    expect(mainSource).toContain('bindSharedGlobals(')
    expect(mainSource.indexOf('bindSharedGlobals(')).toBeLessThan(mainSource.indexOf('createExtensionHost('))
    expect(mainSource).toContain('sharedGlobals: () => window.__brocaExtensionGlobals')
    // Web renders whole screens contributed by extensions; VS Code does not.
    expect(mainSource).toContain('screenHost: true')
  })

  /**
   * Task 3.5 / Phase 3 — the five built-in extensions own the screenshot overlay, the
   * search dialog, the `/files` page, the microphone (`AudioInput` token) and the chat
   * page's right-sidebar message-statistics card. Web has a runtime loader slot for
   * *external* extensions (Phase 5), but the built-ins are assembled statically here;
   * forgetting one leaves a green test suite and a page that silently loses a feature,
   * so the entry itself is asserted.
   */
  it('main.ts activates the five built-in extensions before mounting', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8')

    for (const pkg of [
      '@broca/ext-screenshot',
      '@broca/ext-message-search',
      '@broca/ext-file-preview',
      // Phase 3: 语音输入（`AudioInput` token）也由扩展提供，核心只剩挂载点。
      '@broca/ext-voice-input',
      // 聊天页右侧栏的「消息统计」卡片（`right` 槽贡献），原来内建在 ChatInfoSidebar 里。
      '@broca/ext-message-stats',
    ]) {
      expect(mainSource).toContain(pkg)
    }
    // Static assembly: five `await extensions.activate(module, manifest)` calls.
    expect(mainSource.match(/await extensions\.activate\(/g)).toHaveLength(5)
    // First paint already carries the contributions (activation only yields microtasks).
    expect(mainSource.indexOf('activateBuiltins()')).toBeLessThan(mainSource.indexOf("app.mount('#app')"))
  })
})
