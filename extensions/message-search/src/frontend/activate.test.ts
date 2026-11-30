/**
 * Task 3.3 — 消息搜索扩展的激活契约。
 *
 * 这里钉的不是「弹窗长什么样」（那是 `chatSearchResults.test.ts` / `dialog.test.ts` 的事），
 * 而是「注册之后用户点 🔍 能看到弹窗，扩展被移除后弹窗和 action 一起消失」—— 这两条只有
 * 真的把贡献点挂到 registry 上、真的 mount 出来才证明得了。
 *
 * 为什么需要 pinia：`SearchRoot` 从共享 store 读 `sessionId` / `agents` / `mobile`（唯一的
 * store 耦合点）。测试里注入一个**独立**的 pinia 实例，生产里注入的是宿主那一个；store 的
 * 读法不受影响。`@broca/protocol` 的 `providePlatform` 提供内存平台上下文（无网络/端口）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, type Component } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import { providePlatform, resetPlatformForTests, type Message } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import * as features from '@broca/features'
import {
  BrocaChatActionsKey,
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

/** 只渲染 `dialogs` slot 的最小宿主：等价于 `ChatWorkspace` 里的 `<ExtensionSlot name="dialogs" />`。 */
const DialogsHost: Component = defineComponent({
  name: 'DialogsHost',
  setup: () => () => h(ExtensionSlot, { name: 'dialogs' }),
})

/** 只渲染 `header-actions` slot 的最小宿主：等价于 `ChatWorkspace` 头部那个槽。 */
const HeaderHost: Component = defineComponent({
  name: 'HeaderHost',
  setup: () => () => h(ExtensionSlot, { name: 'header-actions' }),
})

let host: ExtensionHost
let registry: ExtensionRegistry

/**
 * `attachTo: document.body` 不是可有可无的：`ChatSearchDialog` 的 Esc 走的是
 * `window.addEventListener('keydown', …)`，而**游离节点的事件不会冒泡到 window**，
 * 只有真挂到文档里的元素才会。不加这一行，「Esc 关闭」在任何 harness 里都是假绿。
 */
function mountDialogs(): ReturnType<typeof mount> {
  return mount(DialogsHost, {
    attachTo: document.body,
    global: {
      plugins: [createPinia()],
      provide: { [BrocaExtensionsKey as symbol]: registry },
    },
  })
}

function mountHeader(): ReturnType<typeof mount> {
  return mount(HeaderHost, {
    global: {
      plugins: [createPinia()],
      // 两个 key 都指向同一个 registry —— 与 `createBrocaPlugin` 提供的一致
      // （🔍 通过 `chatActionFor('search')` 派发，缺了它按钮点了没反应）。
      provide: { [BrocaExtensionsKey as symbol]: registry, [BrocaChatActionsKey as symbol]: registry },
    },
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

describe('message-search extension activation', () => {
  it('registers the search chat action and exactly one dialogs contribution', async () => {
    await expect(host.activate(extension, manifest)).resolves.toBe(true)

    expect(registry.chatActionFor('search')).toBeTypeOf('function')
    const dialogs = registry.contributionsFor('dialogs')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]).toMatchObject({ extensionId: 'message-search', id: 'search-dialog' })
  })

  it('search_action_opens_dialog_and_is_revocable', async () => {
    await host.activate(extension, manifest)
    const wrapper = mountDialogs()
    await flushPromises()

    // 注册了但没有点 🔍 → 页面上没有弹窗（slot 贡献本身不渲染任何包裹元素）。
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    // 点 🔍（`ChatWorkspace` 派发 chatAction('search')）→ 弹窗出现。
    registry.chatActionFor('search')!({} as Message)
    await nextTick()
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('消息搜索')
    expect(wrapper.find('[data-testid="search-keyword"]').exists()).toBe(true)

    // 移除扩展：action 与 dialogs 贡献一起撤销，弹窗随之消失。
    registry.removeExtension('message-search')
    await nextTick()
    expect(registry.chatActionFor('search')).toBeUndefined()
    expect(registry.contributionsFor('dialogs')).toHaveLength(0)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('closing the dialog lets the next 🔍 open it again', async () => {
    await host.activate(extension, manifest)
    const wrapper = mountDialogs()
    await flushPromises()

    registry.chatActionFor('search')!({} as Message)
    await nextTick()
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    // Esc / 关闭：扩展持有的 `opened` 必须同步回 false，否则第二次点 🔍 没有状态变化。
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    registry.chatActionFor('search')!({} as Message)
    await nextTick()
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('the 🔍 entry is an extension contribution, so disabling removes it (Task 5.2)', async () => {
    await host.activate(extension, manifest)
    const wrapper = mountHeader()
    await flushPromises()

    // 入口本身由扩展贡献（`order: -1` 让它排在 📂 之前，与迁移前的顺序一致）。
    const entries = registry.contributionsFor('header-actions')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ extensionId: 'message-search', id: 'search-entry', order: -1 })
    const button = wrapper.get('[data-testid="open-search"]')
    expect(button.text()).toBe('🔍')
    // 类名契约与宿主图标按钮一致（视觉不回退）。
    expect(button.classes()).toEqual(expect.arrayContaining(['ui-button--text', 'broca-chat-workspace__icon-button']))

    // 点它 → 走自己注册的 chatAction，弹窗打开。
    const dialog = mountDialogs()
    await button.trigger('click')
    await nextTick()
    await flushPromises()
    expect(dialog.find('[role="dialog"]').exists()).toBe(true)

    // 停用扩展 → 入口消失（不是「点了没反应」）。
    await host.setEnabled('message-search', false)
    await flushPromises()
    expect(registry.contributionsFor('header-actions')).toHaveLength(0)
    expect(wrapper.find('[data-testid="open-search"]').exists()).toBe(false)

    dialog.unmount()
    wrapper.unmount()
  })

  it('manifest is a valid builtin manifest for both hosts on the current api version', () => {
    const parsed = parseExtensionManifest(manifest)
    expect(parsed.apiVersion).toBe(EXTENSION_API_VERSION)
    expect(parsed.id).toBe('message-search')
    expect(parsed.loading).toBe('builtin')
    expect(parsed.hosts).toEqual(['web', 'vscode'])
  })
})
