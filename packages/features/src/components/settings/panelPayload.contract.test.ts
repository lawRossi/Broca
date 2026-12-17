/**
 * 回归：面板上送的 payload 必须可 **结构化克隆**。
 *
 * 背景（真实故障）：设置页 LLM 面板把 `buildLLMWireConfig()` 的浅拷贝直接上送，
 * payload 的下挂对象仍是 Vue reactive **Proxy**。
 *   - Web 走 axios → `JSON.stringify` 对 Proxy 透明 → 保存成功；
 *   - VS Code webview 只能 `postMessage`（structured clone）→ Proxy 不可克隆 →
 *     `DataCloneError: #<Object> could not be cloned.` → 请求根本没发出，
 *     用户看到「保存失败」，而 web 端同样的操作没问题。
 *
 * 所以这条契约不是为了「panel 走了哪个函数」，而是为了「payload 越过 IPC 边界时
 * 还活着」。断言只用 `structuredClone` —— 谁把 Proxy 泄漏进来就变红，不管它来自
 * ref / reactive / 手写嵌套对象。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import {
  LLM_DEFAULT_KEY,
  providePlatform,
  resetPlatformForTests,
  type GeneralConfig,
  type LLMProviderConfig,
  type LLMWireConfig,
  type McpConfig,
  type ToolPermissionConfig,
} from '@broca/protocol'
import { createTestPlatform } from '../../stores/testPlatform.ts'
import ClientConfigPanel from './ClientConfigPanel.vue'
import GeneralConfigPanel from './GeneralConfigPanel.vue'
import LLMConfigPanel from './LLMConfigPanel.vue'
import ToolPermissionPanel from './ToolPermissionPanel.vue'
import McpConfigPanel from './McpConfigPanel.vue'
import type { ClientPreferences } from './clientPreferences.ts'

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => resetPlatformForTests())

function expectCloneable(payload: unknown): void {
  expect(payload).toBeDefined()
  expect(() => structuredClone(payload)).not.toThrow()
  // 塔尖上的 plain 检查：Proxy 连 JSON 往返都会保留，只有 structuredClone 会拦它，
  // 这里再断言一次「克隆结果与原值深等」，避免 payload 形状被悄悄改变。
  expect(structuredClone(payload)).toEqual(JSON.parse(JSON.stringify(payload)))
}

const openai: LLMProviderConfig = {
  base_url: 'https://api.openai.com/v1',
  api_key: 'sk-test',
  models: {
    fast: { model: 'gpt-4o-mini', extra_body: { thinking: { budget: 1024 } }, meta: { modality: { text: '' } } },
  },
}
const llm: LLMWireConfig = { openai, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } }
const general: GeneralConfig = {
  log_level: 'INFO',
  execution: { llm_retry_delay: 3, agent_pause_enabled: true },
  storage: {
    backend: 'cloudflare',
    cloudflare_account_id: 'acc',
    cloudflare_access_key_id: 'ak',
    cloudflare_secret_access_key: 'sk',
  },
}
const tools: ToolPermissionConfig = { tools: { bash: 'ask', read_file: 'allow' } }
const mcp: McpConfig = { demo: { url: 'https://mcp.example.com', headers: { Authorization: 'Bearer x' } } }

describe('面板 payload 的结构化克隆契约（VS Code webview 走 structured clone）', () => {
  it('基础配置 payload 可结构化克隆', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general, requestSave } })
    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/agent.log')
    await nextTick()
    await wrapper.find('[data-testid="general-save"]').trigger('click')
    expectCloneable(requestSave.mock.calls[0]?.[0])
  })

  it('LLM 配置 payload 可结构化克隆（含嵌套 models / extra_body / __default__）', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: llm, requestSave } })
    // 提供商卡片默认收起，先展开再改 api_key。
    await wrapper.get('[data-testid="llm-provider-toggle-openai"]').trigger('click')
    await nextTick()
    const apiKeyInput = wrapper.findAll('input[type="password"]')[0]
    if (!apiKeyInput) throw new Error('provider input not found')
    await apiKeyInput.setValue('changed-key')
    await nextTick()
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const payload = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expectCloneable(payload)
    expect(payload[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'fast' })
    expect((payload.openai as LLMProviderConfig).api_key).toBe('changed-key')
    expect((payload.openai as LLMProviderConfig).models.fast.extra_body).toEqual({ thinking: { budget: 1024 } })
  })

  it('工具权限 payload 可结构化克隆', async () => {
    const requestSave = vi.fn(async (_next: ToolPermissionConfig) => {})
    const wrapper = mount(ToolPermissionPanel, { props: { modelValue: tools, requestSave } })
    await wrapper.findAllComponents({ name: 'UiSelect' })[0]!.vm.$emit('update:modelValue', 'forbidden')
    await nextTick()
    await wrapper.find('[data-testid="tool-permission-save"]').trigger('click')
    expectCloneable(requestSave.mock.calls[0]?.[0])
  })

  it('MCP 配置 payload 可结构化克隆（含 headers 嵌套对象）', async () => {
    const requestSave = vi.fn(async (_next: McpConfig) => {})
    const wrapper = mount(McpConfigPanel, { props: { modelValue: mcp, requestSave } })
    await wrapper.find('input[placeholder="如 https://api.example.com/mcp"]').setValue('https://mcp2.example.com')
    await nextTick()
    await wrapper.find('[data-testid="mcp-save"]').trigger('click')
    expectCloneable(requestSave.mock.calls[0]?.[0])
  })

  it('客户端偏好 payload 可结构化克隆', async () => {
    const requestSave = vi.fn(async (_next: ClientPreferences) => {})
    const wrapper = mount(ClientConfigPanel, { props: { displayMode: 'concise', requestSave } })
    await wrapper.findAllComponents({ name: 'UiSelect' })[1]!.vm.$emit('update:modelValue', 'detail')
    await nextTick()
    await wrapper.find('[data-testid="client-save"]').trigger('click')
    expectCloneable(requestSave.mock.calls[0]?.[0])
  })
})
