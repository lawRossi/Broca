/**
 * 激活契约：卡片真的是**扩展的贡献点**，不是核心里的残留。
 *
 * 这里钉三件事，缺一条「停用扩展」就会变成用户不可观测的空话：
 * 1. 激活后 `right` 槽恰好一个贡献（`extensions/message-stats` 所有）；
 * 2. 宿主渲染 `<ExtensionSlot name="right" :scope>` 后卡片出现，且 scope 的 props 真的传到了
 *    卡片（`sessionId` 对不上就等于没传 —— 卡片会永远显示 0，而宿主侧测试全绿）；
 * 3. `removeExtension` / `setEnabled(false)` 之后卡片消失、槽位回到空。
 *
 * 平台端口用 `createMockPlatform()`（内存实现，无网络/端口）：本文件只关心「卡片挂没挂上」，
 * 取数与轮询的行为由 `MessageStatsCard.test.ts` 覆盖。
 *
 * ## 为什么本文件的「真宿主」用例依赖根 `vitest.config.ts` 的 `root` 统一（别改回去）
 *
 * 本 project 会运行时 import `@broca/features`（`createExtensionHost` / `ExtensionSlot`），
 * 也就是把共享包里的 `.vue` 一起编译进来。`@vitejs/plugin-vue` 的 `__scopeId` 是「文件相对
 * project root 的路径」的哈希，且 descriptor 缓存按绝对路径在**进程内共享**：各 project 的
 * `root` 一旦不同，先编译的那个 project 就会把自己的 scope id 灌给其它 project，
 * 于是别人的 `getComputedStyle` 断言（例如 `session.test.ts` 的 `text-overflow`）开始读到
 * 初始值。根配置因此把**所有** project 的 `root` 统一成仓库根（详见那里的注释与 `vueAlias`）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, type Component } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import * as features from '@broca/features'
import {
  BrocaExtensionsKey,
  EXTENSION_API_VERSION,
  ExtensionSlot,
  createExtensionHost,
  createNavigation,
  parseExtensionManifest,
  type ExtensionHost,
  type ExtensionRegistry,
  type ExtensionRuntimeGlobals,
} from '@broca/features'
import { extension, manifest } from './index'

/** 宿主自己消费的 `@broca/ui` 成员（与两端 `main.ts` 一致，不是整包名字空间）。 */
const uiPort = {
  ComponentRegistry: ui.ComponentRegistry,
  registerTheme: ui.registerTheme,
  unregisterTheme: ui.unregisterTheme,
}

const globals = (): ExtensionRuntimeGlobals => ({ vue, ui, features, protocol })

/**
 * 等价于 `ChatInfoSidebar` 里的渲染位：`<ExtensionSlot name="right" :scope="…" />`。
 * scope 写成固定值，好在卡片上断言「宿主传进来的 props 生效」。
 */
const RightPanelHost: Component = defineComponent({
  name: 'RightPanelHost',
  setup: () => () =>
    h(ExtensionSlot, { name: 'right', scope: { sessionId: 's-scope', runnerAlive: true, refreshTick: 0 } }),
})

let host: ExtensionHost
let registry: ExtensionRegistry

function mountRightPanel(): ReturnType<typeof mount> {
  return mount(RightPanelHost, {
    global: { provide: { [BrocaExtensionsKey as symbol]: registry } },
  })
}

beforeEach(() => {
  providePlatform(createMockPlatform())
  host = createExtensionHost({
    platform: createMockPlatform(),
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: uiPort,
    sharedGlobals: globals,
    screenHost: true,
  })
  registry = host.registry
})

afterEach(() => {
  host.disposeAll()
  resetPlatformForTests()
})

describe('message-stats extension activation', () => {
  it('registers exactly one `right` slot contribution', async () => {
    await expect(host.activate(extension, manifest)).resolves.toBe(true)

    const entries = registry.contributionsFor('right')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ extensionId: 'message-stats', id: 'message-stats-card' })
  })

  it('renders the card in the right sidebar and forwards the slot scope as props', async () => {
    await host.activate(extension, manifest)
    const wrapper = mountRightPanel()
    await flushPromises()

    expect(wrapper.find('[data-testid="message-stats-card"]').exists()).toBe(true)
    // 标题栏来自 `@broca/ui` 的 `UiPanel`（扩展不再持有面板形态样式），testid 不变。
    expect(wrapper.get('[data-testid="panel-title-message-stats"]').text()).toBe('Message Statistics')
    expect(wrapper.get('[data-testid="panel-title-message-stats"]').classes()).toContain('ui-panel__title')
    // scope 真的到了卡片：`sessionId` 落到 props 上（否则卡片永远显示 0）。
    const card = wrapper.findComponent({ name: 'MessageStatsCard' })
    expect(card.props('sessionId')).toBe('s-scope')

    wrapper.unmount()
  })

  it('disabling the extension removes the card from the sidebar', async () => {
    await host.activate(extension, manifest)
    const wrapper = mountRightPanel()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-stats-card"]').exists()).toBe(true)

    // 停用 → 贡献撤销 → 卡片消失（不是「留着但点了没反应」）。
    await host.setEnabled('message-stats', false)
    await nextTick()
    await flushPromises()
    expect(registry.contributionsFor('right')).toHaveLength(0)
    expect(wrapper.find('[data-testid="message-stats-card"]').exists()).toBe(false)

    // 再启用 → 卡片回来（同一个 registry，无需重建宿主）。
    await host.setEnabled('message-stats', true)
    await nextTick()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-stats-card"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('manifest is a valid builtin manifest for every declared host on the current api version', () => {
    const parsed = parseExtensionManifest(manifest)
    expect(parsed.apiVersion).toBe(EXTENSION_API_VERSION)
    expect(parsed.id).toBe('message-stats')
    expect(parsed.loading).toBe('builtin')
    expect(parsed.hosts).toEqual(['web', 'vscode', 'tui'])
    // 卡片与它的取数端点同属本扩展：`backend.entry` 存在（设置页 has_backend 由此为 true），
    // `prefix` 是 `/session` —— 少了它最终 URL 会变成 `/api/{session_id}/stats`，三端全 404。
    expect(parsed.backend).toEqual({ entry: 'backend/extension.py', prefix: '/session' })
  })
})
