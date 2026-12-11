// R3.4 coverage backfill — message list slice (dedupe / streaming merge / history paging).
// messagesSlice was at 10.65%: every branch below is a real-user path (tool-call row
// updates, JSON-only chunk merging, agent filtering, pagination guards).
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createMessagesSlice } from './messagesSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { Message } from '@broca/protocol'

let seq = 0
function msg(overrides: Partial<Message> = {}): Message {
  seq += 1
  return {
    message_id: overrides.message_id ?? `m-${seq}`,
    message_type: 'agent_response',
    role: 'assistant',
    timestamp: overrides.timestamp ?? '2026-01-01T00:00:00.000Z',
    data: {},
    ...overrides,
  } as Message
}

function chunk(messageId: string, content: string, index = 0, reasoning = '') {
  return msg({
    message_id: messageId,
    data: { content: JSON.stringify({ content, reasoning_content: reasoning, index }) },
  })
}

function setup(visible: string[] | (() => string[]) = [], agentsLength = 0) {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  const visibleAgentIds = typeof visible === 'function' ? visible : () => visible
  const slice = createMessagesSlice({ visibleAgentIds, agentsLength: () => agentsLength })
  return { ctx, slice }
}

describe('messages slice — processMessage filters', () => {
  beforeEach(() => setup())

  it('drops step/turn markers, transport types, reverted rows and from-agent echoes', () => {
    const { slice } = setup()
    const dropped: Message[] = [
      msg({ message_type: 'step_start' }),
      msg({ message_type: 'step_end' }),
      msg({ message_type: 'turn_start' }),
      msg({ message_type: 'turn_end' }),
      msg({ message_type: 'command' }),
      msg({ message_type: 'permission_request' }),
      msg({ message_type: 'ping' }),
      msg({ message_type: 'task_complete' }),
      msg({ message_type: 'system_message', reverted: true } as Partial<Message>),
      msg({ message_type: 'user_message', data: { from_agent: true, content: 'delegated' } }),
      msg({ data: { content: 'Connected to engine' } }),
      msg({ data: { content: 'subscribed to channel' } }),
    ]
    for (const message of dropped) expect(slice.processMessage(message)).toBeNull()
  })

  it('keeps a from-agent user message that carries a task id, and non-JSON bodies', () => {
    const { slice } = setup()
    expect(
      slice.processMessage(msg({ message_type: 'user_message', data: { from_agent: true, task_id: 't-1' } })),
    ).not.toBeNull()
    // only agent_response payloads are JSON-probed; other types keep their raw body
    expect(
      slice.processMessage(msg({ message_type: 'reasoning_content', data: { content: 'plain text' } })),
    ).not.toBeNull()
  })

  it('drops empty or malformed agent_response JSON payloads only', () => {
    const { slice } = setup()
    expect(slice.processMessage(msg({ data: { content: '{}' } }))).toBeNull()
    expect(slice.processMessage(msg({ data: { content: 'not json' } }))).toBeNull()
    expect(slice.processMessage(msg({ data: { content: JSON.stringify({ content: 'hi' }) } }))).not.toBeNull()
    expect(
      slice.processMessage(msg({ data: { content: JSON.stringify({ reasoning_content: 'thinking' }) } })),
    ).not.toBeNull()
    // non-string content (e.g. object payloads) is never JSON-probed
    expect(slice.processMessage(msg({ data: { content: { nested: true } as unknown as string } }))).not.toBeNull()
  })
})

describe('messages slice — mergeAgentResponseChunks', () => {
  it('sorts by index, concatenates content and reasoning, ignores broken chunks', () => {
    const { slice } = setup()
    const merged = slice.mergeAgentResponseChunks([
      chunk('x', 'world', 1, 'b'),
      { ...chunk('x', 'ignored', 0), data: { content: 'not-json' } },
      chunk('x', 'hello ', 0, 'a'),
      { ...chunk('x', ''), data: {} },
    ])
    expect(merged).toEqual({ content: 'hello world', reasoning_content: 'ab', index: 0 })
  })

  it('returns empty strings when every chunk is malformed', () => {
    const { slice } = setup()
    expect(slice.mergeAgentResponseChunks([{ ...chunk('x', ''), data: { content: '{' } }])).toEqual({
      content: '',
      reasoning_content: '',
      index: 0,
    })
  })
})

