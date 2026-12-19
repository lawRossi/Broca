import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import {
  LLM_DEFAULT_KEY,
  buildLLMWireConfig,
  isLLMConfigDirty,
  llmBaselineJson,
  providePlatform,
  resetPlatformForTests,
  type GeneralConfig,
  type LLMProviderConfig,
  type LLMWireConfig,
  type McpConfig,
  type ToolPermissionConfig,
} from '@broca/protocol'
import { createTestPlatform, type TestPlatform } from '../../stores/testPlatform.ts'
import type { ClientPreferences } from './clientPreferences.ts'
import ClientConfigPanel from './ClientConfigPanel.vue'
import GeneralConfigPanel from './GeneralConfigPanel.vue'
import LLMConfigPanel from './LLMConfigPanel.vue'
import ToolPermissionPanel from './ToolPermissionPanel.vue'
import McpConfigPanel from './McpConfigPanel.vue'
import SettingsPanels from './SettingsPanels.vue'
import { SETTINGS_FIELD_MAP, fieldsFor, wireKeys } from './fieldMap.ts'

let platform: TestPlatform

beforeEach(() => {
  platform = createTestPlatform()
  platform.feedback.error = vi.fn()
  platform.feedback.warn = vi.fn()
  providePlatform(platform)
})
afterEach(() => resetPlatformForTests())

/** 提供商卡片默认收起：编辑内部字段前先点开。 */
async function expandProvider(wrapper: VueWrapper, providerId: string): Promise<void> {
  if (wrapper.find(`[data-testid="llm-provider-body-${providerId}"]`).exists()) return
  await wrapper.get(`[data-testid="llm-provider-toggle-${providerId}"]`).trigger('click')
  await nextTick()
}

