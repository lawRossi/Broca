/**
 * Task 5.2 — 扩展设置面板（纯展示）。
 *
 * 面板是「用户能不能读懂扩展状态」的唯一落点：名称/版本/来源/失败原因 + 开关。
 * 开关本身就是启停状态，所以这里同时钉住「不再多挂一枚『已启用/已停用』徽标」——
 * 只有 `failed` / `unsupported` 这两种开关说不清的状态才补徽标。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ExtensionSettingsRow } from '../../extensions/state'
import ExtensionsPanel from './ExtensionsPanel.vue'

function row(overrides: Partial<ExtensionSettingsRow> = {}): ExtensionSettingsRow {
  return {
    id: 'message-search',
    name: '消息搜索',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web', 'vscode'],
    description: '会话内消息搜索',
    enabled: true,
    error: null,
    has_backend: true,
    has_config: false,
    status: 'active',
    ...overrides,
  }
}

const ROWS: readonly ExtensionSettingsRow[] = [
  row({ has_config: true }),
  row({ id: 'file-preview', name: '文件预览', loading: 'external', status: 'disabled', enabled: false }),
  row({
    id: 'broken',
    name: '坏掉的扩展',
    loading: 'external',
    status: 'failed',
    enabled: true,
    error: 'host api mismatch (plugin 999, host 1)',
  }),
  // 对照组：没有配置文件的扩展不该出现「配置」按钮。
  row({ id: 'no-config', name: '无配置扩展' }),
]

describe('ExtensionsPanel', () => {
  it('renders one row per extension with name, version and source', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })

    const rows = wrapper.findAll('[data-testid="extension-row"]')
    expect(rows).toHaveLength(4)
    expect(rows[0]?.find('[data-testid="extension-name"]').text()).toBe('消息搜索')
    expect(rows[0]?.text()).toContain('v1.0.0')
    // 来源：内置 vs 外部（`loading` 字段），用户据此判断「这个是谁装的」。
    expect(rows[0]?.find('[data-testid="extension-source"]').text()).toBe('内置')
    expect(rows[1]?.find('[data-testid="extension-source"]').text()).toBe('外部')
  })

  it('leaves the on/off state to the switch instead of repeating it as a badge', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    const rows = wrapper.findAll('[data-testid="extension-row"]')

    // enabled → 开关打开、无徽标；disabled → 开关关闭、同样无徽标。
    expect(rows[0]?.find('[data-testid="extension-toggle"]').attributes('aria-checked')).toBe('true')
    expect(rows[0]?.find('[data-testid="extension-status"]').exists()).toBe(false)
    expect(rows[1]?.find('[data-testid="extension-toggle"]').attributes('aria-checked')).toBe('false')
    expect(rows[1]?.find('[data-testid="extension-status"]').exists()).toBe(false)
    // 面板里也不该再出现「已启用 / 已停用」这类文案。
    expect(wrapper.text()).not.toContain('已启用')
    expect(wrapper.text()).not.toContain('已停用')
  })

  it('still badges the states a switch cannot express', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    const rows = wrapper.findAll('[data-testid="extension-row"]')

    // failed：开关是开的，但扩展没跑起来 —— 开关说不清，必须补徽标。
    expect(rows[2]?.find('[data-testid="extension-toggle"]').attributes('aria-checked')).toBe('true')
    expect(rows[2]?.find('[data-testid="extension-status"]').text()).toBe('加载失败')
  })

  it('shows the failure reason for a failed extension (and nothing for a healthy one)', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    const rows = wrapper.findAll('[data-testid="extension-row"]')

    expect(rows[0]?.find('[data-testid="extension-error"]').exists()).toBe(false)
    expect(rows[2]?.find('[data-testid="extension-error"]').text()).toBe('host api mismatch (plugin 999, host 1)')
  })

  it('marks unsupported extensions without inventing an error message', () => {
    const wrapper = mount(ExtensionsPanel, {
      props: { extensions: [row({ status: 'unsupported', error: null })] },
    })

    expect(wrapper.find('[data-testid="extension-status"]').text()).toBe('不适用')
    expect(wrapper.find('[data-testid="extension-error"]').text()).toContain('能力')
    // 没有缺失能力清单时不编造一个（`error: null` = 后端/加载器只说「不支持」）。
    expect(wrapper.find('[data-testid="extension-error"]').text()).not.toContain('缺少')
  })

  /**
   * 回归：截图扩展在 http（非安全上下文）下 `requires: ["screenCapture"]` 不满足，宿主把它标成
   * `unsupported`。行内必须说清**缺哪个**能力 —— 只说「不具备所需能力」，用户无从知道
   * https/localhost 才是解药。
   */
  it('names the missing capability an unsupported extension requires', () => {
    const wrapper = mount(ExtensionsPanel, {
      props: { extensions: [row({ status: 'unsupported', error: 'missing screenCapture' })] },
    })

    const text = wrapper.find('[data-testid="extension-error"]').text()
    expect(text).toContain('缺少')
    expect(text).toContain('screenCapture')
    expect(text).not.toContain('missing')
  })

  it('renders「未发现扩展」for an empty list', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: [] } })

    expect(wrapper.find('[data-testid="extensions-empty"]').text()).toBe('未发现扩展')
    expect(wrapper.findAll('[data-testid="extension-row"]')).toHaveLength(0)
  })

  it('emits toggle with the row id and the new value', async () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    const toggles = wrapper.findAll('[data-testid="extension-toggle"]')
    expect(toggles).toHaveLength(4)

    await toggles[0]?.trigger('click')
    // 已启用的行 → 请求关闭。
    expect(wrapper.emitted('toggle')).toEqual([['message-search', false]])

    const disabled = mount(ExtensionsPanel, { props: { extensions: [ROWS[1] as ExtensionSettingsRow] } })
    await disabled.find('[data-testid="extension-toggle"]').trigger('click')
    expect(disabled.emitted('toggle')).toEqual([['file-preview', true]])
  })

  it('只给有配置文件的扩展渲染配置按钮', () => {
    const withConfig = mount(ExtensionsPanel, {
      props: { extensions: [row({ has_config: true })] },
    })
    expect(withConfig.findAll('[data-testid="extension-config"]')).toHaveLength(1)

    const withoutConfig = mount(ExtensionsPanel, {
      props: { extensions: [row({ has_config: false })] },
    })
    expect(withoutConfig.findAll('[data-testid="extension-config"]')).toHaveLength(0)
  })

  it('emits config with the row id', async () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })

    await wrapper.find('[data-testid="extension-config"]').trigger('click')

    expect(wrapper.emitted('config')).toEqual([['message-search']])
    // 配置文件与启停是两件事：点「配置」不得顺带改开关。
    expect(wrapper.emitted('toggle')).toBeUndefined()
  })

  it('disables every switch while a toggle is in flight', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS, busy: true } })

    for (const toggle of wrapper.findAll('[data-testid="extension-toggle"]')) {
      expect(toggle.attributes('disabled')).toBeDefined()
    }
    for (const config of wrapper.findAll('[data-testid="extension-config"]')) {
      expect(config.attributes('disabled')).toBeDefined()
    }
    expect(wrapper.find('[data-testid="extensions-reload"]').attributes('disabled')).toBeDefined()
  })

  it('emits reload from the rescan button', async () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    await wrapper.find('[data-testid="extensions-reload"]').trigger('click')
    expect(wrapper.emitted('reload')).toHaveLength(1)
  })
})