describe('messages slice — addMessage dedupe', () => {
  it('merges tool_call rows by tool_call_id and bumps timestamp/message_id', () => {
    const { slice } = setup()
    const base = msg({
      message_id: 'tool-1',
      message_type: 'tool_call',
      data: { tool_call_id: 'tc-1', tool_name: 'read' },
    })
    slice.addMessage(base)
    slice.addMessage(
      msg({
        message_id: 'tool-1b',
        message_type: 'tool_call',
        timestamp: '2026-01-02T00:00:00.000Z',
        data: { tool_call_id: 'tc-1', result: 'ok' },
      }),
    )
    expect(slice.messages.value).toHaveLength(1)
    expect(slice.messages.value[0]!.data).toMatchObject({ tool_call_id: 'tc-1', tool_name: 'read', result: 'ok' })
    expect(slice.messages.value[0]!.message_id).toBe('tool-1b')
    // a tool_call without tool_call_id falls through to the generic branch
    slice.addMessage(msg({ message_id: 'tool-2', message_type: 'tool_call', data: { tool_name: 'write' } }))
    expect(slice.messages.value).toHaveLength(2)
  })

  it('accumulates agent_response chunks into one row per message_id', () => {
    const { slice } = setup()
    slice.addMessage(chunk('resp-1', 'Hel', 0))
    slice.addMessage(chunk('resp-1', 'lo', 1, 'think'))
    expect(slice.messages.value).toHaveLength(1)
    expect(JSON.parse(String(slice.messages.value[0]!.data!.content))).toEqual({
      content: 'Hello',
      reasoning_content: 'think',
      index: 0,
    })
    expect(slice.pendingChunks.value.get('resp-1')).toHaveLength(2)
    expect(slice.messageStates.value.get('resp-1')).toEqual({
      showParameters: false,
      showResult: false,
      showReasoning: false,
    })
  })

  it('ignores a re-delivered streaming chunk (same message_id + index)', () => {
    const { slice } = setup()
    slice.addMessage(chunk('resp-1', 'Hel', 0))
    slice.addMessage(chunk('resp-1', 'lo', 1))
    slice.addMessage(chunk('resp-1', 'Hel', 0)) // transport replay
    slice.addMessage(chunk('resp-1', 'lo', 1))

    expect(slice.messages.value).toHaveLength(1)
    expect(JSON.parse(String(slice.messages.value[0]!.data!.content)).content).toBe('Hello')
    expect(slice.pendingChunks.value.get('resp-1')).toHaveLength(2)
  })

  it('keeps the latest payload when the same index is re-sent with different text', () => {
    const { slice } = setup()
    slice.addMessage(chunk('resp-1', 'draft', 0))
    slice.addMessage(chunk('resp-1', 'final', 0))
    expect(JSON.parse(String(slice.messages.value[0]!.data!.content)).content).toBe('final')
  })

  it('merges user_message rows preferring the latest turn/agent ids', () => {
    const { slice } = setup()
    slice.addMessage(
      msg({
        message_id: 'u-1',
        message_type: 'user_message',
        role: 'user',
        turn_id: 'turn-1',
        data: { content: 'hi' },
      }),
    )
    slice.addMessage(
      msg({
        message_id: 'u-1',
        message_type: 'user_message',
        role: 'user',
        turn_id: 'turn-2',
        agent_id: 'a-2',
        data: { content: 'hi again' },
      }),
    )
    expect(slice.messages.value).toHaveLength(1)
    expect(slice.messages.value[0]!.turn_id).toBe('turn-2')
    expect(slice.messages.value[0]!.agent_id).toBe('a-2')
    expect(slice.messages.value[0]!.data).toMatchObject({ content: 'hi again' })
  })

  it('reacts to duplicate system/error rows through the generic branch', () => {
    const { slice } = setup()
    slice.addMessage(
      msg({ message_id: 'sys-1', message_type: 'system_message', role: 'system', data: { content: 'boot' } }),
    )
    slice.addMessage(
      msg({ message_id: 'sys-1', message_type: 'system_message', role: 'system', data: { content: 'booted' } }),
    )
    expect(slice.messages.value).toHaveLength(1)
    expect(slice.messages.value[0]!.data).toMatchObject({ content: 'booted' })

    slice.addSystemMessage('created from the composer')
    expect(slice.messages.value.at(-1)!.message_type).toBe('system_message')
    expect(slice.messages.value.at(-1)!.message_id).toMatch(/^system_\d+$/)
  })
})

