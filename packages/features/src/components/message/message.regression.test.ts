import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { Message, MessageType, MessageRole } from '@broca/protocol'
import MessageList from './MessageList.vue'
import TurnCard from './TurnCard.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'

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
      totalModified: 0,
      filesAdded: [],
      filesDeleted: [],
      filesModified: [],
    },
    errorMessage: null,
    errorSeverity: null,
    recoveryHint: null,
    userFiles: null,
    ...overrides,
  }
}

/**
 * Regression tests for the `frontend-refactor` chat-page rollback vs `main`.
 * Pure component tests (no platform / config / DB) so they stay isolated from the
 * real user-home config directory and any live backend.
 */
describe('chat message list regressions (vs main)', () => {
  it('detail mode renders messages only and never re-renders a turn as a card (no double-render)', () => {
    // A turn whose final response mirrors an agent message used to be shown BOTH as a
    // TurnCard and as its individual messages in detail mode (jumbled/duplicated chat).
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'detail',
        messages: [message('user_message', 'user', 'hello'), message('agent_response', 'assistant', 'done')],
        turns: [turn({ finalResponse: 'done' })],
      },
    })
    // The agent message renders once; the turn must NOT also appear as a card.
    expect(wrapper.findAll('.broca-message__body')).toHaveLength(1)
    expect(wrapper.find('[data-turn-id]').exists()).toBe(false)
    expect(wrapper.find('.broca-turn-card').exists()).toBe(false)
  })

  it('concise mode renders turns as cards (the mode toggle still works)', () => {
    const wrapper = mount(MessageList, {
      props: {
        displayMode: 'concise',
        messages: [message('user_message', 'user', 'hello'), message('agent_response', 'assistant', 'done')],
        turns: [turn({ finalResponse: 'done' })],
      },
    })
    expect(wrapper.find('[data-turn-id]').exists()).toBe(true)
    // Concise mode surfaces the turn's final response, not the flat message list.
    expect(wrapper.find('[data-testid="turn-final"]').exists()).toBe(true)
  })

  it('does not show a stray "Load more" on an empty session but keeps the pagination boundary when more exists', () => {
    // Empty + nothing more to load: no header at all (previously a stray "Load more"
    // appeared because hasMoreHistory defaults to true before the first load settles).
    const empty = mount(MessageList, { props: { messages: [], hasMore: false } })
    expect(empty.find('[data-testid="list-header"]').exists()).toBe(false)
    expect(empty.find('[data-testid="load-more"]').exists()).toBe(false)
    expect(empty.find('[data-testid="message-list-empty"]').exists()).toBe(true)

    // Empty + hasMore: the pagination boundary is still exposed (infinite scroll works).
    const withMore = mount(MessageList, { props: { messages: [], hasMore: true } })
    expect(withMore.find('[data-testid="list-header"]').exists()).toBe(true)
    expect(withMore.find('[data-testid="load-more"]').exists()).toBe(true)
  })

  it('turn header keeps a visible agent name even when the backend omits it', () => {
    // WS 增量 turn 没有 agent_name 时，名字曾被压成空串，header 只剩状态/时间。
    const fallback = mount(TurnCard, { props: { turn: turn({ agentName: '' }) } })
    expect(fallback.find('.broca-turn-card__agent-name').text()).toBe('Assistant')
    expect(fallback.find('.broca-turn-card__agent-name').attributes('title')).toBe('Assistant')

    const named = mount(TurnCard, { props: { turn: turn({ agentName: 'Broca' }) } })
    expect(named.find('.broca-turn-card__agent-name').text()).toBe('Broca')
  })

  /**
   * 目标文件路径属于「这一次调用」，不属于「执行摘要」。
   *
   * 症状：运行中时路径被塞进摘要（📂 文件 行），与步骤/工具计数这些**累计值**混在
   * 一起，摘要一折叠路径就跟着消失；而真正的实时区（当前调用）只剩一个工具名。
   * 现在路径挂在「当前调用」行尾，摘要里不再有 📂 文件 行。
   */
  it('当前调用的文件路径显示在「当前调用」行，而不是执行摘要里', () => {
    const path = '/Users/me/repo/packages/features/src/components/message/TurnCard.vue'
    const running = mount(TurnCard, {
      props: {
        turn: turn({
          status: 'active',
          currentTool: 'read_file',
          currentFilePath: path,
          totalSteps: 3,
          toolCallStats: [{ toolName: 'read_file', count: 1 }],
        }),
      },
    })

    const call = running.find('.broca-turn-card__tool-call')
    expect(call.exists()).toBe(true)
    expect(call.find('.broca-turn-card__tool-name').text()).toBe('read_file')
    const file = call.find('[data-testid="turn-current-file"]')
    expect(file.text()).toBe(path)
    // 长绝对路径换行而不是撑宽卡片（移动端横向滚动条的教训）。
    expect(file.attributes('title')).toBe(path)

    // 摘要仍然渲染（步骤/工具计数），但只剩统计：不得再出现 📂 文件 行。
    const summary = running.find('.broca-turn-card__summary')
    expect(summary.exists()).toBe(true)
    expect(summary.text()).not.toContain('📂 文件')
    expect(summary.text()).not.toContain(path)
    expect(running.find('.broca-turn-card__file-path').exists()).toBe(false)
  })

  it('当前调用换成非文件工具时不再展示上一次的路径（不串味）', () => {
    const stale = mount(TurnCard, {
      props: { turn: turn({ status: 'active', currentTool: 'bash', currentFilePath: '/repo/a.ts' }) },
    })
    expect(stale.find('.broca-turn-card__tool-call').find('.broca-turn-card__tool-name').text()).toBe('bash')
    expect(stale.find('[data-testid="turn-current-file"]').exists()).toBe(false)
  })

  it('已完成的轮次没有「当前调用」区，路径也不会漏回摘要', () => {
    const done = mount(TurnCard, {
      props: { turn: turn({ status: 'completed', currentTool: 'edit_file', currentFilePath: '/repo/a.ts' }) },
    })
    expect(done.find('.broca-turn-card__tool-call').exists()).toBe(false)
    expect(done.text()).not.toContain('/repo/a.ts')
  })

  it('mobile: compact card spacing + two-row header keep the agent name readable', () => {
    const base = process.cwd().endsWith('packages/features')
      ? process.cwd()
      : resolve(process.cwd(), 'packages/features')
    const cardSource = readFileSync(resolve(base, 'src/components/message/TurnCard.vue'), 'utf8')
    const listSource = readFileSync(resolve(base, 'src/components/message/MessageList.vue'), 'utf8')
    const shellSource = readFileSync(resolve(base, 'src/screens/ChatWorkspace.vue'), 'utf8')
    const cardMobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(cardSource)?.[1] ?? ''
    const listMobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(listSource)?.[1] ?? ''
    const shellMobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(shellSource)?.[1] ?? ''

    // 名字本身必须允许收缩（ellipsis），而不是溢出被右侧时间块覆盖。
    expect(cardSource).toMatch(/\.broca-turn-card__agent-name\s*\{[^}]*min-width:\s*0/)
    // 窄屏 header 改成单列两行：名字独占首行，状态/时间换行。
    expect(cardMobile).toMatch(/\.broca-turn-card__head\s*\{[^}]*display:\s*grid/)
    expect(cardMobile).toMatch(/\.broca-turn-card__meta-right\s*\{[^}]*justify-content:\s*flex-start/)
    // 左右 padding/margin 收紧（shell + main + list + card 层层叠加曾吃掉约 46px/侧）。
    expect(cardMobile).toMatch(/\.broca-turn-card\s*\{[^}]*padding:\s*8px 10px/)
    expect(cardMobile).toMatch(/\.broca-turn-card:not\(\.broca-turn-card--consecutive\)\s*\{[^}]*margin-top:\s*8px/)
    expect(listMobile).toMatch(/\.broca-message-list\s*\{[^}]*padding:\s*8px 6px/)
    expect(shellMobile).toMatch(/\.broca-chat-workspace__main\s*\{[^}]*padding:\s*4px/)
    // 变更文件列表：长路径换行 + 取消全局 button 的 44px 触摸高度（虚线横条 bug）。
    expect(cardMobile).toMatch(/\.broca-turn-card__cf-file-link\s*\{[^}]*min-height:\s*0/)
    expect(cardMobile).toMatch(/\.broca-turn-card__cf-file-link\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(cardMobile).toMatch(/\.broca-turn-card__changed-files-summary\s*\{[^}]*min-height:\s*0/)
  })
})
