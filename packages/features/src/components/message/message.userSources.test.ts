// TurnCard user-message attribution: human-authored input and agent-authored input are
// rendered in separate panes, and every long message folds independently.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import TurnCard from './TurnCard.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import { agentMessageSource, isSystemSource } from './messageModel.ts'

function turn(overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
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
    lastMessageId: null,
    changedFiles: null,
    errorMessage: null,
    errorSeverity: null,
    recoveryHint: null,
    userFiles: null,
    ...overrides,
  }
}

describe('TurnCard user message attribution', () => {
  it('renders human and agent messages in separate panes', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessage: 'human hi',
          userMessages: ['human hi', '[Request from scout]: ping'],
          userMessageFromAgent: [false, true],
        }),
      },
    })

    const panes = wrapper.findAll('.broca-turn-card__user-pane')
    expect(panes).toHaveLength(2)
    expect(panes[0]!.classes()).not.toContain('broca-turn-card__user-pane--agent')
    expect(panes[0]!.text()).toContain('human hi')
    expect(panes[0]!.text()).not.toContain('ping')
    expect(panes[1]!.classes()).toContain('broca-turn-card__user-pane--agent')
    expect(panes[1]!.text()).toContain('来自 Agent · scout')
    expect(panes[1]!.text()).toContain('[Request from scout]: ping')
  })

  it('labels delegate messages with their source agent', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({ userMessages: ['[Delegate task t-9 from reviewer]: check'], userMessageFromAgent: [true] }),
      },
    })
    expect(wrapper.find('.broca-turn-card__user-pane--agent').text()).toContain('来自 Agent · reviewer')
    expect(wrapper.findAll('.broca-turn-card__user-pane')).toHaveLength(1)
  })

  it('labels background-job notifications as process_manager, not "来自 Agent"', () => {
    // 回归：后台命令完成通知由 process_manager 投递（sender 不是任何 Agent），
    // 曾被误标成「来自 Agent」。
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessages: ['[Notify from process_manager]: [Background job finished] job_id: job-1\nexit_code: 0'],
          userMessageFromAgent: [true],
        }),
      },
    })
    const label = wrapper.find('.broca-turn-card__agent-label')
    expect(label.text()).toBe('来自 process_manager')
    expect(label.text()).not.toContain('来自 Agent')
  })

  it('labels scheduler reminders as scheduler, not "来自 Agent"', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessages: ['[Notify from scheduler]: Reminder: check CI'],
          userMessageFromAgent: [true],
        }),
      },
    })
    expect(wrapper.find('.broca-turn-card__agent-label').text()).toBe('来自 scheduler')
  })

  it('keeps "来自 Agent" for agent notifications from real agents', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessages: ['[Notify from scout]: results are ready'],
          userMessageFromAgent: [true],
        }),
      },
    })
    expect(wrapper.find('.broca-turn-card__agent-label').text()).toBe('来自 Agent · scout')
  })

  it('keeps agent-only turns free of the human pane', () => {
    const wrapper = mount(TurnCard, {
      props: { turn: turn({ userMessages: ['[Request from scout]: ping'], userMessageFromAgent: [true] }) },
    })
    expect(wrapper.find('.broca-turn-card__user-pane--agent').exists()).toBe(true)
    expect(wrapper.findAll('.broca-turn-card__user-pane:not(.broca-turn-card__user-pane--agent)')).toHaveLength(0)
  })

  it('treats messages without source flags as human-authored (legacy payload)', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessages: ['one', '[Request from scout]: two'],
          userMessageFromAgent: [],
        }),
      },
    })
    expect(wrapper.find('.broca-turn-card__user-pane--agent').exists()).toBe(false)
    expect(wrapper.text()).toContain('one')
    expect(wrapper.text()).toContain('[Request from scout]: two')
  })

  it('hides process_manager completion notices when the turn already has other messages', () => {
    // 回归：本轮已经有真人输入 / Agent 消息时，后台命令完成通知属于噪音，不再展示
    // （各端同一规则，见 protocol `getDisplayUserMessageEntries`）。
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessage: 'human hi',
          userMessages: [
            'human hi',
            '[Notify from process_manager]: [Background job finished] job_id: job-1',
            '[Request from scout]: ping',
          ],
          userMessageFromAgent: [false, true, true],
        }),
      },
    })

    const agentPane = wrapper.find('.broca-turn-card__user-pane--agent')
    expect(agentPane.text()).toContain('[Request from scout]: ping')
    expect(agentPane.text()).not.toContain('process_manager')
    expect(wrapper.text()).not.toContain('[Background job finished]')
    // 来源标记不能因为过滤而错位：agent pane 里只剩 scout
    expect(agentPane.find('.broca-turn-card__agent-label').text()).toBe('来自 Agent · scout')
  })

  it('still shows a process_manager notice when it is the only message in the turn', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userMessages: ['[Notify from process_manager]: [Background job finished] job_id: job-2'],
          userMessageFromAgent: [true],
        }),
      },
    })
    expect(wrapper.find('.broca-turn-card__agent-label').text()).toBe('来自 process_manager')
    expect(wrapper.text()).toContain('[Background job finished]')
  })

  it('folds every long user message independently', async () => {
    const first = `first-${'a'.repeat(400)}`
    const second = `second-${'b'.repeat(400)}`
    const wrapper = mount(TurnCard, {
      props: { turn: turn({ userMessages: [first, second], userMessageFromAgent: [false, false] }) },
    })

    const texts = wrapper.findAll('.broca-turn-card__user-text')
    expect(texts).toHaveLength(2)
    expect(texts[0]!.classes()).toContain('broca-turn-card__user-text--clamped')
    expect(texts[1]!.classes()).toContain('broca-turn-card__user-text--clamped')

    const toggles = wrapper.findAll('[data-testid="expand-turn-user"]')
    expect(toggles).toHaveLength(2)
    await toggles[0]!.trigger('click')

    expect(wrapper.findAll('.broca-turn-card__user-text')[0]!.classes()).not.toContain(
      'broca-turn-card__user-text--clamped',
    )
    expect(wrapper.findAll('.broca-turn-card__user-text')[1]!.classes()).toContain(
      'broca-turn-card__user-text--clamped',
    )
    expect(wrapper.findAll('[data-testid="expand-turn-user"]')[0]!.text()).toContain('收起')
  })

  it('folds long agent messages with their own toggle', async () => {
    const longAgent = `[Request from scout]: ${'c'.repeat(400)}`
    const wrapper = mount(TurnCard, {
      props: { turn: turn({ userMessages: [longAgent], userMessageFromAgent: [true] }) },
    })

    expect(wrapper.find('[data-testid="expand-turn-user"]').exists()).toBe(false)
    const toggle = wrapper.find('[data-testid="expand-turn-agent-user"]')
    expect(toggle.exists()).toBe(true)
    expect(wrapper.find('.broca-turn-card__user-text').classes()).toContain('broca-turn-card__user-text--clamped')
    await toggle.trigger('click')
    expect(wrapper.find('.broca-turn-card__user-text').classes()).not.toContain('broca-turn-card__user-text--clamped')
  })
})