describe('messages slice — filteredMessages', () => {
  it('shows everything when no agents are visible', () => {
    const { slice } = setup([], 2)
    slice.addMessage(msg({ message_id: 'a', sender_id: 'x' }))
    slice.addMessage(msg({ message_id: 'b', sender_id: 'y' }))
    expect(slice.filteredMessages.value).toHaveLength(2)
  })

  it('hides unselected agent traffic but keeps system/error rows', () => {
    const { slice } = setup(['a-1'], 2)
    slice.addMessage(msg({ message_id: 'kept', sender_id: 'a-1' }))
    slice.addMessage(msg({ message_id: 'hidden', sender_id: 'a-2' }))
    slice.addMessage(msg({ message_id: 'sys', message_type: 'system_message', role: 'system' }))
    slice.addMessage(msg({ message_id: 'err', message_type: 'error', role: 'system' }))
    slice.addMessage(msg({ message_id: 'user-target', message_type: 'user_message', role: 'user', receiver_id: 'a-1' }))
    slice.addMessage(msg({ message_id: 'user-agent', message_type: 'user_message', role: 'user', agent_id: 'a-1' }))
    const ids = slice.filteredMessages.value.map((m) => m.message_id)
    expect(ids).toEqual(['kept', 'sys', 'err', 'user-target', 'user-agent'])
  })

  it('broadcast user messages only show when every agent is selected', () => {
    const partial = setup(['a-1'], 3)
    partial.slice.addMessage(msg({ message_id: 'bc', message_type: 'user_message', role: 'user' }))
    expect(partial.slice.filteredMessages.value).toHaveLength(0)

    const full = setup(['a-1', 'a-2'], 2)
    full.slice.addMessage(msg({ message_id: 'bc', message_type: 'user_message', role: 'user' }))
    full.slice.addMessage(msg({ message_id: 'hidden', role: 'assistant', agent_id: 'a-9' }))
    expect(full.slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['bc'])
  })
})

