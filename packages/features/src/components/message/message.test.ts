import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { Message, MessageType, MessageRole } from '@broca/protocol'
import MessageList from './MessageList.vue'
import MessageItem from './MessageItem.vue'
import TurnCard from './TurnCard.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import { messageKind, renderSafeMarkdown } from './messageModel.ts'

function message(type: MessageType, role: MessageRole, content: string, id: string = type): Message {
  return { message_id: id, message_type: type, role, timestamp: '2025-01-01T00:00:00Z', data: { content } }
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
    lastMessageId: null,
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
    ...overrides,
  }
}

describe('shared message chain (C02)', () => {
  it('classifies and renders the five message families', () => {
    const messages = [
      message('user_message', 'user', 'question'),
      message('agent_response', 'assistant', 'answer'),
      message('tool_call', 'tool', '', 'tool'),
      message('system_message', 'system', 'notice'),
      message('agent_error', 'assistant', 'failed'),
    ]
    expect(messages.map(messageKind)).toEqual(['user', 'agent', 'tool', 'system', 'error'])
    const wrapper = mount(MessageList, { props: { messages } })
    expect(wrapper.findAll('[data-message-kind]').map((node) => node.attributes('data-message-kind'))).toEqual([
      'user',
      'agent',
      'tool',
      'system',
      'error',
    ])
    expect(wrapper.find('[data-testid="tool-call"]').exists()).toBe(true)
  })

  // Regression: 详细模式下每条消息都要有自己的卡片边界（左侧 4px 色条 + 描边），
  // 边界靠 kind 修饰类生效；类名漂移会让相邻消息又糊成一片。
  it('gives every detail-mode row its kind modifier class (message boundary)', () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          message('user_message', 'user', 'question'),
          message('agent_response', 'assistant', 'answer'),
          message('tool_call', 'tool', '', 'tool'),
          message('system_message', 'system', 'notice'),
          message('agent_error', 'assistant', 'failed'),
        ],
      },
    })
    const modifiers = wrapper
      .findAll('[data-message-kind]')
      .map((node) => node.classes().filter((name) => name.startsWith('broca-message--')))
    expect(modifiers).toEqual([
      ['broca-message--user'],
      ['broca-message--agent'],
      ['broca-message--tool'],
      ['broca-message--system'],
      ['broca-message--error'],
    ])
  })

  it('escapes raw HTML before v-html', () => {
    const raw = '<img src=x onerror="alert(1)"><script>alert(2)</script>'
    const html = renderSafeMarkdown(raw)
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('<script')
    const wrapper = mount(MessageItem, { props: { message: message('user_message', 'user', raw) } })
    // User messages render as plain text (text interpolation), so raw HTML is
    // escaped and never materialises as an executable element.
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('renders GFM lists, links and tables through the shared safe renderer', () => {
    const html = renderSafeMarkdown(
      '- one\n- two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[docs](https://example.test)',
    )
    expect(html).toContain('<ul>')
    expect(html).toContain('<table>')
    expect(html).toContain('href="https://example.test"')
    expect(html).not.toContain('<script')
  })

  it('keeps mode switching in the workspace header (no per-card toggle) and the diff slot overridable', async () => {
    const wrapper = mount(TurnCard, {
      props: { turn: turn() },
      slots: { 'diff-viewer': '<div data-testid="custom-diff">custom</div>' },
    })
    // Main has one mode toggle in the header; the card itself never repeats it.
    expect(wrapper.find('[data-testid="toggle-display"]').exists()).toBe(false)
    // Steps stay in the execution summary.
    expect(wrapper.text()).toContain('2')
    await wrapper.find('[data-testid="toggle-diff-files"]').trigger('click')
    expect(wrapper.find('[data-testid="custom-diff"]').text()).toBe('custom')
    expect(wrapper.find('[data-turn-status="completed"]').exists()).toBe(true)
  })

  it('renders the default grouped change list when no diff slot is given', async () => {
    const wrapper = mount(TurnCard, { props: { turn: turn() } })
    await wrapper.find('[data-testid="toggle-diff-files"]').trigger('click')
    const links = wrapper.findAll('[data-testid="open-diff-file"]')
    expect(links.map((link) => link.text())).toEqual(['src/a.ts'])
  })

  it('clamps long user messages and allows expansion', async () => {
    const long = 'x'.repeat(1000)
    const wrapper = mount(MessageItem, { props: { message: message('user_message', 'user', long), maxUserChars: 120 } })
    // The full text stays in the DOM (markdown/line structure intact) and only the
    // visual clamp hides it, matching main's `.user-msg-collapsed`.
    expect(wrapper.find('.broca-message__user-text').text()).toHaveLength(1000)
    expect(wrapper.find('.broca-message__user-text').classes()).toContain('broca-message__user-text--clamped')
    await wrapper.find('[data-testid="expand-message"]').trigger('click')
    expect(wrapper.find('.broca-message__user-text').classes()).not.toContain('broca-message__user-text--clamped')
  })

  it('forwards tool-specific slots', () => {
    const tool = message('tool_call', 'tool', '', 'tool-1')
    tool.data.tool_name = 'read_file'
    const wrapper = mount(MessageItem, {
      props: { message: tool },
      slots: { 'tool-read_file': '<span data-testid="tool-slot">custom tool</span>' },
    })
    expect(wrapper.find('[data-testid="tool-slot"]').exists()).toBe(true)
  })
})
