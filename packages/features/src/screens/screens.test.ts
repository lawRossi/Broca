import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { BrocaCapabilitiesKey, confirmRequests, resolveConfirm } from '@broca/ui'
import {
  providePlatform,
  resetPlatformForTests,
  type Job,
  type Message,
  type Session,
  type Task,
} from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TurnSummary } from '../stores/turnsSlice.ts'
import { BrocaNavigationKey, createNavigation } from '../navigation'
import ChatWorkspace from './ChatWorkspace.vue'
import SessionDrawer from './SessionDrawer.vue'
import SettingsWorkspace from './SettingsWorkspace.vue'
import CrewWorkspace from './CrewWorkspace.vue'
import TaskListScreen from './TaskListScreen.vue'
import JobListScreen from './JobListScreen.vue'

const session: Session = {
  session_id: 's-1',
  description: 'Research',
  workspace: '/tmp/a',
  created_at: '2025-01-01',
}
const message: Message = {
  message_id: 'm1',
  message_type: 'user_message',
  role: 'user',
  timestamp: '2025-01-01T00:00:00Z',
  data: { content: 'hello' },
}
const task: Task = {
  task_id: 't1',
  name: 'Write report',
  description: '',
  status: 'pending',
  priority: 'high',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}
const job: Job = {
  job_id: 'j1',
  name: 'Nightly',
  job_type: 'command',
  status: 'active',
  trigger_type: 'cron',
  trigger_config: { minute: '0' },
  content: 'echo hi',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}

function globalProvides(
  options: { capabilities?: readonly string[]; navigation?: ReturnType<typeof createNavigation> } = {},
) {
  const allowed = options.capabilities ?? ['nativeFilePicker', 'nativeAudio']
  return {
    [BrocaCapabilitiesKey as symbol]: { has: (name: string) => allowed.includes(name) },
    ...(options.navigation ? { [BrocaNavigationKey as symbol]: options.navigation } : {}),
  }
}

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => resetPlatformForTests())

