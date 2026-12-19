/**
 * Chat rendering/interaction parity with `main`'s VS Code chat page.
 *
 * These lock the behaviours that had drifted (or were outright broken) in the shared
 * MessageItem/MessageList/TurnCard used by Web + VS Code:
 *  - payload extraction (command results, raw_input, multi-modal parts, nested JSON,
 *    the `[附件文件]:` trailer),
 *  - sender/time/icon/file rendering,
 *  - undo gating + confirmation (shared by both hosts),
 *  - detail/concise timeline behaviour.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { confirmRequests, resolveConfirm } from '@broca/ui'
import type { Message, MessageRole, MessageType } from '@broca/protocol'
import MessageItem from './MessageItem.vue'
import MessageList from './MessageList.vue'
import TurnCard from './TurnCard.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import {
  fileIcon,
  formatFileSize,
  formatMessageTime,
  messageIcon,
  messageKind,
  messageText,
  senderLabel,
} from './messageModel.ts'

function message(
  type: MessageType,
  role: MessageRole,
  content: string,
  data: Record<string, unknown> = {},
  id: string = type,
): Message {
  return {
    message_id: id,
    message_type: type,
    role,
    timestamp: '2025-01-01T00:00:00Z',
    data: { content, ...data },
  }
}

function turn(overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
    turnId: 'turn-1',
    sequenceNumber: 1,
    agentId: 'a1',
    agentName: 'Agent',
    userMessage: 'hello',
    userMessages: ['hello'],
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
    changedFiles: null,
    errorMessage: null,
    errorSeverity: null,
    recoveryHint: null,
    userFiles: null,
    ...overrides,
  }
}

afterEach(() => {
  confirmRequests.splice(0)
})

// ── Scroll stubs ────────────────────────────────────────────────────────────
// jsdom 不做布局，滚动尺寸恒为 0；这里按「已渲染条目数 × 行高」模拟 scrollHeight，
// 这样「翻页插入更早一页 → 补 scrollTop」的锚定逻辑才可被断言。
type MountedList = { find: (selector: string) => { element: Element } }
const scrollTops = new WeakMap<HTMLElement, number>()

function installScrollStubs(
  wrapper: MountedList,
  selector = '[data-message-id]',
  rowHeight = 400,
  clientHeight = 200,
): HTMLElement {
  const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => el.querySelectorAll(selector).length * rowHeight,
  })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => scrollTops.get(el) ?? 0,
    set: (value: number) => {
      scrollTops.set(el, value)
    },
  })
  return el
}

function listEl(wrapper: MountedList): HTMLElement {
  return wrapper.find('[data-testid="message-list"]').element as HTMLElement
}
function setScrollTop(wrapper: MountedList, value: number): void {
  listEl(wrapper).scrollTop = value
}
function scrollTopOf(wrapper: MountedList): number {
  return listEl(wrapper).scrollTop
}
function scrollHeightOf(wrapper: MountedList): number {
  return listEl(wrapper).scrollHeight
}

describe('payload extraction (main getContent parity)', () => {
  it('reads command_result data.result (object or string)', () => {
    expect(messageText(message('command_result', 'system', '', { result: { code: 0, message: 'ok' } }))).toBe('ok')
    expect(messageText(message('command_result', 'system', '', { result: 'raw' }))).toBe('raw')
    expect(messageText(message('command_result', 'system', '', { result: { code: 0 } }))).toContain('"code": 0')
  })

  it('prefers raw_input and falls back to data.message', () => {
    expect(messageText(message('user_message', 'user', 'ignored', { raw_input: 'typed' }))).toBe('typed')
    expect(messageText(message('system_message', 'system', '', { message: 'notice' }))).toBe('notice')
  })

  it('never renders a null/empty raw_input as the literal string "null"', () => {
    // Regression: mid-turn injected AGENT_NOTIFY (communicate notify) broadcasts
    // `raw_input: null`; `String(null)` used to show as "null" until a refresh.
    expect(
      messageText(
        message('user_message', 'user', '', {
          raw_input: null,
          content: JSON.stringify({ content: '[Notify from Broca]: done' }),
        }),
      ),
    ).toBe('[Notify from Broca]: done')
    expect(
      messageText(
        message('user_message', 'user', '', { raw_input: '', content: JSON.stringify({ content: 'fallback' }) }),
      ),
    ).toBe('fallback')
  })

  it('unwraps JSON, multi-modal parts and double-encoded content', () => {
    expect(messageText(message('agent_response', 'assistant', JSON.stringify({ content: 'inner' })))).toBe('inner')
    expect(
      messageText(
        message(
          'agent_response',
          'assistant',
          JSON.stringify({
            content: [
              { type: 'text', text: 'part-a' },
              { type: 'image', text: 'ignored' },
            ],
          }),
        ),
      ),
    ).toBe('part-a')
    const nested = JSON.stringify({ content: JSON.stringify({ content: 'double' }) })
    expect(messageText(message('agent_response', 'assistant', nested))).toBe('double')
  })

  it('strips the attachment trailer from user messages', () => {
    const user = message(
      'user_message',
      'user',
      JSON.stringify({
        content: '看一下这个\n\n[附件文件]: a.png',
      }),
    )
    expect(messageText(user)).toBe('看一下这个')
  })

  it('classifies agent_system_message as a system notice', () => {
    expect(messageKind(message('agent_system_message', 'agent_system', 'compacted'))).toBe('system')
    expect(messageKind({ ...message('system_message', 'agent_system', 'x') })).toBe('system')
  })
})

describe('presentation helpers', () => {
  it('formats timestamps like main (today / this year / older)', () => {
    const now = new Date('2025-06-15T12:00:00')
    expect(formatMessageTime(new Date('2025-06-15T09:08:07'), now)).toBe('09:08:07')
    expect(formatMessageTime(new Date('2025-03-02T09:08:00'), now)).toBe('03-02 09:08')
    expect(formatMessageTime(new Date('2024-03-02T09:08:00'), now)).toBe('2024-03-02 09:08')
    expect(formatMessageTime(undefined)).toBe('')
    expect(formatMessageTime('not-a-date')).toBe('')
  })

  it('resolves sender labels with agent names', () => {
    const options = { agentNames: { a1: 'Main' }, currentAgentId: 'a1' }
    expect(senderLabel(message('user_message', 'user', 'hi'), 'user', options)).toBe('You')
    // Agent-sourced user messages never claim the human typed them.
    expect(
      senderLabel(
        {
          ...message('user_message', 'user', '[Request from scout]: ping', { from_agent: true }),
        },
        'user',
        options,
      ),
    ).toBe('Agent · scout')
    expect(
      senderLabel(
        {
          ...message('user_message', 'user', 'no prefix', { from_agent: true }),
        },
        'user',
        options,
      ),
    ).toBe('Agent')
    // 系统组件（后台命令通知 / cron 提醒）走同一通道，但作者不是 Agent。
    expect(
      senderLabel(
        {
          ...message('user_message', 'user', '[Notify from process_manager]: [Background job finished] job_id: j-1', {
            from_agent: true,
          }),
        },
        'user',
        options,
      ),
    ).toBe('process_manager')
    expect(senderLabel({ ...message('user_message', 'user', 'hi'), receiver_id: 'a1' }, 'user', options)).toBe('You')
    expect(senderLabel({ ...message('user_message', 'user', 'hi'), receiver_id: 'a2' }, 'user', options)).toBe(
      'You → @a2',
    )
    expect(senderLabel({ ...message('tool_call', 'tool', 'x'), sender_id: 'a1' }, 'tool', options)).toBe('@Main - Tool')
    expect(senderLabel({ ...message('agent_response', 'assistant', 'x'), sender_id: 'a1' }, 'agent', options)).toBe(
      '@Main',
    )
    expect(senderLabel(message('error', 'assistant', 'x'), 'error', options)).toBe('Error')
    expect(senderLabel(message('system_message', 'system', 'x'), 'system', options)).toBe('System')
  })

  it('icons tool calls by status and files by type', () => {
    expect(messageIcon('tool', 'running')).toBe('🔧⏳')
    expect(messageIcon('tool', 'success')).toBe('🔧✅')
    expect(messageIcon('tool', 'error')).toBe('🔧❌')
    expect(messageIcon('agent')).toBe('🤖')
    expect(fileIcon('application/pdf')).toBe('📄')
    expect(fileIcon('', 'shot.PNG')).toBe('🖼️')
    expect(fileIcon(undefined, 'archive.zip')).toBe('📦')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(undefined)).toBe('')
  })
})

describe('MessageItem rendering + undo', () => {
  it('renders sender, formatted time, status icon, tool name/args fallbacks', () => {
    const tool: Message = {
      message_id: 'tool-1',
      message_type: 'tool_call',
      role: 'tool',
      timestamp: '2025-01-01T00:00:00Z',
      sender_id: 'a1',
      data: { name: 'shell', args: JSON.stringify({ command: 'ls' }) },
    }
    const wrapper = mount(MessageItem, {
      props: { message: tool, agentNames: { a1: 'Main' }, currentAgentId: 'a1' },
    })
    expect(wrapper.find('[data-testid="message-sender"]').text()).toBe('@Main - Tool')
    expect(wrapper.find('[data-testid="message-time"]').text()).toMatch(/\d{2}:\d{2}/)
    expect(wrapper.find('[data-testid="message-icon"]').text()).toBe('🔧⏳')
    expect(wrapper.find('[data-testid="tool-call"] strong').text()).toBe('shell')
    expect(wrapper.find('[data-testid="tool-parameters"]').exists()).toBe(true)
  })

  it('renders error severity and recovery hint', () => {
    const error = message('agent_error', 'assistant', 'boom', {
      severity: 'warning',
      recovery_hint: 'retry',
    })
    const wrapper = mount(MessageItem, { props: { message: error } })
    expect(wrapper.find('.broca-message__error--warning').exists()).toBe(true)
    expect(wrapper.find('[data-testid="error-text"]').text()).toBe('boom')
    expect(wrapper.find('[data-testid="recovery-hint"]').text()).toContain('retry')
  })

  it('renders a standalone error the same in concise and detail mode (no kind tag, timestamp kept)', () => {
    // 回归：简洁模式时间线里的独立错误卡片此前会多出一个英文 `error` 标签、并丢掉时间戳，
    // 与详细模式不一致。错误靠 ⚠️ + 红色强调条已足够辨识，两种模式必须是同一套外观。
    const error = message(
      'agent_error',
      'assistant',
      'boom',
      {
        severity: 'warning',
        recovery_hint: 'retry',
      },
      'e-1',
    )
    const detail = mount(MessageItem, { props: { message: error, displayMode: 'detail' } })
    const concise = mount(MessageItem, { props: { message: error, displayMode: 'concise' } })

    // 头部徽标：两种模式都不该有 kind 标签（简洁模式此前会渲染 `error`）。
    expect(detail.findAll('.broca-message__head .ui-tag')).toHaveLength(0)
    expect(concise.findAll('.broca-message__head .ui-tag')).toHaveLength(0)
    // 时间戳：简洁模式的错误卡片也保留。
    expect(concise.find('[data-testid="message-time"]').text()).toMatch(/\d{2}:\d{2}/)
    // 外层与错误区块的类名/内容完全一致。
    expect(concise.classes()).toEqual(detail.classes())
    expect(concise.find('.broca-message__error').classes()).toEqual(detail.find('.broca-message__error').classes())
    expect(concise.find('[data-testid="error-text"]').text()).toBe(detail.find('[data-testid="error-text"]').text())
  })

  it('keeps the kind tag for non-error standalone rows in concise mode', () => {
    // 只有错误卡片做对齐；其它 kind 在简洁时间线里仍靠标签区分，避免误伤。
    const wrapper = mount(MessageItem, {
      props: { message: message('agent_response', 'assistant', 'answer'), displayMode: 'concise' },
    })
    expect(wrapper.find('.broca-message__head .ui-tag').text()).toBe('agent')
    expect(wrapper.find('[data-testid="message-time"]').exists()).toBe(false)
  })

  it('renders attachment icon and human-readable size', () => {
    const user = message('user_message', 'user', 'see file', {
      files: [{ name: 'report.pdf', type: 'application/pdf', size: 2048, url: '', path: '/tmp/report.pdf' }],
    })
    const wrapper = mount(MessageItem, { props: { message: user } })
    expect(wrapper.find('[data-testid="user-file-0"]').text()).toContain('report.pdf')
    expect(wrapper.find('[data-testid="user-file-0"]').text()).toContain('2.0 KB')
    expect(wrapper.find('[data-testid="user-file-0"]').text()).toContain('📄')
  })

  it('gates per-message undo on connection/runner context and confirms before emitting', async () => {
    const user = message('user_message', 'user', 'undo me', {}, 'm-1')
    const denied = mount(MessageItem, { props: { message: user, connected: true, sessionId: '', runnerAlive: true } })
    expect(denied.find('[data-testid="message-action-undo"]').exists()).toBe(false)

    const orchestration = mount(MessageItem, {
      props: { message: user, connected: true, sessionId: 's-1', runnerAlive: true, isOrchestration: true },
    })
    expect(orchestration.find('[data-testid="message-action-undo"]').exists()).toBe(false)

    const wrapper = mount(MessageItem, {
      props: { message: user, connected: true, sessionId: 's-1', runnerAlive: true },
    })
    await wrapper.find('[data-testid="message-action-undo"]').trigger('click')
    expect(confirmRequests).toHaveLength(1)
    resolveConfirm(confirmRequests[0]!.id, true)
    await flushPromises()
    expect(wrapper.emitted('undo')).toEqual([[user, 'turn']])
  })

  it('uses step-level undo for tool calls / agent responses', async () => {
    const agent = message('agent_response', 'assistant', 'answer', {}, 'm-2')
    const wrapper = mount(MessageItem, {
      props: { message: agent, connected: true, sessionId: 's-1', runnerAlive: true },
    })
    await wrapper.find('[data-testid="message-action-undo"]').trigger('click')
    resolveConfirm(confirmRequests[0]!.id, true)
    await flushPromises()
    expect(wrapper.emitted('undo')).toEqual([[agent, 'step']])
  })

  it('hides detail-mode undo for messages of a running turn (TurnCard parity)', async () => {
    // Regression: detail mode gated undo only on connection context, so a message of a
    // still-running turn showed an undo entry while the turn had not settled. Concise
    // mode (TurnCard) already hides it for non-terminal turns; detail must match.
    const runningMsg = { ...message('agent_response', 'assistant', 'partial', {}, 'm-run'), turn_id: 'turn-live' }
    const doneMsg = { ...message('agent_response', 'assistant', 'final', {}, 'm-done'), turn_id: 'turn-old' }
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'detail',
        messages: [runningMsg, doneMsg],
        turns: [
          turn({ turnId: 'turn-live', status: 'active', isActive: true }),
          turn({ turnId: 'turn-old', status: 'completed', isActive: false }),
        ],
        connected: true,
        sessionId: 's-1',
        runnerAlive: true,
      },
    })
    const cards = wrapper.findAll('.broca-message')
    expect(cards[0]!.find('[data-testid="message-action-undo"]').exists()).toBe(false)
    expect(cards[1]!.find('[data-testid="message-action-undo"]').exists()).toBe(true)

    // Once the live turn settles the undo entry appears (reactive to turn status).
    await wrapper.setProps({
      turns: [
        turn({ turnId: 'turn-live', status: 'completed', isActive: false }),
        turn({ turnId: 'turn-old', status: 'completed', isActive: false }),
      ],
    })
    expect(wrapper.findAll('[data-testid="message-action-undo"]')).toHaveLength(2)
  })
})

describe('TurnCard interactions', () => {
  it('shows undo only for terminal turns with a message id, on hover, and confirms', async () => {
    const base = turn()
    const hidden = mount(TurnCard, {
      props: { turn: base, connected: true, sessionId: 's-1', runnerAlive: true },
    })
    expect(hidden.find('[data-testid="turn-undo"]').exists()).toBe(false)

    const active = mount(TurnCard, {
      props: {
        turn: turn({ status: 'active', lastMessageId: null }),
        connected: true,
        sessionId: 's-1',
        runnerAlive: true,
      },
    })
    await active.trigger('mouseenter')
    expect(active.find('[data-testid="turn-undo"]').exists()).toBe(false)

    const wrapper = mount(TurnCard, {
      props: { turn: base, connected: true, sessionId: 's-1', runnerAlive: true },
    })
    await wrapper.trigger('mouseenter')
    await wrapper.find('[data-testid="turn-undo"]').trigger('click')
    resolveConfirm(confirmRequests[0]!.id, true)
    await flushPromises()
    expect(wrapper.emitted('undo')).toEqual([[base]])
  })

  it('does not duplicate a turn error inside the card (errors stay standalone timeline items)', () => {
    const wrapper = mount(TurnCard, {
      props: { turn: turn({ status: 'error', errorMessage: 'boom', errorSeverity: 'critical' }) },
    })
    expect(wrapper.text()).not.toContain('boom')
  })
})

describe('MessageList modes', () => {
  it('merges standalone errors/system notices into the concise timeline by time', () => {
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', createdAt: '2025-01-01T00:00:02Z' })],
        messages: [
          message('error', 'assistant', 'bad', {}, 'e-1'),
          message('agent_system_message', 'agent_system', 'compacted', {}, 's-1'),
        ],
      },
    })
    const ids = wrapper
      .findAll('[data-message-kind], [data-turn-id]')
      .map((node) => node.attributes('data-message-id') ?? node.attributes('data-turn-id'))
    expect(ids).toContain('t-1')
    expect(ids).toContain('e-1')
    expect(ids).toContain('s-1')
  })

  it('follows the bottom when a standalone system notice is appended in concise mode', async () => {
    // 回归：简洁模式的自动滚动只盯 `turns.length`，系统消息独立进入时间线却不会让
    // 条目数变化 —— 结果「compact 到了」消息渲染在底部、页面却停在原处。
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', createdAt: '2025-01-01T00:00:01Z' })],
        messages: [],
      },
    })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)
    setScrollTop(wrapper, 100) // 400 - 100 - 300 = 0 < 150 → 贴近底部

    await wrapper.setProps({
      messages: [message('agent_system_message', 'agent_system', 'compacted', {}, 's-1')],
    })
    await flushPromises()

    expect(scrollHeightOf(wrapper)).toBe(800)
    expect(scrollTopOf(wrapper)).toBe(800)
  })

  it('follows the bottom when a standalone error is appended in concise mode', async () => {
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', createdAt: '2025-01-01T00:00:01Z' })],
        messages: [],
      },
    })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)
    setScrollTop(wrapper, 100)

    await wrapper.setProps({
      messages: [message('agent_error', 'assistant', 'boom', {}, 'e-1')],
    })
    await flushPromises()

    expect(scrollTopOf(wrapper)).toBe(scrollHeightOf(wrapper))
  })

  it('lands on the first standalone notice when the concise list starts empty', async () => {
    const wrapper = mount(MessageList, { props: { displayMode: 'concise', turns: [], messages: [] } })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)

    await wrapper.setProps({
      messages: [message('agent_system_message', 'agent_system', 'connected', {}, 's-1')],
      turns: [turn({ turnId: 't-1', createdAt: '2025-01-01T00:00:02Z' })],
    })
    await flushPromises()

    expect(scrollTopOf(wrapper)).toBe(scrollHeightOf(wrapper))
  })

  it('does not yank the viewport for a standalone notice while reading concise history', async () => {
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'concise',
        turns: [1, 2, 3].map((n) =>
          turn({
            turnId: `t-${n}`,
            sequenceNumber: n,
            createdAt: `2025-01-01T00:00:0${n}Z`,
          }),
        ),
        messages: [],
      },
    })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)
    setScrollTop(wrapper, 200) // 1200 - 200 - 300 = 700 ≥ 150 → 在翻看历史

    await wrapper.setProps({
      messages: [message('agent_system_message', 'agent_system', 'compacted', {}, 's-1')],
    })
    await flushPromises()

    expect(scrollTopOf(wrapper)).toBe(200)
  })

  it('follows content updates of standalone notices in concise mode', async () => {
    vi.useFakeTimers()
    try {
      const notice = message('agent_system_message', 'agent_system', 'compacting', {}, 's-1')
      const wrapper = mount(MessageList, {
        props: { displayMode: 'concise', turns: [], messages: [notice] },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)
      setScrollTop(wrapper, 100)

      await wrapper.setProps({
        messages: [{ ...notice, data: { ...notice.data, content: 'compacted' } }],
      })
      await flushPromises()
      vi.advanceTimersByTime(60)
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(scrollHeightOf(wrapper))
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders the shared redo button only when a redo is available', async () => {
    const wrapper = mount(MessageList, { props: { messages: [message('agent_response', 'assistant', 'x')] } })
    expect(wrapper.find('[data-testid="redo-button"]').exists()).toBe(false)
    await wrapper.setProps({ showRedo: true })
    await wrapper.find('[data-testid="redo-button"]').trigger('click')
    expect(wrapper.emitted('redo')).toHaveLength(1)
  })

  it('jumps to the latest item when the display mode is switched', async () => {
    // 精简 ⇄ 明细是两套完全不同的数据源（turn 卡片 vs 消息行），旧滚动偏移对新列表没有
    // 意义，所以切换后直接落到底部（最新），不再按百分比还原位置。
    const wrapper = mount(MessageList, {
      props: { displayMode: 'detail', messages: [message('agent_response', 'assistant', 'x')] },
    })
    const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
    let scrollTop = 40
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 500 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 100 })
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
      },
    })

    await wrapper.setProps({ displayMode: 'concise' })
    await flushPromises()

    expect(scrollTop).toBe(500)
  })

  it('lands on the newest item even when the switched-to data arrives later', async () => {
    // 回归：切模式时目标模式的数据往往还在路上（简洁模式补拉 turn / 明细模式补拉第一页）。
    // 切换当下列表可能还是空的，数据到达后**必须**落到最新，而不是停在旧位置。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { displayMode: 'detail', messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')] },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-message-id], [data-turn-id]', 400, 300)

      await wrapper.setProps({ displayMode: 'concise', turns: [] })
      await flushPromises()

      await wrapper.setProps({
        turns: [
          turn({ turnId: 't-1', sequenceNumber: 1, createdAt: '2025-01-01T00:00:01Z' }),
          turn({ turnId: 't-2', sequenceNumber: 2, createdAt: '2025-01-01T00:00:02Z' }),
          turn({ turnId: 't-3', sequenceNumber: 3, createdAt: '2025-01-01T00:00:03Z' }),
        ],
      })
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(scrollHeightOf(wrapper))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps following after one large content update right after the mode switch', async () => {
    // 回归（用户报「很多实时消息更新时，从明细切到简洁没滚到最后」）：切换后仍源源不断
    // 的内容更新里，**一次**大块更新（长响应 / 推理 / 工具输出）就能把列表顶高几百像素。
    // 若按「更新后还算不算贴近底部」判断，跟随当场断掉、视口停在半空；所以意图必须在
    // DOM patch 之前采样，并依赖切模式后的贴底窗口。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: {
          displayMode: 'detail',
          messages: [
            message('agent_response', 'assistant', 'a', {}, 'm-1'),
            message('agent_response', 'assistant', 'b', {}, 'm-2'),
            message('agent_response', 'assistant', 'c', {}, 'm-3'),
          ],
        },
      })
      await flushPromises()

      const height = { value: 1200 }
      const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height.value })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTops.get(el) ?? 0,
        set: (value: number) => {
          scrollTops.set(el, value)
        },
      })
      setScrollTop(wrapper, 0) // 用户正在看历史

      await wrapper.setProps({
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', status: 'active', isActive: true, finalResponse: 'partial' })],
      })
      await flushPromises()
      expect(scrollTopOf(wrapper)).toBe(height.value) // 切换后先落到底

      // 一次大块内容更新：行数不变，高度 +800（远超 150px 的「贴近底部」阈值）。
      height.value = 2000
      await wrapper.setProps({
        turns: [turn({ turnId: 't-1', status: 'active', isActive: true, finalResponse: 'partial + 800px more' })],
      })
      await flushPromises()
      vi.advanceTimersByTime(60)
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(2000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops sticking to the newest when the user scrolls after a mode switch', async () => {
    // 贴底窗口只在「刚切换、数据还在落」的短暂时段内生效：用户一旦自己滚动就立刻交还
    // 控制权，否则会跟用户抢滚动条。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { displayMode: 'detail', messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')] },
      })
      await flushPromises()
      const height = { value: 1200 }
      const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height.value })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTops.get(el) ?? 0,
        set: (value: number) => {
          scrollTops.set(el, value)
        },
      })

      await wrapper.setProps({
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', status: 'active', isActive: true, finalResponse: 'partial' })],
      })
      await flushPromises()
      vi.advanceTimersByTime(300) // 越过程序化跳转的滚动守卫 + 待落地的 50ms 合并跳转
      await flushPromises()

      // 用户往上滚去翻历史。
      setScrollTop(wrapper, 0)
      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      await flushPromises()
      expect(scrollTopOf(wrapper)).toBe(0)

      height.value = 2000
      await wrapper.setProps({
        turns: [turn({ turnId: 't-1', status: 'active', isActive: true, finalResponse: 'partial + much more' })],
      })
      await flushPromises()
      vi.advanceTimersByTime(1200)
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows height growth that no content signature tracks (tool rows / todo list)', async () => {
    // 回归：卡片长高的来源不止流式正文 —— 工具调用逐条冒出、待办、思考区展开都不改变
    // `contentSignature`。真实会话里切换后 700ms 卡片长高 68px，跟随就断了。
    class FakeResizeObserver {
      static instances: FakeResizeObserver[] = []
      cb: () => void
      targets: Element[] = []
      constructor(cb: () => void) {
        this.cb = cb
        FakeResizeObserver.instances.push(this)
      }
      observe(target: Element): void {
        this.targets.push(target)
      }
      disconnect(): void {
        this.targets = []
      }
      fire(): void {
        this.cb()
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    try {
      const wrapper = mount(MessageList, {
        props: { displayMode: 'detail', messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')] },
      })
      await flushPromises()

      const height = { value: 1200 }
      const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height.value })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTops.get(el) ?? 0,
        set: (value: number) => {
          scrollTops.set(el, value)
        },
      })

      await wrapper.setProps({
        displayMode: 'concise',
        turns: [turn({ turnId: 't-1', status: 'active', isActive: true })],
      })
      await flushPromises()

      const observer = FakeResizeObserver.instances.at(-1)!
      expect(observer.targets.length).toBe(1)

      height.value = 1268 // 卡片多了一行工具调用，签名没变
      observer.fire()
      expect(scrollTopOf(wrapper)).toBe(1268)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not jump for height growth while the user is reading history', async () => {
    class FakeResizeObserver {
      static instances: FakeResizeObserver[] = []
      cb: () => void
      targets: Element[] = []
      constructor(cb: () => void) {
        this.cb = cb
        FakeResizeObserver.instances.push(this)
      }
      observe(target: Element): void {
        this.targets.push(target)
      }
      disconnect(): void {
        this.targets = []
      }
      fire(): void {
        this.cb()
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    try {
      const wrapper = mount(MessageList, {
        props: {
          displayMode: 'detail',
          messages: [
            message('agent_response', 'assistant', 'a', {}, 'm-1'),
            message('agent_response', 'assistant', 'b', {}, 'm-2'),
          ],
        },
      })
      await flushPromises()

      const height = { value: 1200 }
      const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height.value })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTops.get(el) ?? 0,
        set: (value: number) => {
          scrollTops.set(el, value)
        },
      })
      setScrollTop(wrapper, 0) // 1200 - 0 - 300 = 900 ≥ 150 → 在翻看历史

      height.value = 1268
      FakeResizeObserver.instances.at(-1)!.fire()
      expect(scrollTopOf(wrapper)).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lands on the latest message when the first page fills an empty list (page refresh)', async () => {
    // 回归：刷新后列表从空变满，必须落到底部（最新）。判断「是否跟到底部」要用增长**之前**
    // 的布局，否则会误判成「用户在看历史」而停在顶部。
    const wrapper = mount(MessageList, { props: { messages: [] } })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id]', 400, 300)
    setScrollTop(wrapper, 0)

    await wrapper.setProps({
      messages: [
        message('user_message', 'user', 'q1', {}, 'm-1'),
        message('agent_response', 'assistant', 'a1', {}, 'm-2'),
        message('user_message', 'user', 'q2', {}, 'm-3'),
      ],
    })
    await flushPromises()

    expect(scrollHeightOf(wrapper)).toBe(1200)
    expect(scrollTopOf(wrapper)).toBe(1200)
  })

  it('follows the bottom for a live append while the user is reading at the bottom', async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')] },
    })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id]', 400, 300)
    setScrollTop(wrapper, 100) // 400 - 100 - 300 = 0 < 150 → 贴近底部

    await wrapper.setProps({
      messages: [
        message('agent_response', 'assistant', 'x', {}, 'm-1'),
        message('agent_response', 'assistant', 'y', {}, 'm-2'),
      ],
    })
    await flushPromises()

    expect(scrollTopOf(wrapper)).toBe(800)
  })

  it('stays put for a live append while the user is reading older messages', async () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          message('agent_response', 'assistant', 'x', {}, 'm-1'),
          message('agent_response', 'assistant', 'y', {}, 'm-2'),
          message('agent_response', 'assistant', 'z', {}, 'm-3'),
        ],
      },
    })
    await flushPromises()
    installScrollStubs(wrapper, '[data-message-id]', 400, 300)
    setScrollTop(wrapper, 200) // 1200 - 200 - 300 = 700 ≥ 150 → 在翻看历史

    await wrapper.setProps({
      messages: [
        message('agent_response', 'assistant', 'x', {}, 'm-1'),
        message('agent_response', 'assistant', 'y', {}, 'm-2'),
        message('agent_response', 'assistant', 'z', {}, 'm-3'),
        message('agent_response', 'assistant', 'new', {}, 'm-4'),
      ],
    })
    await flushPromises()

    expect(scrollTopOf(wrapper)).toBe(200)
  })

  it('stops auto-following when the user scrolls up during streaming (within the 150px threshold)', async () => {
    // 回归（移动端「思考中时向上滚不上去，被新消息自动滚下去」）：移动端触摸滚动是连续的，
    // 思考 / 流式输出期间内容每几十毫秒长一次。只按 `isNearBottom()`（150px）门控时，用户
    // 刚往上挪几十像素就又被拽回底部，永远逃不出 150px —— 简洁 / 明细共用同一份滚动逻辑，
    // 所以两种模式都会复现。锁住：一旦检测到用户向上滚动就立刻停跟，即便仍在 150px 内；
    // 用户自己滚回底部后再恢复跟随。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: {
          messages: [
            message('agent_response', 'assistant', 'a', {}, 'm-1'),
            message('agent_response', 'assistant', 'b', {}, 'm-2'),
            message('agent_response', 'assistant', 'c', {}, 'm-3'),
          ],
        },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-message-id]', 400, 300) // scrollHeight 1200 / clientHeight 300
      const list = wrapper.find('[data-testid="message-list"]')

      // 先落到最底部并让 handleScroll 记住「上次观察位置 = 900」（底部）。
      setScrollTop(wrapper, 900)
      await list.trigger('scroll')
      await flushPromises()

      // 用户往上滚一点点：仍在 150px 内（1200 - 850 - 300 = 50 < 150），但方向是远离底部。
      setScrollTop(wrapper, 850)
      await list.trigger('scroll')
      await flushPromises()

      // 流式内容更新（行数不变、正文变长）：绝不能把视口拽回底部。
      await wrapper.setProps({
        messages: [
          message('agent_response', 'assistant', 'a + more', {}, 'm-1'),
          message('agent_response', 'assistant', 'b', {}, 'm-2'),
          message('agent_response', 'assistant', 'c', {}, 'm-3'),
        ],
      })
      await flushPromises()
      vi.advanceTimersByTime(60)
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(850)

      // 用户自己滚回底部后恢复跟随。
      setScrollTop(wrapper, 900)
      await list.trigger('scroll')
      await flushPromises()
      await wrapper.setProps({
        messages: [
          message('agent_response', 'assistant', 'a + more + more', {}, 'm-1'),
          message('agent_response', 'assistant', 'b', {}, 'm-2'),
          message('agent_response', 'assistant', 'c', {}, 'm-3'),
        ],
      })
      await flushPromises()
      vi.advanceTimersByTime(60)
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(1200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops following height growth once the user scrolls up during streaming (thinking / tool rows)', async () => {
    // 同上，但走 ResizeObserver 路径：思考区展开 / 工具行冒出会顶高卡片却不改
    // contentSignature，以前照样会在 150px 内把用户拽回底部。
    class FakeResizeObserver {
      static instances: FakeResizeObserver[] = []
      cb: () => void
      targets: Element[] = []
      constructor(cb: () => void) {
        this.cb = cb
        FakeResizeObserver.instances.push(this)
      }
      observe(target: Element): void {
        this.targets.push(target)
      }
      disconnect(): void {
        this.targets = []
      }
      fire(): void {
        this.cb()
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    try {
      const wrapper = mount(MessageList, {
        props: {
          messages: [
            message('agent_response', 'assistant', 'a', {}, 'm-1'),
            message('agent_response', 'assistant', 'b', {}, 'm-2'),
            message('agent_response', 'assistant', 'c', {}, 'm-3'),
          ],
        },
      })
      await flushPromises()

      const height = { value: 1200 }
      const el = wrapper.find('[data-testid="message-list"]').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height.value })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTops.get(el) ?? 0,
        set: (value: number) => {
          scrollTops.set(el, value)
        },
      })
      const list = wrapper.find('[data-testid="message-list"]')

      // 落在底部并记住位置。
      setScrollTop(wrapper, 900)
      await list.trigger('scroll')
      await flushPromises()

      // 用户往上滚一点（仍在 150px 内）→ 立刻停跟。
      setScrollTop(wrapper, 850)
      await list.trigger('scroll')
      await flushPromises()

      // 思考区 / 工具行把卡片顶高 68px（1268 - 850 - 300 = 118 < 150，仍在阈值内）：
      // 旧逻辑会 jumpToBottom，新逻辑因 userScrolledAway 而不动手。
      height.value = 1268
      FakeResizeObserver.instances.at(-1)!.fire()
      expect(scrollTopOf(wrapper)).toBe(850)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('emits loadMore once when scrolled to the top', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')], hasMore: true },
      })
      await flushPromises() // let the mount-time scroll-to-bottom settle first
      installScrollStubs(wrapper)
      setScrollTop(wrapper, 0)

      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      vi.advanceTimersByTime(250)
      expect(wrapper.emitted('loadMore')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the viewport anchored when an older page is prepended (detail mode)', async () => {
    // 回归：更早的一页插到列表最前面后 scrollTop 必须补上新增高度，否则屏幕上看到的
    // 内容会整体「往上跳」—— 用户报的「上拉加载更多后很跳跃」。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')], hasMore: true },
      })
      await flushPromises()
      installScrollStubs(wrapper) // 每条消息 400px
      setScrollTop(wrapper, 0)

      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      vi.advanceTimersByTime(250)
      expect(wrapper.emitted('loadMore')).toHaveLength(1)

      // 请求在途（列表上方切到「加载中...」），随后更早的一页被插到最前面。
      await wrapper.setProps({ loadingMore: true })
      await wrapper.setProps({
        messages: [
          message('agent_response', 'assistant', 'older-2', {}, 'm-01'),
          message('agent_response', 'assistant', 'older-1', {}, 'm-0'),
          message('agent_response', 'assistant', 'x', {}, 'm-1'),
        ],
      })
      await flushPromises()
      // 插入前高度 400 / scrollTop 0；插入 2 条后高度 1200 → scrollTop 应补上 800。
      expect(scrollTopOf(wrapper)).toBe(800)
      // 「视口底部到内容底部的距离」不变 ⇒ 原先看到的那条消息停在原处。
      expect(scrollHeightOf(wrapper) - scrollTopOf(wrapper)).toBe(400)

      // 翻页收尾（header 从「加载中...」回到按钮）不改变锚定结果。
      await wrapper.setProps({ loadingMore: false })
      await flushPromises()
      expect(scrollTopOf(wrapper)).toBe(800)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the viewport anchored when an older page is prepended (concise mode)', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: {
          displayMode: 'concise',
          messages: [],
          turns: [turn({ turnId: 't-2', sequenceNumber: 2, createdAt: '2025-01-01T00:00:02Z' })],
          hasMore: true,
        },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-turn-id]')
      setScrollTop(wrapper, 0)

      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      vi.advanceTimersByTime(250)
      expect(wrapper.emitted('loadMore')).toHaveLength(1)

      await wrapper.setProps({ loadingMore: true })
      await wrapper.setProps({
        turns: [
          turn({ turnId: 't-1', sequenceNumber: 1, createdAt: '2025-01-01T00:00:01Z' }),
          turn({ turnId: 't-2', sequenceNumber: 2, createdAt: '2025-01-01T00:00:02Z' }),
        ],
      })
      await flushPromises()
      expect(scrollTopOf(wrapper)).toBe(400)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not shift the viewport for a live append that lands while a page is loading', async () => {
    // 翻页在途时尾部追加一条流式消息（首条节点没变）不能被当成「头部插入」补偿，
    // 否则视口会莫名往下窜一段。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')], hasMore: true },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-message-id]', 400, 300)
      setScrollTop(wrapper, 0)

      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      vi.advanceTimersByTime(250)
      expect(wrapper.emitted('loadMore')).toHaveLength(1)

      await wrapper.setProps({ loadingMore: true })
      await wrapper.setProps({
        messages: [
          message('agent_response', 'assistant', 'x', {}, 'm-1'),
          message('tool_call', 'assistant', 'live', {}, 'm-2'),
        ],
      })
      await flushPromises()

      expect(scrollTopOf(wrapper)).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('still auto-scrolls to the bottom when a later append follows a page with no new rows', async () => {
    // 翻页可能一行都没带回来（整页都被过滤掉）：不能把「翻页在途」标记留到下一次普通
    // 追加，否则新消息不再跟到底部。
    vi.useFakeTimers()
    try {
      const wrapper = mount(MessageList, {
        props: { messages: [message('agent_response', 'assistant', 'x', {}, 'm-1')], hasMore: true },
      })
      await flushPromises()
      installScrollStubs(wrapper, '[data-message-id]', 400, 300)
      setScrollTop(wrapper, 0)

      await wrapper.find('[data-testid="message-list"]').trigger('scroll')
      vi.advanceTimersByTime(250)
      expect(wrapper.emitted('loadMore')).toHaveLength(1)

      await wrapper.setProps({ loadingMore: true })
      await wrapper.setProps({ loadingMore: false }) // 空页：行数不变
      await flushPromises()

      // 用户滚回底部后来了一条新消息 → 仍然跟到底部。
      setScrollTop(wrapper, 500)
      await wrapper.setProps({
        messages: [
          message('agent_response', 'assistant', 'x', {}, 'm-1'),
          message('agent_response', 'assistant', 'y', {}, 'm-2'),
        ],
      })
      await flushPromises()
      expect(scrollTopOf(wrapper)).toBe(scrollHeightOf(wrapper))
    } finally {
      vi.useRealTimers()
    }
  })
})
