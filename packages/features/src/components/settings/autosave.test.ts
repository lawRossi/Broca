/**
 * 自动保存的行为回归（五个配置 tab 统一口径）。
 *
 * 覆盖的是**用户能看到的行为**，不是实现细节：
 *   1. 改完不点按钮，防抖窗口过后自己落盘一次（且只一次）；
 *   2. 校验不通过时**不发请求**，状态回到「有未保存的修改」并给出原因；
 *   3. 保存失败时面板显示失败、且**不显示**「已保存」；恢复后再改一次能存上；
 *   4. LLM / MCP 的自动保存**不重置视图态**（展开的卡片不收起、草稿不清空）——
 *      旧实现里 `watch(modelValue)` 无条件 `reset()`，自动保存等于每 800ms 打断一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { nextTick, ref, defineComponent, h } from 'vue'
import {
  LLM_DEFAULT_KEY,
  providePlatform,
  resetPlatformForTests,
  type GeneralConfig,
  type LLMProviderConfig,
  type LLMWireConfig,
  type McpConfig,
} from '@broca/protocol'
import { createTestPlatform, type TestPlatform } from '../../stores/testPlatform.ts'
import GeneralConfigPanel from './GeneralConfigPanel.vue'
import LLMConfigPanel from './LLMConfigPanel.vue'
import McpConfigPanel from './McpConfigPanel.vue'
import ClientConfigPanel from './ClientConfigPanel.vue'
import { SAVE_NOTICE_INTERVAL_MS } from './saveFeedback.ts'
import type { ClientPreferences } from './clientPreferences.ts'

let platform: TestPlatform

beforeEach(() => {
  vi.useFakeTimers()
  platform = createTestPlatform()
  platform.feedback.info = vi.fn()
  platform.feedback.error = vi.fn()
  platform.feedback.warn = vi.fn()
  providePlatform(platform)
})
afterEach(() => {
  vi.useRealTimers()
  resetPlatformForTests()
})

/** 推进防抖窗口并清空微任务（`persist` 内部 await 过 requestSave）。 */
async function settle(ms = 800): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
  await nextTick()
}

/** 提供商卡片默认收起：要编辑卡片内部字段前先点开（幂等）。 */
async function expandProvider(wrapper: VueWrapper, providerId: string): Promise<void> {
  if (wrapper.find(`[data-testid="llm-provider-body-${providerId}"]`).exists()) return
  await wrapper.get(`[data-testid="llm-provider-toggle-${providerId}"]`).trigger('click')
  await nextTick()
}

const general: GeneralConfig = { log_level: 'INFO', log_file: '/tmp/a.log' }

const providerA: LLMProviderConfig = {
  base_url: 'https://api.openai.com/v1',
  api_key: 'sk-a',
  models: { fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } } } },
}
const providerB: LLMProviderConfig = {
  base_url: 'https://api.anthropic.com/v1',
  api_key: 'sk-b',
  models: { slow: { model: 'claude-3', meta: { modality: { text: '' } } } },
}
const llm: LLMWireConfig = {
  openai: providerA,
  anthropic: providerB,
  [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' },
}

describe('自动保存：基础配置', () => {
  it('改完不点按钮，防抖后自己保存一次（且静默成功有提示）', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general, requestSave } })

    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/b.log')
    await nextTick()
    expect(wrapper.find('[data-testid="general-dirty"]').exists()).toBe(true)
    expect(requestSave).not.toHaveBeenCalled()

    await settle()
    expect(requestSave).toHaveBeenCalledTimes(1)
    expect(requestSave.mock.calls[0]?.[0]).toMatchObject({ log_file: '/tmp/b.log' })
    expect(wrapper.find('[data-testid="general-dirty"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="general-saved"]').exists()).toBe(true)
    // 成功提示必须出现（用户要求「保存成功要有提示」）。
    expect(platform.feedback.info).toHaveBeenCalledTimes(1)
  })

  it('连续编辑只落一次；成功提示按 4s 限流（不刷屏）', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general, requestSave } })
    const input = wrapper.find('[data-testid="general-log-file"] input')

    await input.setValue('/tmp/1.log')
    await settle(400)
    await input.setValue('/tmp/2.log')
    await settle(400)
    await input.setValue('/tmp/3.log')
    await settle()

    expect(requestSave).toHaveBeenCalledTimes(1)
    expect(requestSave.mock.calls[0]?.[0]).toMatchObject({ log_file: '/tmp/3.log' })
    expect(platform.feedback.info).toHaveBeenCalledTimes(1)

    // 第二次自动保存落在限流窗口内：状态行仍更新，但不再弹第二条 toast。
    await input.setValue('/tmp/4.log')
    await settle(SAVE_NOTICE_INTERVAL_MS - 1000)
    expect(requestSave).toHaveBeenCalledTimes(2)
    expect(platform.feedback.info).toHaveBeenCalledTimes(1)
  })

  it('校验不通过时不发请求，状态回到「有未保存的修改」并给出原因', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, {
      props: { modelValue: { ...general, log_level: 'VERBOSE' }, requestSave },
    })
    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/c.log')
    await settle()

    expect(requestSave).not.toHaveBeenCalled()
    const dirty = wrapper.find('[data-testid="general-dirty"]')
    expect(dirty.exists()).toBe(true)
    expect(dirty.text()).toContain('log_level')
  })

  it('保存失败：显示失败原因、不显示「已保存」；下一次编辑重试成功', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig): Promise<void> => {
      throw new Error('500 internal')
    })
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general, requestSave } })

    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/fail.log')
    await settle()

    expect(wrapper.find('[data-testid="general-save-error"]').text()).toContain('500 internal')
    expect(wrapper.find('[data-testid="general-saved"]').exists()).toBe(false)
    expect(platform.feedback.error).toHaveBeenCalledWith('保存失败：500 internal')

    requestSave.mockImplementation(async (_next: GeneralConfig) => {})
    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/retry.log')
    await settle()

    expect(requestSave).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="general-save-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="general-saved"]').exists()).toBe(true)
  })
})

