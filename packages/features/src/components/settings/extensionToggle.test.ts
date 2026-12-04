/**
 * Task 5.2 — 开关 → 贡献立刻消失（端到端语义，但停在组件 + 真实宿主的边界上）。
 *
 * 这是用户唯一会亲手验证的那条路径：点开关，聊天页的 🔍 立刻没了；再点回来，🔍 回来。
 * 两半都容易假绿，所以两半都断言：
 * - UI 侧：`ExtensionsPanel` 的开关 emit 出正确的 `(id, enabled)`；
 * - 宿主侧：`ExtensionHost` 的贡献表里那一条真的被加回 / 摘掉。
 *
 * 乐观更新与失败回弹在共享 store（`createExtensionSettingsState`）里，本文件用真实实现
 * 而不是替身 —— 「开关失败后条目必须回到原位」正是最容易写错的一步。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import type { ExtensionSummary, PlatformContext } from '@broca/protocol'
import { createExtensionSettingsState } from '../../extensions/state'
import type { ExtensionManifest } from '../../extensions/contract'
import { createExtensionHost } from '../../extensions/host'
import { createNavigation } from '../../navigation'
import ExtensionsPanel from './ExtensionsPanel.vue'

const MANIFEST: ExtensionManifest = {
  id: 'message-search',
  name: '消息搜索',
  version: '1.0.0',
  apiVersion: 1,
  loading: 'builtin',
}

function summary(overrides: Partial<ExtensionSummary> = {}): ExtensionSummary {
  return {
    id: 'message-search',
    name: '消息搜索',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web'],
    description: '',
    enabled: true,
    error: null,
    has_backend: true,
    has_config: false,
    ...overrides,
  }
}

/**
 * `feedback` 可注入：失败回流的断言要能 spy 到 `error()`，而默认的空实现是个黑盒。
 * 其余字段仍是替身 —— 本文件只关心「开关 → 贡献 / 列表 / 提示」这条链。
 */
function platformWith(
  call: PlatformContext['apiClient']['call'],
  feedback: PlatformContext['feedback'] = { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
): PlatformContext {
  return {
    platform: 'web',
    apiClient: { call } as unknown as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback,
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: false,
      screenCapture: false,
    },
  }
}

/** 真实宿主 + 真实 store + 真实面板：只有 HTTP 是假的。 */
async function harness(call: PlatformContext['apiClient']['call'], feedback?: PlatformContext['feedback']) {
  // 宿主与 store 共用同一个 platform：反馈对象只有一个，spy 才不会被分身骗过。
  const platform = platformWith(call, feedback)
  const host = createExtensionHost({
    platform,
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    sharedGlobals: () => ({ vue }),
    screenHost: false,
  })
  await host.activate(
    {
      activate: (context) => {
        context.contributions.slot('header-actions', defineComponent({ setup: () => () => h('button', '🔍') }))
      },
    },
    MANIFEST,
  )
  const state = createExtensionSettingsState({ host, platform })
  state.summaries.value = [summary()]
  return { host, state }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('extension toggle', () => {
  it('toggling_off_removes_entry_immediately', async () => {
    const call = vi.fn(async () => ({ id: 'message-search', enabled: false, restartRequired: true }))
    const { host, state } = await harness(call as unknown as PlatformContext['apiClient']['call'])
    const wrapper = mount(ExtensionsPanel, {
      props: { extensions: state.rows.value },
      attrs: {
        onToggle: (id: string, enabled: boolean) => {
          void state.setEnabled(id, enabled)
        },
      },
    })

    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
    await wrapper.find('[data-testid="extension-toggle"]').trigger('click')
    await nextTick()

    // 入口消失（聊天页的 🔍 就是这条 slot 贡献）…
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(0)
    // …只写一次后端，且写的是「关」。
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith('setExtensionEnabled', { extensionId: 'message-search', enabled: false })
  })

  it('reports backend error from PUT response', async () => {
    // G4：`PUT` 200 但 `applied:false` + `error` —— 后端没装到位，UI 必须当场说原因并回滚开关，
    // 否则用户看到的是一个「关掉了」的开关和一个照样在跑的 `/api`。
    const call = vi.fn(async () => ({
      id: 'message-search',
      enabled: false,
      restartRequired: false,
      applied: false,
      error: 'import failed: boom',
    }))
    const feedback = { success() {}, info() {}, warn() {}, error: vi.fn(), confirm: async () => true }
    const { host, state } = await harness(call as unknown as PlatformContext['apiClient']['call'], feedback)

    await state.setEnabled('message-search', false)

    expect(feedback.error).toHaveBeenCalledWith('import failed: boom')
    // 宿主贡献回到原位（列表状态也要跟着回到 active，而不是停在 failed/disabled）。
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
    expect(state.rows.value[0]?.status).toBe('active')
    expect(state.rows.value[0]?.enabled).toBe(true)
  })

  it('hint tells users toggles are immediate', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: [] } })
    const hint = wrapper.find('[data-testid="extensions-hint"]').text()
    expect(hint).toContain('无需重启')
    // 旧文案的反向断言：这句话说的正好是相反的（后端路由要重启才生效）。
    expect(hint).not.toContain('需重启服务生效')
  })

  it('toggle_failure_rolls_back_switch', async () => {
    const call = vi.fn(async () => {
      throw new Error('PUT 500')
    })
    const { host, state } = await harness(call as unknown as PlatformContext['apiClient']['call'])
    const wrapper = mount(ExtensionsPanel, {
      props: { extensions: state.rows.value },
      attrs: {
        onToggle: (id: string, enabled: boolean) => {
          void state.setEnabled(id, enabled).catch(() => undefined)
        },
      },
    })

    await wrapper.find('[data-testid="extension-toggle"]').trigger('click')
    await nextTick()

    // 失败即回弹：贡献回来了、行仍是「已启用」，面板不会停在一个没保存的状态上。
    // 回弹跨了两次 `await`（写后端 + 撤销），断言用 waitFor 而不是 `nextTick`：
    // 这里要证明的是「最终回到原状」，不是「某个微任务时刻的中间态」。
    await vi.waitFor(() => {
      expect(state.rows.value[0]?.status).toBe('active')
    })
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
    expect(state.rows.value[0]?.enabled).toBe(true)
  })
})