describe('ChatWorkspace', () => {
  it('renders default shared components and honours slot overrides', () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [message], session },
      global: { provide: globalProvides() },
      slots: { banner: '<div data-testid="banner-slot">banner</div>' },
    })
    expect(wrapper.find('[data-testid="chat-workspace"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-list"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="agent-sidebar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="banner-slot"]').exists()).toBe(true)
  })

  it('renders shared rich tool UIs (ask_user / todo / edit_file / write_file) via built-in slots', () => {
    // The pre-refactor ChatMessageItem rendered these tools with bespoke UIs; the
    // refactor moved that rendering into host-provided tool-* slots. The shared
    // ChatWorkspace must still supply them so both Web and VS Code get parity.
    const ts = '2025-01-01T00:00:00Z'
    const askMsg: Message = {
      message_id: 't-ask',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: ts,
      data: {
        tool_name: 'ask_user',
        arguments: JSON.stringify({ question: 'Q?', options: [{ name: 'A' }, { name: 'B' }] }),
        result: 'A - use the first option',
        status: 'success',
      },
    }
    const todoMsg: Message = {
      message_id: 't-todo',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: ts,
      data: {
        tool_name: 'todo_management',
        arguments: JSON.stringify({
          todos: [
            { name: 'Write report', status: 'completed' },
            { name: 'Review', status: 'pending' },
          ],
        }),
      },
    }
    const editMsg: Message = {
      message_id: 't-edit',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: ts,
      data: { tool_name: 'edit_file', arguments: JSON.stringify({ path: 'a.ts', old_text: 'a', new_text: 'b' }) },
    }
    const writeMsg: Message = {
      message_id: 't-write',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: ts,
      data: { tool_name: 'write_file', arguments: JSON.stringify({ path: 'a.ts', content: 'file body' }) },
    }

    const wrapper = mount(ChatWorkspace, {
      props: { messages: [askMsg, todoMsg, editMsg, writeMsg] },
      global: { provide: globalProvides() },
    })
    expect(wrapper.find('.broca-tool-ask').exists()).toBe(true)
    expect(wrapper.find('.broca-tool-ask__question').text()).toContain('Q?')
    expect(wrapper.find('[data-testid="ask-user-answer"]').text()).toContain('A - use the first option')
    expect(wrapper.findAll('.broca-tool-todo__item')).toHaveLength(2)
    expect(wrapper.find('.broca-tool-diff').exists()).toBe(true)
    expect(wrapper.find('[data-testid="write-file-content"]').text()).toContain('file body')
  })

  it('only shows the ask_user answer once the tool actually succeeded', () => {
    const base: Message = {
      message_id: 't-ask',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: '2025-01-01T00:00:00Z',
      data: {
        tool_name: 'ask_user',
        arguments: JSON.stringify({ question: 'Which one?' }),
      },
    }
    const render = (data: Record<string, unknown>) =>
      mount(ChatWorkspace, {
        props: { messages: [{ ...base, data: { ...base.data, ...data } }] },
        global: { provide: globalProvides() },
      })

    // Pending: no result yet — the question is still on screen.
    const pending = render({})
    expect(pending.find('.broca-tool-ask__question').text()).toContain('Which one?')
    expect(pending.find('[data-testid="ask-user-answer"]').exists()).toBe(false)

    // Error results ("Question timed out..." / "No answer received...") are not answers.
    const failed = render({ status: 'error', result: 'Question timed out. No answer received from user.' })
    expect(failed.find('[data-testid="ask-user-answer"]').exists()).toBe(false)
  })

  it('wraps both sidebars in layout panels (2/6/2 shell regression)', () => {
    // The pre-refactor Web Chat.vue used a max-w-7xl grid with card-like sidebars.
    // Slotted content must live inside panel wrappers so the shared screen can
    // give it surface/border/padding instead of flushing it to the viewport edge.
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides() },
      slots: {
        left: '<div data-testid="left-slot">left</div>',
        right: '<div data-testid="right-slot">right</div>',
      },
    })
    const left = wrapper.find('.broca-chat-workspace__side--left')
    const right = wrapper.find('.broca-chat-workspace__side--right')
    expect(left.exists()).toBe(true)
    expect(right.exists()).toBe(true)
    expect(left.find('[data-testid="left-slot"]').exists()).toBe(true)
    expect(right.find('[data-testid="right-slot"]').exists()).toBe(true)
    expect(wrapper.find('main.broca-chat-workspace__main').exists()).toBe(true)
  })

  it('concise turn cards keep built-in diff/undo fallbacks when the host supplies no slots', async () => {
    const turn: TurnSummary = {
      turnId: 't-1',
      sequenceNumber: 1,
      agentId: 'a-1',
      agentName: 'Main',
      userMessage: 'hi',
      userMessages: ['hi'],
      userMessageFromAgent: [false],
      status: 'completed',
      currentTool: null,
      currentFilePath: null,
      currentTodoList: [],
      totalDuration: 1,
      totalSteps: 2,
      toolCallStats: [],
      finalResponse: 'done',
      reasoningContent: '',
      isActive: false,
      startedAt: 0,
      createdAt: '2025-01-01T00:00:00Z',
      lastMessageId: 'm-last',
      changedFiles: {
        totalAdded: 0,
        totalDeleted: 0,
        totalModified: 1,
        filesAdded: [],
        filesDeleted: [],
        filesModified: ['src/a.ts'],
      },
      errorMessage: null,
      errorSeverity: null,
      recoveryHint: null,
      userFiles: null,
    }
    const wrapper = mount(ChatWorkspace, {
      props: {
        messages: [],
        turns: [turn],
        displayMode: 'concise',
        connected: true,
        sessionId: 's-1',
        runnerAlive: true,
      },
      global: { provide: globalProvides() },
    })

    // No `diff-viewer` slot: the grouped file list must still render (host-agnostic).
    await wrapper.find('[data-testid="toggle-diff-files"]').trigger('click')
    expect(wrapper.find('[data-testid="open-diff-file"]').text()).toBe('src/a.ts')

    // No `turn-footer` slot: the built-in hover undo must still render.
    await wrapper.find('.broca-turn-card').trigger('mouseenter')
    await wrapper.find('[data-testid="turn-undo"]').trigger('click')
    expect(confirmRequests).toHaveLength(1)
    resolveConfirm(confirmRequests[0]!.id, true)
    await flushPromises()
    expect(wrapper.emitted('undoTurn')).toHaveLength(1)
    confirmRequests.splice(0)
  })

  it('emits navigation for the session-management entry and settings', async () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [], session },
      global: { provide: globalProvides() },
    })
    await wrapper.find('[data-testid="open-session-drawer"]').trigger('click')
    await wrapper.find('[data-testid="open-settings"]').trigger('click')
    expect(wrapper.emitted('navigate')?.map((entry) => entry[0])).toEqual([
      { screen: 'sessionDrawer', params: { source: 'chat' } },
      { screen: 'settings' },
    ])
  })

  it('header 不再有连接状态/会话按钮/新建会话控件，折叠按钮位于 Broca 左侧', () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [], session },
      global: { provide: globalProvides() },
    })
    expect(wrapper.find('[data-testid="connection-status"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="open-drawer"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="create-session"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="new-session-category"]').exists()).toBe(false)

    const brand = wrapper.get('.broca-chat-workspace__brand')
    expect(brand.element.children[0]?.getAttribute('data-testid')).toBe('open-session-drawer')
    expect(brand.text()).toContain('Broca')
  })

  it('header 布局：设置图标紧跟 Broca，简洁/明细切换居中', async () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [], session },
      global: { provide: globalProvides() },
    })
    // 设置：品牌组内的图标按钮（Broca 右侧），不再是右侧的文字按钮
    const brand = wrapper.get('.broca-chat-workspace__brand')
    expect(brand.findAll('button').map((btn) => btn.attributes('data-testid'))).toEqual([
      'open-session-drawer',
      'open-settings',
    ])
    const settings = wrapper.get('[data-testid="open-settings"]')
    expect(settings.text()).toBe('⚙️')
    expect(settings.attributes('aria-label')).toBe('设置')

    // 简洁/明细 切换挪到中间列（左右两列等宽 → 真正居中）
    expect(wrapper.get('.broca-chat-workspace__center').find('[data-testid="toggle-display-mode"]').exists()).toBe(true)
    expect(wrapper.get('.broca-chat-workspace__actions').find('[data-testid="toggle-display-mode"]').exists()).toBe(
      false,
    )
    // 带独立 class：紧凑高度只覆盖这一个按钮，不动共享 UiButton--small。
    expect(wrapper.get('[data-testid="toggle-display-mode"]').classes()).toEqual(
      expect.arrayContaining(['ui-button--small', 'broca-chat-workspace__mode-toggle']),
    )

    // 设置是无边框图标按钮；🔍 已迁进 `extensions/message-search`（Task 5.2），
    // 核心不再渲染它 —— 它的类名契约由扩展自己的测试守护。
    expect(wrapper.find('[data-testid="open-search"]').exists()).toBe(false)
    expect(settings.classes()).toEqual(expect.arrayContaining(['ui-button--text', 'broca-chat-workspace__icon-button']))
  })

  it('header 不再内建「文件预览」入口（Task 3.5：📂 由扩展贡献到 header-actions 槽）', () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides() },
    })
    expect(wrapper.find('[data-testid="open-files"]').exists()).toBe(false)
    // 槽位本身必须在（`ExtensionSlot` 不产生包裹元素，所以按组件名断言），
    // 否则扩展无处贡献入口。
    expect(wrapper.findComponent({ name: 'ExtensionSlot' }).exists()).toBe(true)
  })

  /**
   * 右上角「宿主工具」槽（`header-tools`）。
   *
   * 平台专属的顶栏入口（如 VS Code 的 🔄 刷新页面）不再塞进共享组件内部：宿主把
   * 内容投进这个槽，Web 端不投 → DOM 与基线完全一致（`extensions/wiring.test.ts`
   * 的 BASELINE_TESTIDS 依赖这一点）。
   */
  it('右上角宿主工具槽渲染在操作区最右侧，不传则不留任何节点', () => {
    const bare = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides() },
    })
    const bareActions = bare.get('.broca-chat-workspace__actions').element
    expect(bareActions.children).toHaveLength(0)

    const withTool = mount(ChatWorkspace, {
      props: { messages: [] },
      slots: { 'header-tools': '<button data-testid="host-tool">🔄</button>' },
      global: { provide: globalProvides() },
    })
    const actions = withTool.get('.broca-chat-workspace__actions').element
    // 只落在右上角操作区，且是最后一个入口（扩展贡献的 header-actions 在它左边）
    expect(withTool.find(`.broca-chat-workspace__header [data-testid="host-tool"]`).exists()).toBe(true)
    expect(actions.children).toHaveLength(1)
    expect(actions.children[0]?.getAttribute('data-testid')).toBe('host-tool')
    // 中间列不受影响（简洁/明细 切换仍然居中）
    expect(withTool.get('.broca-chat-workspace__center').find('[data-testid="host-tool"]').exists()).toBe(false)
  })

  it('keeps the mobile class and no longer renders a duplicate 附件 entry in the header', () => {
    // 回归：头部曾有一个与输入框 📎 重复的「附件」按钮（只在 VS Code 的
    // nativeFilePicker 能力位下出现），点了只是复用输入框的文件选择器。
    const hidden = mount(ChatWorkspace, {
      props: { messages: [], mobile: true },
      global: { provide: globalProvides({ capabilities: [] }) },
    })
    expect(hidden.classes()).toContain('broca-chat-workspace--mobile')
    const shown = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides() },
    })
    for (const wrapper of [hidden, shown]) {
      expect(wrapper.find('[data-testid="attach-button"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="attach-hidden"]').exists()).toBe(false)
    }
  })

  it('mobile sidebars use a real display:none when collapsed (invalid display:hidden regression)', () => {
    // `style="display: hidden"` is silently ignored by browsers, so both full-screen
    // overlays stayed visible even when the store flags were false.
    const collapsed = mount(ChatWorkspace, {
      props: { messages: [], mobile: true, showLeftSidebar: false, showRightSidebar: false },
      global: { provide: globalProvides() },
    })
    for (const side of ['left', 'right']) {
      const panel = collapsed.get(`.broca-chat-workspace__side--${side}`)
      expect(panel.attributes('style')).toContain('display: none')
      expect(panel.classes()).not.toContain('is-overlay')
    }

    const open = mount(ChatWorkspace, {
      props: { messages: [], mobile: true, showLeftSidebar: true, showRightSidebar: false },
      global: { provide: globalProvides() },
    })
    expect(open.get('.broca-chat-workspace__side--left').attributes('style')).toContain('display: flex')
    expect(open.get('.broca-chat-workspace__side--left').classes()).toContain('is-overlay')
    expect(open.get('.broca-chat-workspace__side--right').attributes('style')).toContain('display: none')
  })

  it('附件入口只剩输入框里的 📎，且它真的打开文件选择器', async () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click')
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [], attachmentAdapter: { upload: async () => ({ name: 'a.txt', path: '/a.txt' }) } },
      global: { provide: globalProvides() },
    })
    const button = wrapper.get('[data-testid="attach-file-button"]')
    await button.trigger('click')
    expect(clickSpy).toHaveBeenCalledTimes(1)
    clickSpy.mockRestore()
  })

  it('flush 布局开关只影响侧栏贴边，默认不开启（Web 保持卡片式留白）', () => {
    const card = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides() },
    })
    expect(card.classes()).not.toContain('broca-chat-workspace--flush')
    const flush = mount(ChatWorkspace, {
      props: { messages: [], flush: true },
      global: { provide: globalProvides() },
    })
    expect(flush.classes()).toContain('broca-chat-workspace--flush')
  })

  it('forwards navigation to an injected NavigationPort', async () => {
    const nav = createNavigation()
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { provide: globalProvides({ navigation: nav }) },
    })
    await wrapper.find('[data-testid="open-settings"]').trigger('click')
    expect(nav.current.screen).toBe('settings')
  })

  describe('noSession（VS Code 空状态页）', () => {
    it('保留顶栏导航，隐藏左右侧栏与输入框，正文渲染 no-session 槽', () => {
      const wrapper = mount(ChatWorkspace, {
        props: { messages: [], session: undefined, noSession: true },
        global: { provide: globalProvides() },
        slots: { 'no-session': '<div data-testid="empty-state-slot">还没有会话</div>' },
      })
      // 顶栏导航完整可见（G1：导航栏要照常显示）
      expect(wrapper.find('[data-testid="chat-workspace"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="open-session-drawer"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="open-settings"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="toggle-display-mode"]').exists()).toBe(true)
      // 无意义的侧栏 / 消息列表 / 输入框全部不渲染
      expect(wrapper.find('[data-testid="agent-sidebar"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="chat-info-sidebar"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="message-list"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="chat-input"]').exists()).toBe(false)
      // 槽内容落在 main 里，且带单列修饰类（否则正文会挤在 17rem 第一列）
      expect(wrapper.find('.broca-chat-workspace__main [data-testid="empty-state-slot"]').exists()).toBe(true)
      expect(wrapper.classes()).toContain('broca-chat-workspace--no-session')
    })

    it('传了 noSession 但宿主漏传 no-session 槽时退回默认正文，不白屏', () => {
      const wrapper = mount(ChatWorkspace, {
        props: { messages: [], noSession: true },
        global: { provide: globalProvides() },
      })
      expect(wrapper.find('[data-testid="message-list"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="chat-input"]').exists()).toBe(true)
    })

    it('不传 noSession（Web 用法）时侧栏 / 消息列表 / 输入框全在，且不带修饰类', () => {
      const wrapper = mount(ChatWorkspace, {
        props: { messages: [message], session },
        global: { provide: globalProvides() },
      })
      expect(wrapper.find('[data-testid="agent-sidebar"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="chat-info-sidebar"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="message-list"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="chat-input"]').exists()).toBe(true)
      expect(wrapper.classes()).not.toContain('broca-chat-workspace--no-session')
    })
  })
})