describe('自动保存：LLM 配置', () => {
  it('改 api_key 后防抖自动保存，并把 __default__ 一起上送', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: llm, requestSave } })
    await expandProvider(wrapper, 'openai')
    const apiKeyInput = wrapper.findAll('input[type="password"]')[0]
    if (!apiKeyInput) throw new Error('provider input not found')

    await apiKeyInput.setValue('sk-new')
    await settle()

    expect(requestSave).toHaveBeenCalledTimes(1)
    const payload = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect(payload[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'fast' })
    expect((payload.openai as LLMProviderConfig).api_key).toBe('sk-new')
  })

  it('自动保存后的回灌不重置视图态：展开的卡片仍展开、草稿不丢', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    // 用真实父组件承载 props 回灌：保存成功后把同一份配置写回 modelValue，
    // 这就是宿主 refresh() 之后面板遇到的情况。
    const Host = defineComponent({
      setup() {
        const model = ref<LLMWireConfig>(llm)
        return { model, requestSave }
      },
      render() {
        return h(LLMConfigPanel, {
          modelValue: this.model,
          requestSave: async (value: LLMWireConfig) => {
            await this.requestSave(value)
            this.model = value as LLMWireConfig
          },
        })
      },
    })
    const wrapper = mount(Host)

    // 提供商卡片默认全部收起，逐个展开后自动保存的回灌不应把展开态收回去。
    const expandedCount = () =>
      ['openai', 'anthropic'].filter((id) => wrapper.find(`[data-testid="llm-provider-body-${id}"]`).exists()).length
    expect(expandedCount()).toBe(0)
    await expandProvider(wrapper, 'openai')
    await expandProvider(wrapper, 'anthropic')
    const before = expandedCount()
    expect(before).toBe(2)

    const apiKeyInput = wrapper.findAll('input[type="password"]')[0]
    if (!apiKeyInput) throw new Error('provider input not found')
    await apiKeyInput.setValue('sk-echo')
    await settle()

    expect(requestSave).toHaveBeenCalledTimes(1)
    expect(expandedCount()).toBe(before)
  })

  it('extra_body 弹窗里未写完的 JSON 不会落盘（确定时报错，配置与保存都不动）', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: llm, requestSave } })
    await expandProvider(wrapper, 'openai')
    // 单元格只剩弹窗入口按钮（原来是内联 textarea），点开后在弹窗里编辑。
    await wrapper.get('[data-testid="llm-extra-body-fast"]').trigger('click')
    await nextTick()
    const extraBody = wrapper.find('[data-testid="llm-extra-body-input"] textarea')
    if (!extraBody.exists()) throw new Error('extra_body textarea not found')

    await extraBody.setValue('{"thinking": ')
    await wrapper.get('[data-testid="llm-extra-body-confirm"]').trigger('click')
    await nextTick()

    // 非法 JSON：弹窗不关（有 role=alert 报错）、配置不变、也不触发自动保存。
    const alert = wrapper.find('[data-testid="llm-extra-body-dialog"] .broca-llm__error')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('不是合法 JSON')
    expect(wrapper.find('[data-testid="llm-dirty"]').exists()).toBe(false)
    await settle()
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('自动保存：MCP 配置', () => {
  it('改字段后自动保存，回灌不收起已展开的服务器', async () => {
    const requestSave = vi.fn(async (_next: McpConfig) => {})
    const model = ref<McpConfig>({
      demo: { url: 'https://mcp.example.com' },
      other: { url: 'https://mcp2.example.com' },
    })
    const Host = defineComponent({
      setup() {
        return { model, requestSave }
      },
      render() {
        return h(McpConfigPanel, {
          modelValue: this.model,
          requestSave: async (value: McpConfig) => {
            await this.requestSave(value)
            this.model = value as McpConfig
          },
        })
      },
    })
    const wrapper = mount(Host)
    expect(wrapper.findAll('[data-testid="mcp-server"]').length).toBe(2)

    const urlInput = wrapper.find('[data-testid="mcp-server"] input[placeholder="如 https://api.example.com/mcp"]')
    await urlInput.setValue('https://mcp.example.com/v2')
    await settle()

    expect(requestSave).toHaveBeenCalledTimes(1)
    // 两个卡片仍在（回灌没有把 expanded 重置成空 / 只有第一个）。
    expect(wrapper.findAll('[data-testid="mcp-server"]').length).toBe(2)
    expect(wrapper.find('[data-testid="mcp-dirty"]').exists()).toBe(false)
  })
})

describe('自动保存：客户端', () => {
  it('切换显示模式后自动保存（静默 + 状态行显示已保存）', async () => {
    const requestSave = vi.fn(async (_prefs: ClientPreferences) => {})
    const wrapper = mount(ClientConfigPanel, { props: { displayMode: 'concise', requestSave } })

    await wrapper.findAllComponents({ name: 'UiSelect' })[1]!.vm.$emit('update:modelValue', 'detail')
    await nextTick()
    expect(wrapper.find('[data-testid="client-dirty"]').exists()).toBe(true)

    await settle()
    expect(requestSave).toHaveBeenCalledTimes(1)
    expect(requestSave.mock.calls[0]?.[0]).toEqual({ displayMode: 'detail' })
    expect(wrapper.find('[data-testid="client-saved"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="client-dirty"]').exists()).toBe(false)
  })
})