describe('agentMessageSource', () => {
  it('extracts the source agent from request / delegate prefixes', () => {
    expect(agentMessageSource('[Request from scout]: ping')).toBe('scout')
    expect(agentMessageSource('[Delegate task t-9 from reviewer]: check')).toBe('reviewer')
    expect(agentMessageSource('  [Request from @alice]: hi')).toBe('@alice')
  })

  it('extracts the source from notify prefixes (system + agent notifications)', () => {
    expect(agentMessageSource('[Notify from process_manager]: [Background job finished] job_id: j-1')).toBe(
      'process_manager',
    )
    expect(agentMessageSource('[Notify from scout]: done')).toBe('scout')
  })

  it('returns null when there is no routing prefix', () => {
    expect(agentMessageSource('plain human text')).toBeNull()
    expect(agentMessageSource('[Untagged] text')).toBeNull()
  })
})

describe('isSystemSource', () => {
  it('recognizes system components that ride the AGENT_NOTIFY channel', () => {
    expect(isSystemSource('process_manager')).toBe(true)
    expect(isSystemSource('scheduler')).toBe(true)
  })

  it('treats agent names and missing sources as non-system', () => {
    expect(isSystemSource('scout')).toBe(false)
    expect(isSystemSource(null)).toBe(false)
    expect(isSystemSource(undefined)).toBe(false)
    expect(isSystemSource('')).toBe(false)
  })
})