describe('SessionDrawer screen (I02/I03)', () => {
  it('closes on Escape/backdrop, returns focus and navigates on selection', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const wrapper: VueWrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [session], selectedIds: ['s-1'] },
      attachTo: document.body,
      global: { provide: globalProvides() },
    })
    await nextTick()
    expect(wrapper.find('[role="dialog"]').attributes('aria-modal')).toBe('true')
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toBeTruthy()
    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(document.activeElement).toBe(outside)

    await wrapper.setProps({ visible: true })
    await nextTick()
    await wrapper.find('.ui-drawer-overlay').trigger('mousedown')
    expect(wrapper.emitted('close')!.length).toBeGreaterThanOrEqual(2)

    await wrapper.find('[data-testid="session-list"] [data-session-id]').trigger('click')
    // 单击要等「双击窗口」（SessionCard 里 250ms）过去才 emit open → 否则双击退化成单击
    await new Promise((resolve) => setTimeout(resolve, 320))
    expect(wrapper.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'chat', params: { session_id: 's-1' } })
    expect(wrapper.emitted('select')?.[0]).toEqual(['s-1'])
    wrapper.unmount()
    outside.remove()
  })

  it('双击会话卡片只上抛 openInNew（不 select / 不导航，视图留在原处）', async () => {
    const wrapper: VueWrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [session] },
      attachTo: document.body,
      global: { provide: globalProvides() },
    })
    await nextTick()
    const card = wrapper.find('[data-testid="session-list"] [data-session-id]')
    await card.trigger('click')
    await card.trigger('dblclick')

    expect(wrapper.emitted('openInNew')?.[0]).toEqual(['s-1'])
    // 双击 ≠ 切会话：不 emit select（宿主会把它当成「同列换面板」），也不导航
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.emitted('navigate')).toBeUndefined()

    // 第一击挂起的单击被撤销，稍后也不会补一个 select
    await new Promise((resolve) => setTimeout(resolve, 320))
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })

  it('uses full-screen drawer on mobile', () => {
    const wrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [], mobile: true },
      global: { provide: globalProvides() },
    })
    expect(wrapper.classes()).toContain('broca-session--mobile')
  })

  /** v-show 关闭时 UiDialog 的根节点带 display:none（jsdom 的 computed style 会滞后，直接看内联样式）。 */
  const dialogHidden = (target: VueWrapper): boolean =>
    (target.get('[data-testid="create-session-dialog"]').attributes('style') ?? '').includes('display: none')

  it('「创建」打开创建弹窗，提交后把参数交给宿主（不自己创建）', async () => {
    const wrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [session] },
      global: { provide: globalProvides() },
    })
    expect(dialogHidden(wrapper)).toBe(true)

    await wrapper.get('[data-testid="session-create"]').trigger('click')
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(false)
    expect(wrapper.emitted('create')).toBeUndefined()

    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toEqual({
      category: 'normal',
      description: undefined,
      workspace: undefined,
      provider: undefined,
      model: undefined,
    })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(true)
  })

  it('宿主关闭抽屉时一并收起创建弹窗', async () => {
    const wrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [session] },
      global: { provide: globalProvides() },
    })
    await wrapper.get('[data-testid="session-create"]').trigger('click')
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(false)

    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(true)
  })

  /**
   * 「一个会话都没有」时宿主传 autoCreate：抽屉一打开就直接弹创建弹窗提示建会话，
   * 用户不需要先自己找到「创建」按钮。
   */
  it('autoCreate：抽屉打开即弹出创建会话弹窗，关闭抽屉后收起', async () => {
    const wrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [], autoCreate: true },
      global: { provide: globalProvides() },
    })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(false)

    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(true)

    // 再次打开（宿主仍认为需要创建）时重新弹出
    await wrapper.setProps({ visible: true })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(false)
  })

  it('autoCreate 默认关闭：抽屉打开不会自己弹创建弹窗', async () => {
    const wrapper = mount(SessionDrawer, {
      props: { visible: true, sessions: [session] },
      global: { provide: globalProvides() },
    })
    await nextTick()
    expect(dialogHidden(wrapper)).toBe(true)
  })
})

