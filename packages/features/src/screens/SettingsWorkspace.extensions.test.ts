/**
 * Task 2.4 — 插件配置编辑器：组合挂载（真实屏幕 + 真实绑定层）。
 *
 * 前面的测试各自只钉住一环（2.1 按钮、2.2 弹窗、2.3 绑定层），而用户真正经历的链路是
 * 「扩展列表 → 点配置 → 读出文件 → 改一行 → 保存 → 后端收到新值」。本文件把
 * `SettingsWorkspace` 与 `useSettingsWorkspace` 一起挂起来跑这条链路，并用一个「像宿主
 * 那样摊 props/handlers」的父组件模拟 Web / VS Code 的接线方式 ——
 * 也就是说：这一层不改，两个宿主就都不用改。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { BrocaCapabilitiesKey } from '@broca/ui'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import type { ExtensionSettingsRow } from '../extensions/state'
import SettingsWorkspace from './SettingsWorkspace.vue'
import { useSettingsWorkspace } from './useSettingsWorkspace.ts'
import type { SettingsWorkspaceBinding, SettingsWorkspaceHandlers } from './useSettingsWorkspace.ts'

const CONFIG_PATH = '/tmp/broca/extensions/feishu-bridge/configs.json'
const ORIGINAL = '{\n  "socketio_url": "http://127.0.0.1:7300"\n}'
const EDITED = '{\n  "socketio_url": "http://127.0.0.1:7400"\n}'

const TABLE: Record<string, unknown> = {
  getGeneralConfig: { log_level: 'INFO' },
  getLLMConfig: {},
  getToolPermissionConfig: { tools: {} },
  getMcpConfig: {},
  getExtensionConfig: { id: 'feishu-bridge', name: '飞书桥接', path: CONFIG_PATH, content: ORIGINAL },
  saveExtensionConfig: { ok: true },
}

/** 一行有配置文件、一行没有 —— `has_config` 是按钮显隐的唯一依据（G2）。 */
const ROWS: readonly ExtensionSettingsRow[] = [
  {
    id: 'feishu-bridge',
    name: '飞书桥接',
    version: '0.1.0',
    loading: 'external',
    hosts: ['web', 'vscode'],
    description: '飞书消息桥接',
    enabled: true,
    error: null,
    has_backend: true,
    has_config: true,
    status: 'active',
  },
  {
    id: 'message-search',
    name: '消息搜索',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web', 'vscode'],
    description: '会话内消息搜索',
    enabled: true,
    error: null,
    has_backend: false,
    has_config: false,
    status: 'active',
  },
]

/** `v-on="handlers"` 的等价物：Vue 把 `save` 监听成 `onSave`，这里照做。 */
function listeners(handlers: SettingsWorkspaceHandlers): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, fn]) => [`on${name.charAt(0).toUpperCase()}${name.slice(1)}`, fn]),
  )
}

/**
 * 一个「宿主」父组件：`useSettingsWorkspace()` 出状态，然后像 `Settings.vue` /
 * `App.vue` 那样 `v-bind="workspaceProps" v-on="workspaceHandlers"` 摊给共享屏幕。
 */
const mounted: Array<{ unmount(): void }> = []

function mountHost() {
  let binding: SettingsWorkspaceBinding | undefined
  const Host = defineComponent({
    setup() {
      binding = useSettingsWorkspace({ extensions: () => ROWS })
      return () => h(SettingsWorkspace, { ...binding!.workspaceProps, ...listeners(binding!.workspaceHandlers) })
    },
  })
  const wrapper = mount(Host, {
    // 挂到 document 上：jsdom 对**游离**元素不按样式表算 `display`，
    // `isVisible()` 会一直返回 false（我们的弹窗是挂载后才 `v-show` 打开的）。
    attachTo: document.body,
    global: { provide: { [BrocaCapabilitiesKey as symbol]: { has: () => true } } },
  })
  mounted.push(wrapper)
  return {
    wrapper,
    binding(): SettingsWorkspaceBinding {
      if (!binding) throw new Error('composable was not mounted')
      return binding
    },
  }
}

describe('SettingsWorkspace + useSettingsWorkspace（扩展配置编辑器）', () => {
  let ctx: TestPlatform
  let call: MockInstance
  let info: MockInstance

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
    call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (!(op in TABLE)) throw new Error(`unexpected op: ${op}`)
      return TABLE[op]
    }) as never)
    info = vi.spyOn(ctx.feedback, 'info')
  })
  afterEach(() => {
    // `attachTo: document.body` 的挂载不会自动清理，否则 7 个弹窗会跨用例互相干扰。
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    resetPlatformForTests()
  })

  /**
   * 弹窗可见性看**我们自己的** textarea，而不是 `.ui-dialog-overlay`：
   * 设置页里每个配置面板都带一个 `UiDialog`（`v-show` 收起但 DOM 常驻），
   * `find('.ui-dialog-overlay')` 命中的是第一个、不是这一个。
   */
  function dialogVisible(wrapper: ReturnType<typeof mountHost>['wrapper']): boolean {
    return wrapper.find('[data-testid="extension-config-textarea"]').isVisible()
  }

  it('只有 has_config 的行才有配置按钮', async () => {
    const { wrapper } = mountHost()
    await flushPromises()

    const rows = wrapper.findAll('[data-testid="extension-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.find('[data-testid="extension-config"]').exists()).toBe(true)
    // 没有配置文件就没有入口 —— 这是用户三条需求里的第三条。
    expect(rows[1]?.find('[data-testid="extension-config"]').exists()).toBe(false)
  })

  it('点配置打开弹窗并从后端读出该扩展的文件', async () => {
    const { wrapper } = mountHost()
    await flushPromises()
    expect(dialogVisible(wrapper)).toBe(false)

    await wrapper.findAll('[data-testid="extension-row"]')[0]?.find('[data-testid="extension-config"]').trigger('click')
    await flushPromises()

    // 一路走到后端：点的是哪一行，就拉哪一行的文件。
    expect(call.mock.calls).toContainEqual(['getExtensionConfig', { extensionId: 'feishu-bridge' }])
    expect(dialogVisible(wrapper)).toBe(true)
    expect(wrapper.find('[data-testid="extension-config-path"]').text()).toBe(CONFIG_PATH)
    const area = wrapper.find('[data-testid="extension-config-textarea"] textarea').element as HTMLTextAreaElement
    expect(area.value).toBe(ORIGINAL)
  })

  it('编辑并保存走后端', async () => {
    const { wrapper } = mountHost()
    await flushPromises()

    await wrapper.findAll('[data-testid="extension-row"]')[0]?.find('[data-testid="extension-config"]').trigger('click')
    await flushPromises()

    // 用户在 textarea 里改一个值：UiInput → 弹窗 update:content → 屏幕 → 绑定层。
    await wrapper.find('[data-testid="extension-config-textarea"] textarea').setValue(EDITED)
    await flushPromises()

    await wrapper.find('[data-testid="extension-config-save"]').trigger('click')
    await flushPromises()

    // 发出去的必须是**改后**的内容，否则这个按钮等于没接上。
    expect(call.mock.calls).toContainEqual([
      'saveExtensionConfig',
      { extensionId: 'feishu-bridge', content: EDITED },
      { silent: true },
    ])
    expect(info).toHaveBeenCalledWith('配置已保存')
    expect(dialogVisible(wrapper)).toBe(false)
  })
})
