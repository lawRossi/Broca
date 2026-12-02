/**
 * Task 2.2 — 配置编辑器弹窗（哑视图）。
 *
 * 这里只验证「state 进 → DOM / emits 出」的映射：内容、路径、错误文案、按钮可用性。
 * 拉取与保存的真实链路在 Task 2.3 的 `useSettingsWorkspace` 测试里。
 *
 * 注意 `UiDialog` 不 teleport，且根节点用 `v-show` —— `state === null` 时 DOM 仍然存在，
 * 只是不可见，所以断言一律用 `isVisible()` 而不是 `exists()`。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ExtensionConfigDialog from './ExtensionConfigDialog.vue'
import type { ExtensionConfigEditorState } from './extensionConfigText.ts'

function state(overrides: Partial<ExtensionConfigEditorState> = {}): ExtensionConfigEditorState {
  return {
    id: 'feishu-bridge',
    name: '飞书桥接',
    path: '/tmp/broca/extensions/feishu-bridge/configs.json',
    content: '{\n  "socketio_url": "http://127.0.0.1:7300"\n}',
    saving: false,
    error: null,
    ...overrides,
  }
}

describe('ExtensionConfigDialog', () => {
  it('renders the file content when an editor is open', () => {
    const current = state()
    const wrapper = mount(ExtensionConfigDialog, { props: { state: current } })

    expect(wrapper.find('.ui-dialog-overlay').isVisible()).toBe(true)
    const textarea = wrapper.find('[data-testid="extension-config-textarea"] textarea').element as HTMLTextAreaElement
    expect(textarea.value).toBe(current.content)
    expect(wrapper.find('[data-testid="extension-config-path"]').text()).toBe(current.path)
    // 没有错误时不该出现一条空的红字。
    expect(wrapper.find('[data-testid="extension-config-error"]').exists()).toBe(false)
  })

  it('is not visible without an editor state', () => {
    const wrapper = mount(ExtensionConfigDialog, { props: { state: null } })

    expect(wrapper.find('.ui-dialog-overlay').isVisible()).toBe(false)
  })

  it('keeps save clickable on invalid json and shows the reason', () => {
    const wrapper = mount(ExtensionConfigDialog, {
      props: { state: state({ content: '{"a":', error: '格式非法：顶层必须是 JSON 对象' }) },
    })

    // 「保存」可点：点了才会把原因显示出来（校验与「不发请求」都在 useSettingsWorkspace）。
    expect(wrapper.find('[data-testid="extension-config-save"]').attributes('disabled')).toBeUndefined()
    // 「格式化」需要合法 JSON：非法时保持禁用，避免静默什么都不做。
    expect(wrapper.find('[data-testid="extension-config-format"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="extension-config-error"]').text()).toBe('格式非法：顶层必须是 JSON 对象')
  })

  it('emits save and close', async () => {
    const wrapper = mount(ExtensionConfigDialog, { props: { state: state() } })

    await wrapper.find('[data-testid="extension-config-save"]').trigger('click')
    expect(wrapper.emitted('save')).toHaveLength(1)

    await wrapper.find('[data-testid="extension-config-cancel"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
