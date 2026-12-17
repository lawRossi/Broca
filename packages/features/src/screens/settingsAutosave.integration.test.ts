/**
 * 组合挂载：真实 `SettingsWorkspace` + 真实 `useSettingsWorkspace`（真实 store）。
 *
 * 前面的单测各自只钉一环（面板 / composable / store），而用户真正经历的链路是：
 *   改一个字段 → 防抖 → 面板 requestSave → 绑定层 → store → apiClient → 后端
 * 以及反方向：后端失败 → store 抛出 → 面板显示「保存失败」并保持 dirty。
 *
 * 这里同时钉住两件线上真出过问题的事：
 *   1. 上送的 payload 必须可 **结构化克隆**（VS Code webview 用 structured clone，
 *      Vue reactive Proxy 会让 `postMessage` 抛 DataCloneError → 保存整个失败）；
 *   2. 自动保存成功后用户**看得见**提示（状态行 + toast），失败时看不到「已保存」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { BrocaCapabilitiesKey } from '@broca/ui'
import { LLM_DEFAULT_KEY, providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import SettingsWorkspace from './SettingsWorkspace.vue'
import { useSettingsWorkspace } from './useSettingsWorkspace.ts'
import type { SettingsWorkspaceBinding, SettingsWorkspaceHandlers } from './useSettingsWorkspace.ts'

let platform: TestPlatform
const mounted: Array<{ unmount(): void }> = []

const LLM_CONFIG = {
  openai: {
    base_url: 'https://api.openai.com/v1',
    api_key: 'sk-original',
    models: { fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } } } },
  },
  [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' },
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  platform = createTestPlatform()
  platform.feedback.info = vi.fn()
  platform.feedback.error = vi.fn()
  platform.feedback.warn = vi.fn()
  providePlatform(platform)
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  resetPlatformForTests()
})

function listeners(handlers: SettingsWorkspaceHandlers): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, fn]) => [`on${name.charAt(0).toUpperCase()}${name.slice(1)}`, fn]),
  )
}

/** 模拟宿主（`Settings.vue` / `App.vue`）：`v-bind="workspaceProps" v-on="workspaceHandlers"`。 */
function mountHost(): SettingsWorkspaceBinding {
  let binding: SettingsWorkspaceBinding | undefined
  const Host = defineComponent({
    setup() {
      binding = useSettingsWorkspace({})
      return () => h(SettingsWorkspace, { ...binding!.workspaceProps, ...listeners(binding!.workspaceHandlers) })
    },
  })
  mounted.push(
    mount(Host, {
      attachTo: document.body,
      global: { provide: { [BrocaCapabilitiesKey as symbol]: { has: () => true } } },
    }),
  )
  if (!binding) throw new Error('composable was not mounted')
  return binding
}

function apiClientSpy(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(platform.apiClient, 'call').mockImplementation((async (op: string, params: unknown) => {
    switch (op) {
      case 'getGeneralConfig':
        return { log_level: 'INFO', log_file: '/tmp/a.log' }
      case 'getLLMConfig':
        return JSON.parse(JSON.stringify(LLM_CONFIG))
      case 'getToolPermissionConfig':
        return { tools: { bash: 'ask' } }
      case 'getMcpConfig':
        return {}
      case 'saveGeneralConfig':
      case 'saveLLMConfig':
      case 'saveToolPermissionConfig':
      case 'saveMcpConfig':
        return null
      default:
        throw new Error(`unexpected op: ${op} (${JSON.stringify(params)})`)
    }
  }) as never)
}

async function settle(ms = 800): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

/**
 * 提供商卡片里的 API Key 输入（弹窗里也有一个同名密码框，必须按 testid 定位）。
 *
 * 提供商卡片默认收起，所以先点开对应卡片再取输入框。
 */
async function apiKeyInput(): Promise<HTMLInputElement> {
  if (!document.querySelector('[data-testid="llm-provider-body-openai"]')) {
    const toggle = document.querySelector<HTMLButtonElement>('[data-testid="llm-provider-toggle-openai"]')
    if (!toggle) throw new Error('LLM provider toggle not mounted')
    toggle.click()
    await flushPromises()
  }
  const input = document.querySelector<HTMLInputElement>('[data-testid="llm-api-key-openai"] input')
  if (!input) throw new Error('LLM provider api_key input not mounted')
  return input
}

const saveCall = (call: ReturnType<typeof apiClientSpy>) =>
  call.mock.calls.find((args: unknown[]) => args[0] === 'saveLLMConfig') as [string, { config: unknown }] | undefined

describe('设置页自动保存（真实链路：面板 → 绑定层 → store → api）', () => {
  it('改 LLM api_key 后不点按钮即落盘，payload 可结构化克隆，并给出成功提示', async () => {
    const call = apiClientSpy()
    mountHost()
    await flushPromises()
    call.mockClear()

    const apiKey = await apiKeyInput()
    apiKey.value = 'sk-live'
    apiKey.dispatchEvent(new Event('input'))
    await flushPromises()

    // 防抖窗口内不动：此时还不该发请求（避免把半截输入落盘）。
    expect(saveCall(call)).toBeUndefined()

    await settle()
    const saved = saveCall(call)
    expect(saved).toBeDefined()
    const payload = saved![1].config as Record<string, unknown>
    // VS Code webview 的上送也是这份 payload：Proxy 会在 postMessage 时抛 DataCloneError。
    expect(() => structuredClone(payload)).not.toThrow()
    expect((payload.openai as { api_key: string }).api_key).toBe('sk-live')
    expect(payload[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'fast' })

    // 用户要求「保存成功要有提示」：store 一律静默，由面板弹一条。
    expect(platform.feedback.info).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(platform.feedback.info).mock.calls[0]?.[0])).toContain('LLM 配置已保存')
    expect(document.querySelector('[data-testid="llm-saved"]')?.textContent).toContain('已保存')
  })

  it('保存失败时面板显示失败原因、不显示「已保存」，再改一次即重试成功', async () => {
    const call = apiClientSpy()
    mountHost()
    await flushPromises()

    const failing = vi.spyOn(platform.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op.startsWith('save')) throw new Error('500 internal')
      if (op === 'getLLMConfig') return JSON.parse(JSON.stringify(LLM_CONFIG))
      return {}
    }) as never)
    void call

    const apiKey = await apiKeyInput()
    apiKey.value = 'sk-broken'
    apiKey.dispatchEvent(new Event('input'))
    await settle()

    expect(document.querySelector('[data-testid="llm-save-error"]')?.textContent).toContain('500 internal')
    expect(document.querySelector('[data-testid="llm-saved"]')).toBeNull()
    expect(platform.feedback.error).toHaveBeenCalledWith('保存失败：500 internal')

    failing.mockImplementation((async (op: string) => {
      if (op.startsWith('save')) return null
      if (op === 'getLLMConfig') return JSON.parse(JSON.stringify(LLM_CONFIG))
      return {}
    }) as never)

    apiKey.value = 'sk-fixed'
    apiKey.dispatchEvent(new Event('input'))
    await settle()

    expect(document.querySelector('[data-testid="llm-save-error"]')).toBeNull()
    expect(document.querySelector('[data-testid="llm-saved"]')?.textContent).toContain('已保存')
  })
})
