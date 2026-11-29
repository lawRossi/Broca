import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { providePlatform, requestResolvedEvent, resetPlatformForTests } from '@broca/protocol'
import type { ApiClient } from '@broca/protocol'
import { createTestPlatform, type TestPlatform } from '../../stores/testPlatform.ts'
import PermissionDialog from './PermissionDialog.vue'
import AgentQueryDialog from './AgentQueryDialog.vue'
import ChatSearchDialog from './ChatSearchDialog.vue'

let platform: TestPlatform

beforeEach(() => {
  platform = createTestPlatform()
  platform.feedback.error = vi.fn()
  providePlatform(platform)
})
afterEach(() => resetPlatformForTests())

describe('shared dialogs (C04)', () => {
  it('closes on matching request_resolved and fires the callback exactly once', async () => {
    const wrapper = mount(PermissionDialog, {
      props: { visible: true, message: 'Allow tool?', requestId: 'r1', requestType: 'tool' },
      attachTo: document.body,
    })
    const payload = { data: { request_id: 'r1', resolved_type: 'permission' } }
    platform.emitEvent(requestResolvedEvent.name, payload)
    platform.emitEvent(requestResolvedEvent.name, payload)
    await nextTick()
    expect(wrapper.emitted('update:visible')).toEqual([[false]])
    expect(wrapper.emitted('resolved')).toEqual([['r1']])
    wrapper.unmount()
  })

  it('ignores a different request id', async () => {
    const wrapper = mount(PermissionDialog, {
      props: { visible: true, message: 'Allow?', requestId: 'r1' },
    })
    platform.emitEvent(requestResolvedEvent.name, { data: { request_id: 'other', resolved_type: 'permission' } })
    await nextTick()
    expect(wrapper.emitted('resolved')).toBeUndefined()
    expect(wrapper.emitted('update:visible')).toBeUndefined()
  })

  it('does not dismiss a permission prompt with Escape', async () => {
    const wrapper = mount(PermissionDialog, { props: { visible: true, message: 'Allow?' } })
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')).toBeUndefined()
    expect(wrapper.find('[role="dialog"]').attributes('aria-modal')).toBe('true')
  })

  it('emits tool permission choices with session scope', async () => {
    const wrapper = mount(PermissionDialog, {
      props: { visible: true, message: 'Allow tool?', requestType: 'tool' },
    })
    await wrapper.find('[data-testid="perm-allow-session"]').trigger('click')
    expect(wrapper.emitted('respond')?.[0]).toEqual([true, 'allow'])
  })

  it('aligns with the main-branch web layout (中文标题、图标、四项说明、480px/92%)', async () => {
    const tool = mount(PermissionDialog, {
      props: { visible: true, message: 'Allow tool?', requestType: 'tool' },
    })
    expect(tool.text()).toContain('工具权限请求')
    expect(tool.text()).toContain('🔧')
    for (const label of ['🔒 当前会话都不允许', '❌ 单次不允许', '✅ 单次允许', '🔓 当前会话都允许']) {
      expect(tool.text()).toContain(label)
    }
    for (const desc of ['后续不再询问', '仅本次拒绝', '仅本次执行']) {
      expect(tool.text()).toContain(desc)
    }
    expect(tool.find('[role="dialog"]').attributes('style')).toContain('width: 480px')
    // 与 main 分支 `:show-close="false"` 一致：头部没有关闭按钮。
    expect(tool.find('[aria-label="Close dialog"]').exists()).toBe(false)
    expect(tool.emitted('update:visible')).toBeUndefined()

    const mobile = mount(PermissionDialog, {
      props: { visible: true, message: 'Allow tool?', requestType: 'tool', mobile: true },
    })
    expect(mobile.find('[role="dialog"]').attributes('style')).toContain('width: 92%')
  })

  it('renders 拒绝/允许 for general permissions and reports the granted flag', async () => {
    const wrapper = mount(PermissionDialog, { props: { visible: true, message: 'Continue?' } })
    expect(wrapper.text()).toContain('权限请求')
    expect(wrapper.text()).toContain('🔐')
    await wrapper.find('[data-testid="perm-deny"]').trigger('click')
    await wrapper.find('[data-testid="perm-allow"]').trigger('click')
    expect(wrapper.emitted('respond')).toEqual([
      [false, undefined],
      [true, undefined],
    ])
  })

  it('disables submit while the answer is empty and trims the submitted text', async () => {
    const wrapper = mount(AgentQueryDialog, {
      props: { visible: true, question: 'Choose', options: [{ name: 'A', description: 'first' }] },
    })
    expect(wrapper.find('[data-testid="agent-query-submit"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="agent-query-submit"]').trigger('click')
    expect(wrapper.emitted('answer')).toBeUndefined()
    await wrapper.find('[data-testid="agent-query-input"] textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(wrapper.emitted('answer')).toBeUndefined()

    await wrapper.find('[data-testid="agent-query-input"] textarea').setValue('  custom  ')
    await wrapper.find('[data-testid="agent-query-submit"]').trigger('click')
    expect(wrapper.emitted('answer')?.[0]).toEqual(['custom'])
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
  })

  it('aligns the agent-query dialog with the main-branch web layout (main 版文案与快捷回答)', async () => {
    const wrapper = mount(AgentQueryDialog, {
      props: {
        visible: true,
        question: 'Which model?',
        options: [
          { name: 'gpt-4o', description: 'fast' },
          { name: 'o3', description: 'deep' },
        ],
      },
    })
    expect(wrapper.text()).toContain('Agent 提问')
    expect(wrapper.text()).toContain('❓')
    expect(wrapper.text()).toContain('快捷回答:')
    expect(wrapper.text()).toContain('自定义回答:')
    expect(wrapper.find('textarea').attributes('placeholder')).toContain('Ctrl+Enter 提交')

    // 快捷回答卡片：名称 + 说明，点击即回传选项名。
    const first = wrapper.find('[data-testid="agent-query-option-0"]')
    expect(first.text()).toContain('gpt-4o')
    expect(first.text()).toContain('fast')
    await first.trigger('click')
    expect(wrapper.emitted('answer')?.[0]).toEqual(['gpt-4o'])

    // 取消 = 回传空答案（main 分支 `submitAnswer('')`）。
    await wrapper.find('[data-testid="agent-query-cancel"]').trigger('click')
    expect(wrapper.emitted('answer')?.at(-1)).toEqual([''])

    // 非模态 + 可拖拽 + 不响应 Esc，与 main 分支 el-dialog 配置一致。
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.attributes('aria-modal')).toBe('false')
    expect(dialog.classes()).toContain('ui-dialog--draggable')
    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')).toHaveLength(2)

    const mobile = mount(AgentQueryDialog, { props: { visible: true, question: 'Q', mobile: true } })
    expect(mobile.find('[role="dialog"]').attributes('style')).toContain('width: 90%')
    expect(mobile.find('textarea').attributes('rows')).toBe('2')
  })

  it('opens with the main-branch web layout and auto-searches', async () => {
    const call = vi.fn(async () => ({ messages: [], total: 0 }))
    const apiClient = { call } as unknown as ApiClient
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('消息搜索')
    expect(wrapper.find('[data-testid="search-reset"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="search-close"]').exists()).toBe(true)
    expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ session_id: 's-1' }))
  })

  it('supports Escape close and focus restoration for dismissible dialogs', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const wrapper = mount(ChatSearchDialog, { props: { visible: true }, attachTo: document.body })
    await nextTick()
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(document.activeElement).toBe(outside)
    wrapper.unmount()
    outside.remove()
  })
})