describe('messages slice — loadHistory', () => {
  function history(n: number, prefix: string, total: number) {
    return {
      total,
      messages: Array.from({ length: n }, (_, i) =>
        msg({
          message_id: `${prefix}-${i}`,
          message_type: 'agent_response',
          sender_id: 'a-1',
          data: { content: JSON.stringify({ content: `${prefix}${i}` }) },
        }),
      ),
    }
  }

  it('loads the first page, resets state and computes hasMoreHistory', async () => {
    const { ctx, slice } = setup(['a-1'], 1)
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(history(3, 'h', 120) as never)

    await slice.loadHistory('s-1')

    expect(call).toHaveBeenCalledWith('getSessionMessages', {
      session_id: 's-1',
      skip: 0,
      limit: 50,
      execution_id: undefined,
    })
    expect(slice.messages.value).toHaveLength(3)
    expect(slice.historyTotal.value).toBe(120)
    expect(slice.historySkip.value).toBe(50)
    expect(slice.hasMoreHistory.value).toBe(true)
    expect(slice.loading.value).toBe(false)
    expect(slice.messageStates.value.size).toBe(3)
  })

  it('starts empty (hasMoreHistory=false) and stays false after an empty load — no stray "Load more"', async () => {
    const { ctx, slice } = setup(['a-1'], 1)
    // Regression: a freshly opened session must not advertise "Load more" before any
    // history is confirmed (previously defaulted to true, showing a stray button).
    expect(slice.hasMoreHistory.value).toBe(false)
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(history(0, 'h', 0) as never)
    await slice.loadHistory('s-1')
    expect(slice.hasMoreHistory.value).toBe(false)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('prepends older pages and stops when the total is reached', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce(history(2, 'new', 100) as never)
    await slice.loadHistory('s-1')
    call.mockResolvedValueOnce(history(2, 'old', 100) as never)
    await slice.loadHistory('s-1', true, 'exec-1')

    expect(call).toHaveBeenLastCalledWith('getSessionMessages', {
      session_id: 's-1',
      skip: 50,
      limit: 50,
      execution_id: 'exec-1',
    })
    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['old-0', 'old-1', 'new-0', 'new-1'])
    expect(slice.historySkip.value).toBe(100)
    expect(slice.hasMoreHistory.value).toBe(false)
    expect(slice.loadingMore.value).toBe(false)
  })

  it('skips extra loads while one is in flight or when history is exhausted', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue(history(1, 'p', 1) as never)
    await slice.loadHistory('s-1')
    expect(slice.hasMoreHistory.value).toBe(false)
    await slice.loadHistory('s-1', true)
    expect(call).toHaveBeenCalledTimes(1)

    slice.hasMoreHistory.value = true
    slice.loadingMore.value = true
    await slice.loadHistory('s-1', true)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('dedupes rows the realtime stream pushed while the page was in flight', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    let release: ((value: unknown) => void) | undefined
    call.mockImplementationOnce(
      (async () =>
        new Promise((resolve) => {
          release = resolve
        })) as never,
    )
    const pending = slice.loadHistory('s-1')
    // arrives while the request is still open, and is also part of the fetched page
    slice.addMessage(msg({ message_id: 'a-0', data: { content: JSON.stringify({ content: 'live' }) } }))
    release?.(history(2, 'a', 2))
    await pending

    expect(slice.messages.value.filter((m) => m.message_id === 'a-0')).toHaveLength(1)
    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['a-0', 'a-1'])
  })

  it('only surfaces a feedback error for the initial page', async () => {
    const { ctx, slice } = setup()
    const error = vi.spyOn(ctx.feedback, 'error')
    const call = vi.spyOn(ctx.apiClient, 'call').mockRejectedValue(new Error('boom') as never)

    await slice.loadHistory('s-1')
    expect(error).toHaveBeenCalledWith('加载消息历史失败，请刷新页面重试')
    expect(slice.loading.value).toBe(false)

    error.mockClear()
    await slice.loadHistory('s-1', true)
    expect(error).not.toHaveBeenCalled()
    expect(slice.loadingMore.value).toBe(false)
    expect(call).toHaveBeenCalledTimes(2)
  })

  // Regression: 从精简模式切到明细模式时，`messages` 里已经有实时 socket 消息（流式 chunk），
  // 旧逻辑以「列表非空」为由跳过历史加载，用户只能看到最近几条流式消息。
  it('preserveLive keeps live rows as the merge base on a mode-switch reload', async () => {
    const { ctx, slice } = setup(['a-1'], 1)
    slice.addMessage(
      msg({
        message_id: 'live-1',
        sender_id: 'a-1',
        data: { content: JSON.stringify({ content: 'streamed' }) },
      }),
    )
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(history(2, 'h', 120) as never)

    await slice.loadHistory('s-1', false, undefined, { preserveLive: true })

    expect(call).toHaveBeenCalledWith('getSessionMessages', {
      session_id: 's-1',
      skip: 0,
      limit: 50,
      execution_id: undefined,
    })
    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['h-0', 'h-1', 'live-1'])
    expect(slice.hasMoreHistory.value).toBe(true)
    expect(slice.historyLoaded.value).toBe(true)
  })

  it('a plain reload (undo/redo) still drops rows the server no longer returns', async () => {
    const { ctx, slice } = setup(['a-1'], 1)
    slice.addMessage(
      msg({
        message_id: 'reverted-1',
        sender_id: 'a-1',
        data: { content: JSON.stringify({ content: 'gone' }) },
      }),
    )
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(history(1, 'h', 1) as never)

    await slice.loadHistory('s-1')

    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['h-0'])
  })

  it('tracks historyLoaded and resetHistory clears the paging bookkeeping', async () => {
    const { ctx, slice } = setup()
    expect(slice.historyLoaded.value).toBe(false)
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(history(1, 'h', 120) as never)
    await slice.loadHistory('s-1')
    expect(slice.historyLoaded.value).toBe(true)

    slice.resetHistory()

    expect(slice.historyLoaded.value).toBe(false)
    expect(slice.historySkip.value).toBe(0)
    expect(slice.historyTotal.value).toBe(0)
    expect(slice.hasMoreHistory.value).toBe(false)
  })

  it('keeps historyLoaded=false when the first page fails so a retry still happens', async () => {
    const { ctx, slice } = setup()
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('boom') as never)
    await slice.loadHistory('s-1')
    expect(slice.historyLoaded.value).toBe(false)
  })
})