/**
 * 回归：「会话管理页没有 runner 状态轮询」。
 *
 * `runner_status` 只在拉列表那一刻取值。抽屉以前只在挂载 / 增删时拉一次，于是点「启动」
 * 后卡片永远停在 Starting、别处启停过的会话状态也一直是旧值。现在抽屉打开期间按间隔
 * 静默重拉（`poll`）：过渡态 1.5s 一拍，稳定后 5s 一拍，关闭抽屉或页面隐藏时停手。
 */
describe('SessionDrawer runner 状态轮询', () => {
  const starting: Session = { ...session, runner_status: 'starting' }
  const alive: Session = { ...session, runner_status: 'alive' }

  function mountDrawer(props: { visible: boolean; sessions?: readonly Session[] }) {
    return mount(SessionDrawer, {
      props: { sessions: [], ...props },
      global: { provide: globalProvides() },
    })
  }

  it('打开即拉一次，之后按 5s 轮询；关闭抽屉后停手', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountDrawer({ visible: false, sessions: [alive] })
      expect(wrapper.emitted('poll')).toBeUndefined()

      await wrapper.setProps({ visible: true })
      // 打开即刷新：常驻挂载的抽屉里可能是很久以前的旧快照
      expect(wrapper.emitted('poll')).toHaveLength(1)

      vi.advanceTimersByTime(4999)
      expect(wrapper.emitted('poll')).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(wrapper.emitted('poll')).toHaveLength(2)

      await wrapper.setProps({ visible: false })
      vi.advanceTimersByTime(60_000)
      expect(wrapper.emitted('poll')).toHaveLength(2)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('有会话处于过渡态时加密到 1.5s，稳定后回到 5s', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountDrawer({ visible: true, sessions: [starting] })
      expect(wrapper.emitted('poll')).toHaveLength(1)

      vi.advanceTimersByTime(1500)
      expect(wrapper.emitted('poll')).toHaveLength(2)
      vi.advanceTimersByTime(1500)
      expect(wrapper.emitted('poll')).toHaveLength(3)

      // 刷新回来的列表里状态稳定（alive）→ 之后回到 5s 慢拍
      // （已排好的那一拍快拍仍会走完，只影响一次）
      await wrapper.setProps({ sessions: [alive] })
      vi.advanceTimersByTime(1500)
      expect(wrapper.emitted('poll')).toHaveLength(4)
      vi.advanceTimersByTime(4999)
      expect(wrapper.emitted('poll')).toHaveLength(4)
      vi.advanceTimersByTime(1)
      expect(wrapper.emitted('poll')).toHaveLength(5)

      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('点「启动」把列表刷成过渡态后立刻切快节奏（不等慢拍的剩余时间）', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountDrawer({ visible: true, sessions: [alive] })
      expect(wrapper.emitted('poll')).toHaveLength(1)

      // 慢拍已排到 5s，此刻刷新回 starting（用户点了启动）
      vi.advanceTimersByTime(1000)
      await wrapper.setProps({ sessions: [starting] })
      vi.advanceTimersByTime(1500)
      expect(wrapper.emitted('poll')).toHaveLength(2)

      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('页面隐藏时跳过这一拍（后台标签页不空转请求）', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountDrawer({ visible: true, sessions: [alive] })
      expect(wrapper.emitted('poll')).toHaveLength(1)

      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      try {
        vi.advanceTimersByTime(5000)
        expect(wrapper.emitted('poll')).toHaveLength(1)
      } finally {
        delete (document as unknown as Record<string, unknown>).hidden
      }

      // 恢复可见后恢复轮询
      vi.advanceTimersByTime(5000)
      expect(wrapper.emitted('poll')).toHaveLength(2)

      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('remaining screens', () => {
  beforeEach(() => {
    providePlatform(createTestPlatform())
  })

  it('SettingsWorkspace renders the 3.2c panels by default and can go back', async () => {
    const wrapper = mount(SettingsWorkspace, {
      props: {
        general: { log_level: 'INFO' },
        llm: {},
        toolPermission: { tools: {} },
        mcp: {},
      },
      global: { provide: globalProvides() },
    })
    expect(wrapper.find('[data-testid="settings-panels"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="client-panel"]').exists()).toBe(true)
    await wrapper.find('[data-testid="settings-back"]').trigger('click')
    expect(wrapper.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'chat' })
  })

  it('CrewWorkspace renders header, tabs, empty states and the toolbar slot', async () => {
    const wrapper = mount(CrewWorkspace, {
      props: { sessionId: 's-1', workspace: '/ws', configFiles: [], executions: [] },
      slots: { 'crew-toolbar': '<span data-testid="crew-toolbar-slot">toolbar</span>' },
      global: { provide: globalProvides() },
    })
    expect(wrapper.find('[data-testid="crew-workspace"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('编排管理')
    expect(wrapper.find('[data-testid="crew-toolbar-slot"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-session-id"]').text()).toContain('s-1')
    // 执行记录页签默认激活：空列表 + 无「新建编排」按钮
    expect(wrapper.find('[data-testid="crew-execution-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-open-editor"]').exists()).toBe(false)
    // 独立面板（VS Code）不展示「返回聊天」，Web 宿主传 show-back-to-chat 才出现
    expect(wrapper.find('[data-testid="crew-back-to-chat"]').exists()).toBe(false)

    await nextTick()
    const configsTab = wrapper.findAll('[role="tab"]').find((tab) => tab.text().includes('已有编排'))
    expect(configsTab).toBeDefined()
    await configsTab!.trigger('click')
    expect(wrapper.find('[data-testid="crew-config-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-open-editor"]').exists()).toBe(true)

    await wrapper.find('[data-testid="crew-open-editor"]').trigger('click')
    expect(wrapper.emitted('openEditor')).toHaveLength(1)
    await wrapper.find('[data-testid="crew-refresh"]').trigger('click')
    expect(wrapper.emitted('refresh')?.[0]).toEqual(['configs'])
  })

  it('CrewWorkspace renders with defaults (no props) without crashing', () => {
    const empty = mount(CrewWorkspace, { props: {}, global: { provide: globalProvides() } })
    expect(empty.find('[data-testid="crew-workspace"]').exists()).toBe(true)
    expect(empty.find('[data-testid="crew-execution-empty"]').exists()).toBe(true)
  })

  it('CrewWorkspace forwards list, drawer, editor and navigation intents', async () => {
    const execution = {
      execution_id: 'e-1',
      session_id: 's-1',
      crew_name: 'demo',
      description: '',
      orchestrator_type: 'pipeline',
      agent_count: 2,
      status: 'running',
      created_at: '2025-01-01',
    } as never
    const wrapper = mount(CrewWorkspace, {
      props: {
        sessionId: 's-1',
        workspace: '/ws',
        executions: [execution],
        executionsTotal: 1,
        configFiles: [],
        detail: execution,
        detailVisible: true,
        yamlVisible: true,
        yamlContent: 'name: demo',
        yamlFilename: 'crew.yaml',
        selectedExecutionId: 'e-1',
        showBackToChat: true,
      },
      global: { provide: globalProvides() },
    })
    await nextTick()

    await wrapper.find('[data-testid="crew-execution-open-chat"]').trigger('click')
    expect(wrapper.emitted('openChat')?.[0]?.[0]).toMatchObject({ execution_id: 'e-1' })
    await wrapper.find('[data-testid="crew-execution-abort"]').trigger('click')
    expect(wrapper.emitted('abort')?.[0]).toEqual(['e-1'])
    await wrapper.find('[data-testid="crew-execution-card"]').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual(['e-1'])
    expect(wrapper.find('[data-testid="crew-detail-drawer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-yaml-input"]').exists()).toBe(true)

    await wrapper.find('[data-testid="crew-back-to-chat"]').trigger('click')
    expect(wrapper.emitted('navigate')?.at(-1)?.[0]).toEqual({ screen: 'chat', params: { session_id: 's-1' } })
  })

  it('Task/Job screens navigate without a router', async () => {
    const nav = createNavigation()
    const provides = globalProvides({ navigation: nav })
    const tasks = mount(TaskListScreen, { props: { tasks: [task] }, global: { provide: provides } })
    await tasks.find('[data-testid="task-open"]').trigger('click')
    expect(tasks.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'taskDetail', params: { task_id: 't1' } })

    const jobs = mount(JobListScreen, { props: { jobs: [job] }, global: { provide: provides } })
    await jobs.find('[data-testid="job-open"]').trigger('click')
    expect(jobs.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'jobDetail', params: { job_id: 'j1' } })
  })
})
