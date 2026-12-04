import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { mount } from '@vue/test-utils'
import type { Message, MessageType, MessageRole } from '@broca/protocol'
import MessageList from './MessageList.vue'
import MessageItem from './MessageItem.vue'
import TurnCard from './TurnCard.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import { DEFAULT_TOOL_DISPLAY, askUser, buildLineDiff, messageText } from './messageModel.ts'

function message(type: MessageType, role: MessageRole, content: string, id: string = type): Message {
  return { message_id: id, message_type: type, role, timestamp: '2025-01-01T00:00:00Z', data: { content } }
}

function tool(name: string, data: Record<string, unknown> = {}): Message {
  return {
    message_id: `tool-${name}`,
    message_type: 'tool_call',
    role: 'tool',
    timestamp: '2025-01-01T00:00:00Z',
    data: { tool_name: name, ...data },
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

const GFM = '- one\n- two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[docs](https://example.test)'

describe('Task 4.3a: message chain capabilities', () => {
  describe('action menu', () => {
    it('renders a toggle menu with host-provided actions and forwards the action event', async () => {
      const msg = message('user_message', 'user', 'undo me')
      const wrapper = mount(MessageItem, {
        props: {
          message: msg,
          actions: [
            { id: 'undo', label: 'Undo' },
            { id: 'retry', label: 'Retry', disabled: true },
          ],
          actionsMode: 'menu',
        },
      })
      expect(wrapper.find('[data-testid="message-action-list"]').exists()).toBe(false)
      await wrapper.find('[data-testid="message-action-menu"]').trigger('click')
      expect(wrapper.find('[data-testid="message-action-list"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="message-action-retry"]').attributes('disabled')).toBeDefined()
      await wrapper.find('[data-testid="message-action-undo"]').trigger('click')
      expect(wrapper.emitted('action')).toEqual([[msg, 'undo']])
      expect(wrapper.find('[data-testid="message-action-list"]').exists()).toBe(false)
    })

    it('keeps the legacy inline copy action when showActions is set', async () => {
      const msg = message('agent_response', 'assistant', 'copy me')
      const wrapper = mount(MessageItem, { props: { message: msg, showActions: true } })
      await wrapper.find('[data-testid="message-action-copy"]').trigger('click')
      expect(wrapper.emitted('action')).toEqual([[msg, 'copy']])
    })

    it('lets a host replace the menu and exposes the action scope', () => {
      const msg = message('user_message', 'user', 'host action')
      let scope: { kind: string; hovered: boolean; actions: readonly unknown[] } | undefined
      const wrapper = mount(MessageItem, {
        props: { message: msg, actions: [{ id: 'host', label: 'Host' }] },
        slots: {
          'message-actions': (slotScope) => {
            scope = slotScope
            return h('button', { 'data-testid': 'host-menu' }, `${slotScope.kind}:${slotScope.hovered}`)
          },
        },
      })
      expect(wrapper.find('[data-testid="host-menu"]').text()).toBe('user:false')
      expect(scope!.kind).toBe('user')
      expect(scope!.actions).toHaveLength(1)
      expect(typeof scope!.hovered).toBe('boolean')
    })
  })

  describe('long message folding', () => {
    it('renders long agent markdown in full (main never folds agent answers)', () => {
      const text = Array.from({ length: 8 }, (_, index) => `line ${index}`).join('\n')
      const msg = message('agent_response', 'assistant', text)
      const wrapper = mount(MessageItem, { props: { message: msg } })
      const body = wrapper.find('.broca-message__body')
      expect(body.text()).toContain('line 7')
      expect(body.classes()).not.toContain('broca-message__body--clamped')
      expect(wrapper.find('[data-testid="expand-message"]').exists()).toBe(false)
    })

    it('folds long user text and long final responses in TurnCard', async () => {
      const longUser = 'u'.repeat(320)
      const longResponse = Array.from({ length: 30 }, (_, index) => `answer ${index}`).join('\n')
      const wrapper = mount(TurnCard, {
        props: { turn: turn({ userMessage: longUser, userMessages: [longUser], finalResponse: longResponse }) },
      })
      expect(wrapper.find('.broca-turn-card__user-text').classes()).toContain('broca-turn-card__user-text--clamped')
      expect(wrapper.find('[data-testid="turn-final"]').classes()).toContain('broca-turn-card__final--clamped')
      await wrapper.find('[data-testid="expand-turn-user"]').trigger('click')
      expect(wrapper.find('.broca-turn-card__user-text').classes()).not.toContain('broca-turn-card__user-text--clamped')
      await wrapper.find('[data-testid="expand-response"]').trigger('click')
      expect(wrapper.find('[data-testid="turn-final"]').classes()).not.toContain('broca-turn-card__final--clamped')
      expect(wrapper.find('[data-testid="turn-final"]').text()).toContain('answer 29')
    })

    it('folds reasoning content behind a toggle', async () => {
      const wrapper = mount(TurnCard, { props: { turn: turn({ reasoningContent: 'hidden chain' }) } })
      expect(wrapper.text()).not.toContain('hidden chain')
      await wrapper.find('[data-testid="toggle-reasoning"]').trigger('click')
      expect(wrapper.text()).toContain('hidden chain')
    })
  })

  describe('diff expansion', () => {
    it('renders a bounded inline tool diff and lets a host replace it', async () => {
      const oldText = Array.from({ length: 12 }, (_, i) => `old ${i}`).join('\n')
      const newText = Array.from({ length: 12 }, (_, i) => `new ${i}`).join('\n')
      const msg = tool('edit_file', {
        arguments: JSON.stringify({ path: 'src/a.ts', old_text: oldText, new_text: newText }),
      })
      const wrapper = mount(MessageItem, { props: { message: msg, diffPreviewLines: 5 } })
      expect(wrapper.find('[data-testid="tool-path"]').text()).toBe('src/a.ts')
      expect(wrapper.find('[data-testid="tool-diff"]').exists()).toBe(true)
      expect(wrapper.findAll('.broca-message__diff-line')).toHaveLength(0)
      await wrapper.find('[data-testid="toggle-tool-diff"]').trigger('click')
      expect(wrapper.findAll('.broca-message__diff-line')).toHaveLength(5)
      expect(wrapper.find('.broca-message__diff-line--removed').exists()).toBe(true)
      await wrapper.find('[data-testid="expand-tool-diff"]').trigger('click')
      expect(wrapper.findAll('.broca-message__diff-line').length).toBeGreaterThan(5)

      const hosted = mount(MessageItem, {
        props: { message: msg },
        slots: { 'diff-viewer': '<div data-testid="host-diff-viewer">host diff</div>' },
      })
      expect(hosted.find('[data-testid="toggle-tool-diff"]').exists()).toBe(false)
      expect(hosted.find('[data-testid="host-diff-viewer"]').text()).toBe('host diff')
    })

    it('builds a line diff without platform dependencies', () => {
      expect(buildLineDiff('a\nb\nc', 'a\nB\nc')).toEqual([
        { type: 'unchanged', content: 'a' },
        { type: 'removed', content: 'b' },
        { type: 'added', content: 'B' },
        { type: 'unchanged', content: 'c' },
      ])
    })

    it('expands the single grouped changed-file list and emits openDiff', async () => {
      const files = Array.from({ length: 8 }, (_, i) => `src/f${i}.ts`)
      const wrapper = mount(TurnCard, {
        props: {
          turn: turn({
            changedFiles: {
              totalAdded: 0,
              totalDeleted: 0,
              totalModified: 8,
              filesAdded: [],
              filesDeleted: [],
              filesModified: files,
            },
          }),
        },
      })
      // One expansion state: the counts row toggles the grouped list (no second diff toggle).
      expect(wrapper.findAll('[data-testid="open-diff-file"]')).toHaveLength(0)
      await wrapper.find('[data-testid="toggle-diff-files"]').trigger('click')
      expect(wrapper.findAll('[data-testid="open-diff-file"]')).toHaveLength(8)
      await wrapper.findAll('[data-testid="open-diff-file"]')[0].trigger('click')
      expect(wrapper.emitted('openDiff')).toEqual([['turn-1', 'src/f0.ts']])
    })

    it('keeps the diff-viewer slot contract for hosts', async () => {
      let scope: { expanded: boolean; toggle: () => void; openDiff: (path: string) => void } | undefined
      const wrapper = mount(TurnCard, {
        props: {
          turn: turn({
            changedFiles: {
              totalAdded: 0,
              totalDeleted: 0,
              totalModified: 3,
              filesAdded: [],
              filesDeleted: [],
              filesModified: ['a', 'b', 'c'],
            },
          }),
        },
        slots: {
          'diff-viewer': (slotScope) => {
            scope = slotScope
            return h('div', { 'data-testid': 'host-turn-diff' }, 'host')
          },
        },
      })
      expect(wrapper.find('[data-testid="host-turn-diff"]').exists()).toBe(false)
      await wrapper.find('[data-testid="toggle-diff-files"]').trigger('click')
      expect(wrapper.find('[data-testid="host-turn-diff"]').text()).toBe('host')
      expect(scope!.expanded).toBe(true)
      expect(typeof scope!.openDiff).toBe('function')
    })
  })

  describe('tool call display', () => {
    it('shows status via the header icon only, plus path and collapsible parameters/result', async () => {
      const msg = tool('shell', { arguments: JSON.stringify({ command: 'ls -la' }), result: 'ok' })
      const wrapper = mount(MessageItem, { props: { message: msg } })
      // 状态只由图标表达（🔧✅ 已成功），不再有重复的文字状态。
      expect(wrapper.find('[data-testid="message-icon"]').text()).toBe('🔧✅')
      expect(wrapper.find('[data-testid="tool-status"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="tool-parameters"]').text()).toContain('参数')
      expect(wrapper.find('[data-testid="tool-parameters"] pre').exists()).toBe(false)
      await wrapper.find('[data-testid="tool-parameters"] button').trigger('click')
      expect(wrapper.find('[data-testid="tool-parameters"] pre').text()).toContain('ls -la')
      expect(wrapper.find('[data-testid="tool-result"] pre').exists()).toBe(false)
      await wrapper.find('[data-testid="tool-result"] button').trigger('click')
      expect(wrapper.find('[data-testid="tool-result"] pre').text()).toBe('ok')
    })

    it('honours per-tool exceptions and host overrides', () => {
      const read = tool('read_file', { arguments: JSON.stringify({ path: 'a.ts' }) })
      const ask = tool('ask_user', { arguments: JSON.stringify({ question: 'Q?' }), result: 'A' })
      const readWrapper = mount(MessageItem, { props: { message: read } })
      expect(readWrapper.find('[data-testid="tool-parameters"]').exists()).toBe(false)
      expect(DEFAULT_TOOL_DISPLAY.hideParameters).toContain('read_file')

      const askWrapper = mount(MessageItem, { props: { message: ask } })
      expect(askWrapper.find('[data-testid="tool-parameters"] pre').text()).toContain('Q?')
      expect(askWrapper.find('[data-testid="tool-result"] pre').text()).toBe('A')

      const overridden = mount(MessageItem, {
        props: { message: ask, toolSections: { ...DEFAULT_TOOL_DISPLAY, expandResult: [] } },
      })
      expect(overridden.find('[data-testid="tool-result"] pre').exists()).toBe(false)
    })

    it('extracts the ask_user answer from the tool result, but not from failures', () => {
      const question = JSON.stringify({ question: 'Which one?', options: [{ name: 'A' }] })
      expect(askUser(tool('ask_user', { arguments: question }))?.answer).toBe('')
      expect(askUser(tool('ask_user', { arguments: question, result: 'A\nmore detail', status: true }))?.answer).toBe(
        'A\nmore detail',
      )
      expect(
        askUser(
          tool('ask_user', { arguments: question, result: 'Question timed out. No answer received', status: 'error' }),
        )?.answer,
      ).toBe('')
    })

    it('forwards a rich scope to tool-* slots', () => {
      const msg = tool('read_file', { arguments: JSON.stringify({ path: 'a.ts' }), result: 'body' })
      let scope: { status: string; path: string | null; result: string } | undefined
      const wrapper = mount(MessageItem, {
        props: { message: msg },
        slots: {
          'tool-read_file': (slotScope) => {
            scope = slotScope
            return h('div', { 'data-testid': 'host-tool' }, slotScope.result)
          },
        },
      })
      expect(wrapper.find('[data-testid="host-tool"]').text()).toBe('body')
      expect(scope!.status).toBe('success')
      expect(scope!.path).toBe('a.ts')
    })
  })

  describe('list injection and markdown safety', () => {
    it('renders safe GFM markdown in both item and turn card, including lists/tables/links', () => {
      // In the corrected architecture a turn is never shown as both a card and its
      // individual messages, so the two renderers (MessageItem and TurnCard) are
      // exercised independently for safe GFM.
      const itemBody = mount(MessageItem, { props: { message: message('agent_response', 'assistant', GFM) } }).find(
        '.broca-message__body',
      )
      const cardBody = mount(TurnCard, { props: { turn: turn({ finalResponse: GFM }) } }).find(
        '.broca-turn-card__final',
      )
      for (const body of [itemBody, cardBody]) {
        expect(body.exists()).toBe(true)
        expect(body.find('ul').exists()).toBe(true)
        expect(body.find('table').exists()).toBe(true)
        expect(body.find('a').attributes('href')).toBe('https://example.test')
        expect(body.html()).not.toContain('<script')
      }
    })

    it('forwards turn-footer, message-actions and diff-viewer slots through the list', async () => {
      // Detail mode forwards message-level slots (message-actions, per-message diff-viewer).
      const detail = mount(MessageList, {
        props: {
          messages: [
            tool('edit_file', {
              arguments: JSON.stringify({ path: 'a.ts', old_text: 'a', new_text: 'b' }),
            }),
          ],
          actions: [{ id: 'copy', label: 'Copy' }],
        },
        slots: {
          'message-actions': '<button data-testid="list-host-action">host action</button>',
          'diff-viewer': (scope: { turn?: TurnSummary; toolName?: string }) =>
            h('span', { 'data-testid': 'list-host-diff' }, scope.turn ? 'turn-diff' : 'tool-diff'),
        },
      })
      expect(detail.find('[data-testid="list-host-action"]').exists()).toBe(true)
      expect(detail.findAll('[data-testid="list-host-diff"]').map((node) => node.text())).toEqual(['tool-diff'])

      // Concise mode forwards turn-level slots (turn-footer, per-turn diff-viewer).
      const concise = mount(MessageList, {
        props: { messages: [], turns: [turn()], displayMode: 'concise' },
        slots: {
          'turn-footer': '<span data-testid="list-host-footer">footer</span>',
          'diff-viewer': (scope: { turn?: TurnSummary; toolName?: string }) =>
            h('span', { 'data-testid': 'list-host-diff' }, scope.turn ? 'turn-diff' : 'tool-diff'),
        },
      })
      expect(concise.find('[data-testid="list-host-footer"]').exists()).toBe(true)
      // The turn-level diff slot renders once the host expands the changed-files row.
      await concise.find('[data-testid="toggle-diff-files"]').trigger('click')
      expect(concise.findAll('[data-testid="list-host-diff"]').map((node) => node.text())).toEqual(['turn-diff'])
    })

    it('exposes a pagination boundary without owning platform scroll logic', async () => {
      const wrapper = mount(MessageList, {
        props: { messages: [], hasMore: true },
        slots: { 'list-footer': '<span data-testid="list-sentinel">sentinel</span>' },
      })
      expect(wrapper.find('[data-testid="list-header"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="list-sentinel"]').exists()).toBe(true)
      await wrapper.find('[data-testid="load-more"]').trigger('click')
      expect(wrapper.emitted('loadMore')).toHaveLength(1)
    })

    it('extracts tool text and keeps markdown helper pure', () => {
      expect(messageText(tool('shell'))).toBe('shell')
      const agentMessage = message('agent_response', 'assistant', JSON.stringify({ content: 'inner' }))
      expect(messageText(agentMessage)).toBe('inner')
    })
  })

  /**
   * 回归（移动端 hover 粘连）：触摸设备没有 hover，`@mouseenter` 只是浏览器补发的合成
   * 事件且永不 `mouseleave`。把 hover 门禁加上之后，任何「hover 才出现」的东西都必须
   * 有触摸兜底，否则等于把功能藏死。
   */
  describe('touch devices (no hover)', () => {
    const stubTouch = () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    }
    afterEach(() => vi.unstubAllGlobals())

    it('keeps the turn undo footer reachable without hover', async () => {
      stubTouch()
      const wrapper = mount(TurnCard, {
        props: { turn: turn({ lastMessageId: 'm-1' }), connected: true, sessionId: 's-1', runnerAlive: true },
      })
      expect(wrapper.find('[data-testid="turn-undo"]').exists()).toBe(true)
    })

    it('hides the turn undo footer on a hover-capable pointer until hovered', async () => {
      const wrapper = mount(TurnCard, {
        props: { turn: turn({ lastMessageId: 'm-1' }), connected: true, sessionId: 's-1', runnerAlive: true },
      })
      expect(wrapper.find('[data-testid="turn-undo"]').exists()).toBe(false)
      await wrapper.trigger('mouseenter')
      expect(wrapper.find('[data-testid="turn-undo"]').exists()).toBe(true)
    })

    it('a tap on a hover-revealed message never latches the hover state', async () => {
      stubTouch()
      const wrapper = mount(MessageItem, {
        props: {
          message: message('user_message', 'user', 'hi'),
          showActions: true,
          actions: [{ id: 'copy', label: 'Copy' }],
          actionsVisibility: 'hover',
        },
      })
      await wrapper.trigger('mouseenter')
      // 触摸端的操作区由 `@media (hover: none)` 常显（见 MessageItem 的样式契约），
      // 但 `hovered` 状态本身不能被合成鼠标事件点亮。
      expect(wrapper.get('[data-testid="message-actions"]').classes()).toContain('broca-message__actions--hover')
    })
  })
})