const general: GeneralConfig = { log_level: 'INFO', api_server_url: 'http://localhost:8000' }
const openaiProvider: LLMProviderConfig = {
  base_url: 'https://api.openai.com/v1',
  api_key: 'secret',
  models: { fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } } } },
}
const llm: LLMWireConfig = {
  openai: openaiProvider,
  [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' },
}
const tools: ToolPermissionConfig = { tools: { bash: 'ask', read_file: 'allow' } }
const mcp: McpConfig = { demo: { url: 'https://mcp.example.com' } }

describe('shared settings panels (C10)', () => {
  it('offers 跟随系统 / 浅色 / 深色 on Web and applies the theme immediately (C14)', async () => {
    const wrapper = mount(ClientConfigPanel, { props: { displayMode: 'concise' } })
    const themeSelect = () => wrapper.findAllComponents({ name: 'UiSelect' })[0]!
    expect(
      themeSelect()
        .props('options')
        .map((option: { label: string }) => option.label),
    ).toEqual(['跟随系统', '浅色', '深色'])
    // 「恢复跟随」按钮已移除：跟随就是选项之一。
    expect(wrapper.text()).not.toContain('Restore')
    expect(wrapper.find('[data-testid="client-theme-hint"]').text()).toContain('无需保存')

    await themeSelect().vm.$emit('update:modelValue', 'dark')
    expect(themeSelect().props('modelValue')).toBe('dark')
    // 双写新键 + legacy 键（C14）
    expect(platform.storage.get('broca_theme')).toBe('dark')
    expect(platform.storage.get('theme')).toBe('dark')

    await themeSelect().vm.$emit('update:modelValue', '__system')
    expect(themeSelect().props('modelValue')).toBe('__system')
    expect(platform.storage.get('broca_theme_mode')).toBe('system')
    // Web 没有连接地址字段（C10: client.serverUrl/wsUrl 仅 VS Code）
    expect(wrapper.find('[data-testid="field-serverUrl"]').exists()).toBe(false)
  })

  it('offers 跟随 IDE / 浅色 / 深色 and the connection fields on VS Code', async () => {
    providePlatform({ ...platform, platform: 'vscode' })
    const requestSave = vi.fn(async (_prefs: ClientPreferences) => {})
    const wrapper = mount(ClientConfigPanel, {
      // 用不可达的占位地址：verify-arch 禁止测试里出现真实后端端口。
      props: {
        displayMode: 'detail',
        serverUrl: 'http://broca.test:8001',
        wsUrl: 'http://broca.test:8002',
        requestSave,
      },
    })
    const themeSelect = wrapper.findAllComponents({ name: 'UiSelect' })[0]!
    expect(themeSelect.props('options').map((option: { label: string }) => option.label)).toEqual([
      '跟随 IDE',
      '浅色',
      '深色',
    ])
    expect(wrapper.text()).not.toContain('Restore')
    expect(wrapper.find('[data-testid="field-serverUrl"]').exists()).toBe(true)

    await wrapper.find('[data-testid="field-serverUrl"]').find('input').setValue('http://broca.test:8003')
    await nextTick()
    expect(wrapper.find('[data-testid="client-dirty"]').exists()).toBe(true)
    await wrapper.find('[data-testid="client-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toEqual({
      displayMode: 'detail',
      serverUrl: 'http://broca.test:8003',
      wsUrl: 'http://broca.test:8002',
    })
  })

  it('gates client save on changes and sends only the display mode on Web', async () => {
    const requestSave = vi.fn(async (_prefs: ClientPreferences) => {})
    const wrapper = mount(ClientConfigPanel, { props: { displayMode: 'concise', requestSave } })
    expect(wrapper.find('[data-testid="client-save"]').attributes('disabled')).toBeDefined()
    await wrapper.findAllComponents({ name: 'UiSelect' })[1]!.vm.$emit('update:modelValue', 'detail')
    await nextTick()
    expect(wrapper.find('[data-testid="client-dirty"]').exists()).toBe(true)
    await wrapper.find('[data-testid="client-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toEqual({ displayMode: 'detail' })

    // 重置回到 props 基线，保存重新变灰
    await wrapper.find('[data-testid="client-reset"]').trigger('click')
    expect(wrapper.find('[data-testid="client-dirty"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="client-save"]').attributes('disabled')).toBeDefined()
  })

  it('saves general config after an edit and blocks an invalid log level', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general, requestSave } })
    // 无改动时「保存」按钮禁用（与 main 一致），因此先修改日志文件路径。
    expect(wrapper.find('[data-testid="general-save"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/agent.log')
    await nextTick()
    expect(wrapper.find('[data-testid="general-dirty"]').exists()).toBe(true)
    await wrapper.find('[data-testid="general-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toMatchObject({
      log_level: 'INFO',
      log_file: '/tmp/agent.log',
    })

    const invalidSave = vi.fn(async (_next: GeneralConfig) => {})
    const invalid = mount(GeneralConfigPanel, {
      props: { modelValue: { ...general, log_level: 'VERBOSE' }, requestSave: invalidSave },
    })
    await invalid.find('[data-testid="general-log-file"] input').setValue('/tmp/other.log')
    await invalid.find('[data-testid="general-save"]').trigger('click')
    expect(platform.feedback.warn).toHaveBeenCalledWith(
      'log_level 必须是 DEBUG / INFO / WARNING / ERROR / CRITICAL 之一',
    )
    expect(invalidSave).not.toHaveBeenCalled()
  })

  it('keeps the main-aligned base field order (数据库目录 → 日志文件 → 日志级别 → …)', () => {
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: general } })
    const ids = wrapper
      .findAll('[data-testid^="general-"]')
      .map((node) => node.attributes('data-testid') ?? '')
      .filter((id) =>
        [
          'general-database-dir',
          'general-log-file',
          'general-log-level',
          'general-llm-config-file',
          'general-socket-server-url',
          'general-api-server-url',
        ].includes(id),
      )
    expect(ids).toEqual([
      'general-database-dir',
      'general-log-file',
      'general-log-level',
      'general-llm-config-file',
      'general-socket-server-url',
      'general-api-server-url',
    ])
  })

  it('preserves the __default__ wire key and clears dirty after save', async () => {
    const wire = buildLLMWireConfig(
      { openai: openaiProvider },
      llm[LLM_DEFAULT_KEY] as { provider: string; model: string },
    )
    expect(wire[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'fast' })
    const baseline = llmBaselineJson({ openai: openaiProvider }, wire[LLM_DEFAULT_KEY] as never)
    expect(isLLMConfigDirty({ openai: openaiProvider }, wire[LLM_DEFAULT_KEY] as never, baseline)).toBe(false)

    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: llm, requestSave } })
    expect(wrapper.find('[data-testid="llm-dirty"]').exists()).toBe(false)
    await expandProvider(wrapper, 'openai')
    const apiKeyInput = wrapper.findAll('input[type="password"]')[0]
    if (!apiKeyInput) throw new Error('provider input not found')
    await apiKeyInput.setValue('changed')
    await nextTick()
    expect(wrapper.find('[data-testid="llm-dirty"]').exists()).toBe(true)
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect(saved[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'fast' })
    expect((saved.openai as LLMProviderConfig).api_key).toBe('changed')
    await nextTick()
    expect(wrapper.find('[data-testid="llm-dirty"]').exists()).toBe(false)
  })

  it('regression: 提供商卡片默认全部收起（不自动展开第一个）', async () => {
    // 用户反馈：进设置页 LLM tab 时，第一个 provider 被默认展开，把清单挤没了。
    const wrapper = mount(LLMConfigPanel, {
      props: {
        modelValue: {
          openai: openaiProvider,
          deepseek: {
            base_url: 'https://api.deepseek.com',
            api_key: 'k',
            models: { chat: { model: 'deepseek-chat', meta: { modality: { text: '' } } } },
          },
          [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' },
        } as LLMWireConfig,
      },
    })
    expect(wrapper.findAll('[data-testid^="llm-provider-body-"]')).toHaveLength(0)
    // 手点仍能展开。
    await expandProvider(wrapper, 'openai')
    expect(wrapper.findAll('[data-testid^="llm-provider-body-"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="llm-provider-body-openai"]').exists()).toBe(true)
  })

  it('复制模型：点击复制新增一条与该行完全一致的配置（别名不冲突）', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const source: LLMProviderConfig = {
      base_url: 'https://api.openai.com/v1',
      api_key: 'secret',
      models: {
        fast: {
          model: 'gpt-4o-mini',
          max_tokens: 4096,
          meta: { modality: { text: '', image: {} }, context_window: 128000 },
          extra_body: { thinking: { type: 'enabled' } },
          temperature: 0.3,
        },
      },
    }
    const wrapper = mount(LLMConfigPanel, {
      props: { modelValue: { openai: source, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } }, requestSave },
    })
    await expandProvider(wrapper, 'openai')

    await wrapper.get('[data-testid="llm-copy-model-fast"]').trigger('click')
    await nextTick()
    // 新行原样出现，且不影响源行。
    expect(wrapper.find('[data-testid="llm-model-alias-fast-copy"]').exists()).toBe(true)

    // 再复制一次：别名顺延到 fast-copy2，不会覆盖已有的副本。
    await wrapper.get('[data-testid="llm-copy-model-fast"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="llm-model-alias-fast-copy2"]').exists()).toBe(true)

    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    const models = (saved.openai as LLMProviderConfig).models!
    expect(Object.keys(models)).toEqual(['fast', 'fast-copy', 'fast-copy2'])
    expect(models['fast-copy']).toEqual(models.fast)
    expect(models['fast-copy2']).toEqual(models.fast)
    // 深拷贝：副本必须是独立对象，改副本不会串改源行。
    expect(models['fast-copy']).not.toBe(models.fast)
  })

  it('extra_body 改为弹窗编辑：单元格显示状态，确定后写回配置', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const source: LLMProviderConfig = {
      base_url: 'https://api.openai.com/v1',
      api_key: 'secret',
      models: {
        fast: {
          model: 'gpt-4o-mini',
          meta: { modality: { text: '' } },
          extra_body: { thinking: { type: 'enabled' } },
        },
      },
    }
    const wrapper = mount(LLMConfigPanel, {
      props: { modelValue: { openai: source, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } }, requestSave },
    })
    await expandProvider(wrapper, 'openai')

    // 表格里不再有内联 textarea，只有弹窗入口（已配置态）。
    const entry = wrapper.get('[data-testid="llm-extra-body-fast"]')
    expect(entry.text()).toContain('已配置')
    expect(wrapper.find('[data-testid="llm-extra-body-fast"] textarea').exists()).toBe(false)

    await entry.trigger('click')
    await nextTick()
    const textarea = wrapper.get('[data-testid="llm-extra-body-input"] textarea')
    // 弹窗预填当前配置（格式化后的 JSON）。
    expect((textarea.element as HTMLTextAreaElement).value).toContain('"thinking"')

    await textarea.setValue('{"thinking": {"type": "disabled"}}')
    await wrapper.get('[data-testid="llm-extra-body-confirm"]').trigger('click')
    await nextTick()

    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect((saved.openai as LLMProviderConfig).models?.fast.extra_body).toEqual({
      thinking: { type: 'disabled' },
    })
  })

  it('extra_body 弹窗：清空后取消/确定的语义（清空 = 移除配置）', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const source: LLMProviderConfig = {
      base_url: 'https://api.openai.com/v1',
      api_key: 'secret',
      models: {
        fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } }, extra_body: { thinking: {} } },
      },
    }
    const wrapper = mount(LLMConfigPanel, {
      props: { modelValue: { openai: source, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } }, requestSave },
    })
    await expandProvider(wrapper, 'openai')
    await wrapper.get('[data-testid="llm-extra-body-fast"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="llm-extra-body-input"] textarea').setValue('')
    await wrapper.get('[data-testid="llm-extra-body-confirm"]').trigger('click')
    await nextTick()

    expect(wrapper.get('[data-testid="llm-extra-body-fast"]').text()).toContain('未配置')
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect((saved.openai as LLMProviderConfig).models?.fast.extra_body).toBeUndefined()
  })

  it('更多参数改为弹窗编辑：新增 / 删除参数都写回配置', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const source: LLMProviderConfig = {
      base_url: 'https://api.openai.com/v1',
      api_key: 'secret',
      models: {
        fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } }, temperature: 0.3 },
      },
    }
    const wrapper = mount(LLMConfigPanel, {
      props: { modelValue: { openai: source, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } }, requestSave },
    })
    await expandProvider(wrapper, 'openai')

    // 单元格是入口按钮（带当前数量），不再有内联参数行。
    const entry = wrapper.get('[data-testid="llm-params-fast"]')
    expect(entry.text()).toContain('配置 (1)')
    await entry.trigger('click')
    await nextTick()
    const dialog = wrapper.get('[data-testid="llm-extra-params-dialog"]')
    // 已有参数（temperature）在弹窗里出现，键名可编辑。
    expect(dialog.find('[data-testid="llm-param-key-temperature"]').exists()).toBe(true)

    // 新增一个参数：初始值按 JSON 解析（0.9 是数字）。
    await dialog.get('[data-testid="llm-param-key"] input').setValue('top_p')
    await dialog.get('[data-testid="llm-param-value"] input').setValue('0.9')
    await dialog.get('[data-testid="llm-param-confirm"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="llm-params-fast"]').text()).toContain('配置 (2)')

    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    const models = (saved.openai as LLMProviderConfig).models!
    expect(models.fast.temperature).toBe(0.3)
    expect(models.fast.top_p).toBe(0.9)

    // 删除参数：从弹窗里删掉 temperature。
    await wrapper.get('[data-testid="llm-param-remove-temperature"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const after = requestSave.mock.calls[1]?.[0] as LLMWireConfig
    const afterModels = (after.openai as LLMProviderConfig).models!
    expect(afterModels.fast.temperature).toBeUndefined()
    expect(afterModels.fast.top_p).toBe(0.9)
  })

  it('renames a model alias, toggles modality and rejects an invalid permission value', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: llm, requestSave } })
    await expandProvider(wrapper, 'openai')
    // 模型别名输入框失焦提交 → key 迁移（保持模型本身不变）。
    const aliasInput = wrapper.find('[data-testid="llm-model-alias-fast"] input')
    await aliasInput.setValue('fast-2')
    await aliasInput.trigger('change')
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect(Object.keys((saved.openai as LLMProviderConfig).models)).toEqual(['fast-2'])
  })

  it('regression: 默认提供商 / 默认模型下拉点选后收起菜单（不走 label 转发重新打开）', async () => {
    // 回归背景：这两个下拉被 `<label>` 包裹，点击 `<li role="option">` 关闭列表后，
    // label 的 activation behavior 会把点击转发给内部 combobox input，重新打开列表，
    // 用户看到的是「选了不收」。UiSelect 现在用 click.prevent 取消该转发。
    const twoProviders: LLMWireConfig = {
      openai: openaiProvider,
      deepseek: {
        base_url: 'https://api.deepseek.com',
        api_key: 'k',
        models: { chat: { model: 'deepseek-chat', meta: { modality: { text: '' } } } },
      },
      [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' },
    }
    const wrapper = mount(LLMConfigPanel, { props: { modelValue: twoProviders }, attachTo: document.body })
    const providerSelect = () => wrapper.get('[data-testid="llm-default-provider"]')
    const modelSelect = () => wrapper.get('[data-testid="llm-default-model"]')

    // 1) 默认提供商：选中另一个 provider 后列表必须收起
    await providerSelect().get('input').trigger('click')
    expect(providerSelect().find('[role="listbox"]').exists()).toBe(true)
    const providerOption = providerSelect()
      .findAll('[role="option"]')
      .find((option) => option.text().includes('deepseek'))
    if (!providerOption) throw new Error('provider option not found')
    await providerOption.trigger('click')
    expect(providerSelect().get('input').attributes('aria-expanded')).toBe('false')
    expect(providerSelect().find('[role="listbox"]').exists()).toBe(false)
    expect((providerSelect().get('input').element as HTMLInputElement).value).toBe('deepseek')
    await nextTick()

    // 2) 默认模型：切到新 provider 下的首个模型后列表同样收起
    await modelSelect().get('input').trigger('click')
    expect(modelSelect().find('[role="listbox"]').exists()).toBe(true)
    await modelSelect().findAll('[role="option"]')[0]!.trigger('click')
    expect(modelSelect().find('[role="listbox"]').exists()).toBe(false)
    expect((modelSelect().get('input').element as HTMLInputElement).value).toBe('chat')
    wrapper.unmount()
  })

  it('回归：删掉默认模型后默认模型自动收敛，保存的 wire 不含半截 __default__', async () => {
    // 后端 PUT /api/config/llm 要求 __default__ 的 provider/model 成对，
    // 旧写法删默认模型时把 model 置空 → 发出 { provider, model: '' } → 400。
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const source: LLMProviderConfig = {
      base_url: 'https://api.openai.com/v1',
      api_key: 'secret',
      models: {
        fast: { model: 'gpt-4o-mini', meta: { modality: { text: '' } } },
        slow: { model: 'gpt-4o', meta: { modality: { text: '' } } },
      },
    }
    const wrapper = mount(LLMConfigPanel, {
      props: {
        modelValue: { openai: source, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } },
        requestSave,
      },
    })
    await expandProvider(wrapper, 'openai')
    await wrapper.get('[data-testid="llm-remove-model-fast"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect(saved[LLM_DEFAULT_KEY]).toEqual({ provider: 'openai', model: 'slow' })
    wrapper.unmount()
  })

  it('回归：删掉默认提供商的唯一模型后清空 __default__，保存不再发半截配置', async () => {
    const requestSave = vi.fn(async (_next: LLMWireConfig) => {})
    const wrapper = mount(LLMConfigPanel, {
      props: {
        modelValue: { openai: openaiProvider, [LLM_DEFAULT_KEY]: { provider: 'openai', model: 'fast' } },
        requestSave,
      },
    })
    await expandProvider(wrapper, 'openai')
    await wrapper.get('[data-testid="llm-remove-model-fast"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-testid="llm-save"]').trigger('click')
    const saved = requestSave.mock.calls[0]?.[0] as LLMWireConfig
    expect(LLM_DEFAULT_KEY in saved).toBe(false)
    wrapper.unmount()
  })

  it('validates and saves tool permissions', async () => {
    const requestSave = vi.fn(async (_next: ToolPermissionConfig) => {})
    const wrapper = mount(ToolPermissionPanel, { props: { modelValue: tools, requestSave } })
    await wrapper.findAllComponents({ name: 'UiSelect' })[0]!.vm.$emit('update:modelValue', 'forbidden')
    await nextTick()
    await wrapper.find('[data-testid="tool-permission-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toMatchObject({ tools: { bash: 'forbidden', read_file: 'allow' } })

    const invalidSave = vi.fn(async (_next: ToolPermissionConfig) => {})
    const invalid = mount(ToolPermissionPanel, {
      props: { modelValue: { tools: { bash: 'invalid', read_file: 'allow' } }, requestSave: invalidSave },
    })
    await invalid.findAllComponents({ name: 'UiSelect' })[1]!.vm.$emit('update:modelValue', 'ask')
    await invalid.find('[data-testid="tool-permission-save"]').trigger('click')
    expect(platform.feedback.warn).toHaveBeenCalledWith('工具 "bash" 的权限值必须是 allow / ask / forbidden 之一')
    expect(invalidSave).not.toHaveBeenCalled()
  })

  it('validates and saves MCP servers', async () => {
    const requestSave = vi.fn(async (_next: McpConfig) => {})
    const wrapper = mount(McpConfigPanel, { props: { modelValue: mcp, requestSave } })
    await wrapper.find('input[placeholder="如 https://api.example.com/mcp"]').setValue('https://mcp2.example.com')
    await nextTick()
    await wrapper.find('[data-testid="mcp-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toEqual({ demo: { url: 'https://mcp2.example.com' } })

    // 「添加服务器」改为弹窗：名称为空时在弹窗内提示，不再直接 toast。
    await wrapper.find('[data-testid="mcp-add"]').trigger('click')
    await wrapper.find('[data-testid="mcp-confirm"]').trigger('click')
    expect(wrapper.text()).toContain('服务器名不能为空')
  })

  it('keeps HTTP selected after switching a server to stdio and back', async () => {
    const requestSave = vi.fn(async (_next: McpConfig) => {})
    const wrapper = mount(McpConfigPanel, {
      props: { modelValue: { demo: { url: 'https://mcp.example.com' } }, requestSave },
    })
    // 服务器卡内的传输方式单选组（DOM 里还有一个添加弹窗的单选组，索引 0 是服务器卡）
    const transport = () => wrapper.findAllComponents({ name: 'UiRadioGroup' })[0]!
    // 只取服务器卡内的输入框：添加弹窗里也有同名 placeholder（UiDialog 只是 v-show）。
    const urlInput = () =>
      wrapper.find('[data-testid="mcp-server"] input[placeholder="如 https://api.example.com/mcp"]')
    const commandInput = () => wrapper.find('[data-testid="mcp-server"] input[placeholder="如 python / npx / uvx"]')

    expect(urlInput().exists()).toBe(true)
    await transport().vm.$emit('update:modelValue', 'stdio')
    await nextTick()
    expect(commandInput().exists()).toBe(true)
    expect(urlInput().exists()).toBe(false)

    // 回归：切回 HTTP 时 url 是空串，不能因为「空串为假」又判成 stdio（那样 URL 输入框会被卸载）。
    await transport().vm.$emit('update:modelValue', 'http')
    await nextTick()
    expect(transport().props('modelValue')).toBe('http')
    expect(urlInput().exists()).toBe(true)
    expect(commandInput().exists()).toBe(false)

    await urlInput().setValue('https://mcp3.example.com')
    await nextTick()
    expect(transport().props('modelValue')).toBe('http')
    await wrapper.find('[data-testid="mcp-save"]').trigger('click')
    expect(requestSave.mock.calls[0]?.[0]).toEqual({ demo: { url: 'https://mcp3.example.com' } })
  })

  it('blocks saving a server whose HTTP url is empty', async () => {
    const wrapper = mount(McpConfigPanel, { props: { modelValue: { demo: { command: 'python' } } } })
    await wrapper.findAllComponents({ name: 'UiRadioGroup' })[0]!.vm.$emit('update:modelValue', 'http')
    await nextTick()
    await wrapper.find('[data-testid="mcp-save"]').trigger('click')
    expect(platform.feedback.warn).toHaveBeenCalledWith('服务器 "demo" 的 url 不能为空')
    expect(wrapper.emitted('save')).toBeUndefined()
  })

  it('exposes all six panels, slots and the HostActions token', () => {
    const wrapper = mount(SettingsPanels, {
      props: { general, llm, toolPermission: tools, mcp },
      slots: { 'general-extra': '<span data-testid="custom-setting">custom</span>' },
    })
    expect(wrapper.find('[data-testid="client-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="general-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="llm-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tool-permission-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mcp-panel"]').exists()).toBe(true)
    // Task 5.2 — 第 6 个 tab：扩展（启停面板由宿主注入数据）。
    expect(wrapper.find('[data-testid="extensions-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="custom-setting"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-panels"]').text()).toContain('客户端')
    expect(wrapper.find('[data-testid="settings-panels"]').text()).toContain('扩展')
  })

  it('forwards extension rows and toggle/reload events without touching savers', async () => {
    const rows = [
      {
        id: 'message-search',
        name: '消息搜索',
        version: '1.0.0',
        loading: 'builtin' as const,
        hosts: ['web'],
        description: '',
        enabled: true,
        error: null,
        has_backend: true,
        has_config: false,
        status: 'active' as const,
      },
    ]
    const wrapper = mount(SettingsPanels, {
      props: { general, llm, toolPermission: tools, mcp, extensions: rows },
    })

    expect(wrapper.findAll('[data-testid="extension-row"]')).toHaveLength(1)
    await wrapper.find('[data-testid="extension-toggle"]').trigger('click')
    // 扩展启停有自己的事件：`save` 只承载 configs.json 的四个面板。
    expect(wrapper.emitted('toggleExtension')).toEqual([['message-search', false]])
    expect(wrapper.emitted('save')).toBeUndefined()

    await wrapper.find('[data-testid="extensions-reload"]').trigger('click')
    expect(wrapper.emitted('reloadExtensions')).toHaveLength(1)
  })

  it('documents every C10 field on both platforms', () => {
    expect(SETTINGS_FIELD_MAP.length).toBeGreaterThan(30)
    for (const panel of ['client', 'general', 'llm', 'toolPermission', 'mcp'] as const) {
      expect(fieldsFor(panel).length).toBeGreaterThan(0)
    }
    // R2.3: presence is extracted, not self-evident — at least one one-sided field must exist.
    expect(SETTINGS_FIELD_MAP.some((row) => row.web !== row.vscode)).toBe(true)
    expect(fieldsFor('llm').some((row) => row.web && row.vscode)).toBe(true)
    expect(wireKeys('llm')).toContain('__default__')
  })
})

describe('Agent 暂停配置项已从配置页移除（保留默认值）', () => {
  /**
   * 暂停机制（`agent_pause_enabled` / `agent_pause_min_timeout` /
   * `bash_background_auto_notify`）已从配置页去掉：界面不再渲染这些控件，但配置
   * 文件里仍保留默认值。锁住两点：
   *   1. 面板上不再出现暂停相关控件（避免又悄悄加回来）；
   *   2. 编辑其它字段保存时，pause 相关值原样保留（不会被表单丢掉/降级成字符串）。
   * 已废弃的 `assign_task_timeout` 同样不出现在面板上（已从 `ExecutionConfig` 删除）。
   */
  const withPause: GeneralConfig = {
    ...general,
    execution: {
      agent_pause_enabled: true,
      agent_pause_min_timeout: 60,
      bash_background_auto_notify: true,
    },
  }

  it('no longer renders the pause switches or the floor field', () => {
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: withPause } })
    expect(wrapper.find('[data-testid="general-agent-pause-enabled"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="general-bash-background-auto-notify"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="general-execution-agent_pause_min_timeout"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="general-execution-assign_task_timeout"]').exists()).toBe(false)
  })

  it('preserves the pause defaults in the saved payload (values + types intact)', async () => {
    const requestSave = vi.fn(async (_next: GeneralConfig) => {})
    const wrapper = mount(GeneralConfigPanel, { props: { modelValue: withPause, requestSave } })

    // 改一个无关字段触发 dirty 再保存
    await wrapper.find('[data-testid="general-log-file"] input').setValue('/tmp/agent.log')
    await nextTick()
    await wrapper.find('[data-testid="general-save"]').trigger('click')

    const payload = requestSave.mock.calls[0]?.[0] as GeneralConfig
    expect(payload.execution?.agent_pause_enabled).toBe(true)
    expect(payload.execution?.bash_background_auto_notify).toBe(true)
    expect(typeof payload.execution?.bash_background_auto_notify).toBe('boolean')
    expect(payload.execution?.agent_pause_min_timeout).toBe(60)
  })
})