// 明细模式（detail）翻页加固：与精简模式同源的四个缺口——
//   1. 陈旧响应（切会话 / 撤销后重载）会把旧页并进新列表，且污染 skip/total；
//   2. 服务端有行但客户端全过滤掉（permission_request 也落库）时整页无变化，
//      用户必须反复点「Load more」才前进一页；
//   3. 请求收尾时无条件清 `loading`/`loadingMore`，把别人正在进行的加载标记提前灭掉；
//   4. 每次翻页都 `messageStates.clear()`，已展开的工具参数/结果全部被折叠。
describe('messages slice — detail paging regressions', () => {
  const row = (id: string, type: Message['message_type'] = 'agent_response') =>
    msg({
      message_id: id,
      message_type: type,
      sender_id: 'a-1',
      agent_id: 'a-1',
      data: type === 'agent_response' ? { content: JSON.stringify({ content: id }) } : { content: id },
    })

  it('drops a page that resolves after the session was switched', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    let release: ((value: unknown) => void) | undefined
    call.mockImplementationOnce(
      (async () =>
        new Promise((resolve) => {
          release = resolve
        })) as never,
    )
    const pending = slice.loadHistory('s-1')

    // cleanupSession(): forget the old session and drop its rows
    slice.resetHistory()
    slice.messages.value = []
    release?.({ total: 2, messages: [row('old-0'), row('old-1')] })
    await pending

    expect(slice.messages.value).toHaveLength(0)
    expect(slice.historyLoaded.value).toBe(false)
    expect(slice.historySkip.value).toBe(0)
    expect(slice.hasMoreHistory.value).toBe(false)
  })

  it('keeps paging past a page whose rows all render nothing', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 1000, messages: [row('new-0'), row('new-1')] } as never)
    await slice.loadHistory('s-1')
    expect(slice.historySkip.value).toBe(50)

    // 权限请求同样落库，但明细列表把它们过滤掉 → 这一页渲染不出任何行
    call.mockResolvedValueOnce({ total: 1000, messages: [row('perm-0', 'permission_request')] } as never)
    call.mockResolvedValueOnce({ total: 1000, messages: [row('older-0'), row('older-1')] } as never)
    await slice.loadHistory('s-1', true)

    expect(call).toHaveBeenCalledTimes(3)
    expect(call).toHaveBeenLastCalledWith('getSessionMessages', {
      session_id: 's-1',
      skip: 100,
      limit: 50,
      execution_id: undefined,
    })
    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['older-0', 'older-1', 'new-0', 'new-1'])
    expect(slice.historySkip.value).toBe(150)
  })

  it('ignores a load-more while the first page is still in flight', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    let release: ((value: unknown) => void) | undefined
    call.mockImplementationOnce(
      (async () =>
        new Promise((resolve) => {
          release = resolve
        })) as never,
    )
    const initial = slice.loadHistory('s-1')

    // 首屏在飞行中时 hasMoreHistory 是乐观的 true —— 顶部按钮/滚动触发不能重拉第一页
    await slice.loadHistory('s-1', true)
    expect(call).toHaveBeenCalledTimes(1)

    release?.({ total: 1000, messages: [row('new-0')] })
    await initial
    expect(slice.historySkip.value).toBe(50)
    expect(slice.loading.value).toBe(false)
  })

  it('does not clear the newer load flag when a superseded page resolves', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 1000, messages: [row('new-0')] } as never)
    await slice.loadHistory('s-1')

    let releaseMore: ((value: unknown) => void) | undefined
    call.mockImplementationOnce(
      (async () =>
        new Promise((resolve) => {
          releaseMore = resolve
        })) as never,
    )
    const more = slice.loadHistory('s-1', true)

    let releaseReload: ((value: unknown) => void) | undefined
    call.mockImplementationOnce(
      (async () =>
        new Promise((resolve) => {
          releaseReload = resolve
        })) as never,
    )
    const reload = slice.loadHistory('s-1') // 撤销后的整页重载

    releaseMore?.({ total: 1000, messages: [row('reverted-0')] })
    await more
    // 被取代的那一页收尾时不能把新一轮加载的 loading 提前灭掉
    expect(slice.loading.value).toBe(true)
    expect(slice.messages.value.map((m) => m.message_id)).toEqual([])

    releaseReload?.({ total: 1, messages: [row('new-0')] })
    await reload
    expect(slice.loading.value).toBe(false)
    expect(slice.loadingMore.value).toBe(false)
    // 撤销掉的旧行没有被在飞的翻页响应复活
    expect(slice.messages.value.map((m) => m.message_id)).toEqual(['new-0'])
  })

  it('keeps expanded row state when a page is prepended', async () => {
    const { ctx, slice } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 1000, messages: [row('new-0'), row('new-1')] } as never)
    await slice.loadHistory('s-1')
    slice.messageStates.value.set('new-1', { showParameters: true, showResult: false, showReasoning: true })

    call.mockResolvedValueOnce({ total: 1000, messages: [row('older-0')] } as never)
    await slice.loadHistory('s-1', true)

    expect(slice.messageStates.value.get('new-1')).toEqual({
      showParameters: true,
      showResult: false,
      showReasoning: true,
    })
    expect(slice.messageStates.value.get('older-0')).toEqual({
      showParameters: false,
      showResult: false,
      showReasoning: false,
    })
  })
})

