/**
 * Task 5.2 — 扩展设置面板（纯展示）。
 *
 * 面板是「用户能不能读懂扩展状态」的唯一落点：名称/版本/来源/状态徽标/失败原因，
 * 缺一样用户就只能看到一排开关。这里把五件事钉住，宿主只负责喂数据。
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
    status: 'active',
    ...overrides,
  }
}

const ROWS: readonly ExtensionSettingsRow[] = [
  row(),
  row({ id: 'file-preview', name: '文件预览', loading: 'external', status: 'disabled', enabled: false }),
  row({
    id: 'broken',
    name: '坏掉的扩展',
    loading: 'external',
    status: 'failed',
    enabled: true,
    error: 'host api mismatch (plugin 999, host 1)',
  }),
]

describe('ExtensionsPanel', () => {
  it('renders one row per extension with name, version, source and status', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })

    const rows = wrapper.findAll('[data-testid="extension-row"]')
    expect(rows).toHaveLength(3)
    expect(rows[0]?.find('[data-testid="extension-name"]').text()).toBe('消息搜索')
    expect(rows[0]?.text()).toContain('v1.0.0')
    // 来源：内置 vs 外部（`loading` 字段），用户据此判断「这个是谁装的」。
    expect(rows[0]?.find('[data-testid="extension-source"]').text()).toBe('内置')
    expect(rows[1]?.find('[data-testid="extension-source"]').text()).toBe('外部')
    // 状态徽标文案（active / disabled / failed）。
    expect(rows[0]?.find('[data-testid="extension-status"]').text()).toBe('已启用')
    expect(rows[1]?.find('[data-testid="extension-status"]').text()).toBe('已停用')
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
  })

  it('renders「未发现扩展」for an empty list', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: [] } })

    expect(wrapper.find('[data-testid="extensions-empty"]').text()).toBe('未发现扩展')
    expect(wrapper.findAll('[data-testid="extension-row"]')).toHaveLength(0)
  })

  it('emits toggle with the row id and the new value', async () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    const toggles = wrapper.findAll('[data-testid="extension-toggle"]')
    expect(toggles).toHaveLength(3)

    await toggles[0]?.trigger('click')
    // 已启用的行 → 请求关闭。
    expect(wrapper.emitted('toggle')).toEqual([['message-search', false]])

    const disabled = mount(ExtensionsPanel, { props: { extensions: [ROWS[1] as ExtensionSettingsRow] } })
    await disabled.find('[data-testid="extension-toggle"]').trigger('click')
    expect(disabled.emitted('toggle')).toEqual([['file-preview', true]])
  })

  it('disables every switch while a toggle is in flight', () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS, busy: true } })

    for (const toggle of wrapper.findAll('[data-testid="extension-toggle"]')) {
      expect(toggle.attributes('disabled')).toBeDefined()
    }
    expect(wrapper.find('[data-testid="extensions-reload"]').attributes('disabled')).toBeDefined()
  })

  it('emits reload from the rescan button', async () => {
    const wrapper = mount(ExtensionsPanel, { props: { extensions: ROWS } })
    await wrapper.find('[data-testid="extensions-reload"]').trigger('click')
    expect(wrapper.emitted('reload')).toHaveLength(1)
  })
})