// 明细模式翻页加固：服务端按**原始行**分页，前端却会丢掉「不可渲染的类型」和
// 「被取消勾选的 agent 的行」两类行。一个长跑的子 agent（explorer）单个 turn 就能落
// 200~300 行，于是「第 1 页有 50 行、可见行为 0」。
//
//   根因：旧实现把「有行被合并进列表」当成进展（`added > 0`）、且一次「加载更多」
//   最多只翻 3 页 → 首屏空白、点击无反应（用户报过：explorer 运行中时明细模式一条
//   消息都看不到，点「加载更多」也没有，预期要能看到其他 agent 的消息）。
//   现在判据改成**可见行**，并且允许一次加载一直往更早翻（上限 MAX_PAGING_PAGES）。
//
// 下面用「某个 agent 被取消勾选」构造该场景：`explorer` 曾经被前端按名字默认隐藏
// （`agentSlice.HIDDEN_NAMES`，已移除），但侧边栏取消勾选任何 agent 都走同一条路径，
// 所以判据必须与 `filteredMessages` 同源。
describe('messages slice — paging past rows of a hidden agent', () => {
  const MAIN = 'main-1'
  const EXPLORER = 'explorer-1'
  const agentRow = (id: string, sender: string, timestamp?: string) =>
    msg({
      message_id: id,
      sender_id: sender,
      agent_id: sender,
      timestamp,
      data: { content: JSON.stringify({ content: id }) },
    })
  const hiddenRow = (id: string) => agentRow(id, EXPLORER)
  const mainRow = (id: string, timestamp?: string) => agentRow(id, MAIN, timestamp)

  it('backfills the first screen past pages that only hold hidden-agent rows', async () => {
    // 两个 agent、只勾了主 agent ⇒ explorer 的行不可见
    const { ctx, slice } = setup([MAIN], 2)
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 400, messages: [hiddenRow('e-0'), hiddenRow('e-1')] } as never)
    call.mockResolvedValueOnce({ total: 400, messages: [hiddenRow('e-2')] } as never)
    call.mockResolvedValueOnce({ total: 400, messages: [mainRow('m-0')] } as never)

    await slice.loadHistory('s-1')

    expect(call).toHaveBeenCalledTimes(3)
    // 第一页之后必须按「向上翻页」推进游标，否则会在 skip=0 上原地打转
    expect(call).toHaveBeenNthCalledWith(2, 'getSessionMessages', {
      session_id: 's-1',
      skip: 50,
      limit: 50,
      execution_id: undefined,
    })
    expect(call).toHaveBeenNthCalledWith(3, 'getSessionMessages', {
      session_id: 's-1',
      skip: 100,
      limit: 50,
      execution_id: undefined,
    })
    // 明细模式首屏不再是空白：主 agent 的消息被翻出来了
    expect(slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['m-0'])
    expect(slice.historySkip.value).toBe(150)
    expect(slice.hasMoreHistory.value).toBe(true)
    expect(slice.loading.value).toBe(false)
  })

  it('walks a single "load more" across hidden pages until a visible row shows up', async () => {
    const { ctx, slice } = setup([MAIN], 2)
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 400, messages: [mainRow('m-2')] } as never)
    await slice.loadHistory('s-1')
    expect(call).toHaveBeenCalledTimes(1)

    call.mockResolvedValueOnce({ total: 400, messages: [hiddenRow('e-0')] } as never)
    call.mockResolvedValueOnce({ total: 400, messages: [hiddenRow('e-1')] } as never)
    call.mockResolvedValueOnce({ total: 400, messages: [mainRow('m-1')] } as never)

    await slice.loadHistory('s-1', true)

    // 一次点击跨过两页 explorer 的行 —— 旧实现到这里 `added > 0` 就收手，屏幕毫无变化
    expect(call).toHaveBeenCalledTimes(4)
    expect(slice.historySkip.value).toBe(200)
    expect(slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['m-1', 'm-2'])
    expect(slice.loadingMore.value).toBe(false)
  })

  it('stops after a bounded number of pages and stays paginatable when everything is hidden', async () => {
    const { ctx, slice } = setup([MAIN], 2)
    const hiddenPage = async (_op: string, params: { skip: number }) => ({
      total: 100_000,
      messages: [hiddenRow(`e-${params.skip}`)],
    })
    const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation(hiddenPage as never)

    await slice.loadHistory('s-1')

    // 有上限（不能无限往下拉），但明显多于旧实现的 3 页
    expect(call.mock.calls.length).toBeGreaterThan(3)
    expect(call.mock.calls.length).toBeLessThanOrEqual(20)
    expect(slice.filteredMessages.value).toHaveLength(0)
    // 游标照常前进、hasMoreHistory 仍为 true ⇒ 下一次点击能接着往前翻
    expect(slice.historySkip.value).toBe(call.mock.calls.length * 50)
    expect(slice.hasMoreHistory.value).toBe(true)
    expect(slice.loading.value).toBe(false)
  })

  it('does not keep backfilling when live rows already put content on screen', async () => {
    const { ctx, slice } = setup([MAIN], 2)
    // 模式切换时列表里已有主 agent 的实时消息（比服务端这一页都新）
    slice.addMessage(mainRow('live-1', '2026-01-02T00:00:00.000Z'))
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce({ total: 400, messages: [hiddenRow('e-0')] } as never)

    await slice.loadHistory('s-1', false, undefined, { preserveLive: true })

    expect(call).toHaveBeenCalledTimes(1)
    expect(slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['live-1'])
  })

  it('reveals the hidden agent rows once it is checked in the sidebar', async () => {
    // 侧边栏勾上 explorer 是既有的临时绕过路径，修分页不能把它弄坏
    const visible = ref([MAIN])
    const { ctx, slice } = setup(() => visible.value, 2)
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce({
      total: 400,
      messages: [hiddenRow('e-0'), mainRow('m-0')],
    } as never)

    await slice.loadHistory('s-1')
    expect(slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['m-0'])

    visible.value = [MAIN, EXPLORER]

    expect(slice.filteredMessages.value.map((m) => m.message_id)).toEqual(['e-0', 'm-0'])
  })
})
