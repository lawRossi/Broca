// Chat-page interaction parity: undo routing (main's per-message / per-turn semantics),
// infinite-scroll entry point, and display-mode switching (data is re-fetched per mode).
// Runs against the in-memory platform, so no real socket/DB/home config is touched.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { Message } from '@broca/protocol'
import { useChatStore } from './chat.ts'
import { setNavigationHooks, resetNavigationHooks } from './context.ts'
import { DISPLAY_MODE_KEY } from './preferences.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'
import type { TurnSummary } from './turnsSlice.ts'

let ctx: TestPlatform
const routeSessionId = ref('s-1')

function boot() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  ctx = createTestPlatform()
  providePlatform(ctx)
  setNavigationHooks({
    sessionId: () => routeSessionId.value,
    navigate: () => {},
    viewportWidth: () => 1280,
    onResize: () => () => {},
  })
  const api = new Map<string, unknown>([
    ['getSessionMessages', { total: 0, messages: [] }],
    ['getSessionTurns', { total: 0, turns: [] }],
    ['getRunnerStatus', { status: 'alive' }],
  ])
  const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!api.has(op)) throw new Error(`unexpected op: ${op}`)
    return api.get(op)
  }) as never)
  const chat = useChatStore()
  chat.sessionId = 's-1'
  return { chat, call }
}

function message(type: Message['message_type'], extra: Partial<Message> = {}): Message {
  return {
    message_id: `m-${type}`,
    message_type: type,
    role: 'assistant',
    timestamp: new Date().toISOString(),
    data: {},
    ...extra,
  } as Message
}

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
    totalSteps: 1,
    toolCallStats: [],
    finalResponse: 'ok',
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

beforeEach(() => {
  routeSessionId.value = 's-1'
})
afterEach(() => {
  resetNavigationHooks()
})

describe('chat undo routing', () => {
  it('user messages undo the whole turn and target the addressed agent', async () => {
    const { chat } = boot()
    const emit = vi.spyOn(ctx.realtime, 'emit')
    const user = message('user_message', { receiver_id: 'a-2', agent_id: 'a-1', role: 'user' })

    await chat.undoMessage(user)

    expect(emit).toHaveBeenCalledWith('undo', {
      targetMessageId: 'm-user_message',
      level: 'turn',
      receiverId: 'a-2',
      subscription: 's-1',
    })
  })

  it('tool calls / agent responses undo a single step and target the sender', async () => {
    const { chat } = boot()
    const emit = vi.spyOn(ctx.realtime, 'emit')

    await chat.undoMessage(message('tool_call', { agent_id: 'a-1' }))
    expect(emit).toHaveBeenLastCalledWith('undo', expect.objectContaining({ level: 'step', receiverId: 'a-1' }))

    await chat.undoMessage(message('agent_response', { sender_id: 'a-9' }))
    expect(emit).toHaveBeenLastCalledWith('undo', expect.objectContaining({ level: 'step', receiverId: 'a-9' }))
  })

  it('turn-card undo uses the turn last message id and is disabled for orchestration', async () => {
    const { chat } = boot()
    const emit = vi.spyOn(ctx.realtime, 'emit')

    await chat.undoTurn(turn())
    expect(emit).toHaveBeenCalledWith('undo', {
      targetMessageId: 'm-last',
      level: 'turn',
      receiverId: 'a-1',
      subscription: 's-1',
    })

    emit.mockClear()
    chat.isAgentOrchestration = true
    await chat.undoTurn(turn())
    await chat.undoMessage(message('user_message', { role: 'user' }))
    expect(emit).not.toHaveBeenCalled()

    chat.isAgentOrchestration = false
    await chat.undoTurn(turn({ lastMessageId: null }))
    expect(emit).not.toHaveBeenCalled()
  })
})

describe('chat redo', () => {
  it('emits redo for the undone turn and clears the affordance', async () => {
    const { chat } = boot()
    const emit = vi.spyOn(ctx.realtime, 'emit')
    chat.showRedoButton = true
    chat.redoReceiverId = 'a-1'

    await chat.redo()
    expect(emit).toHaveBeenCalledWith('redo', { receiverId: 'a-1' })
    expect(chat.showRedoButton).toBe(false)

    emit.mockClear()
    await chat.redo()
    expect(emit).not.toHaveBeenCalled()
  })
})

describe('chat pagination + display mode', () => {
  it('loadMore follows the active display mode', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    chat.hasMoreTurns = true
    await chat.loadMore()
    expect(call.mock.calls.some(([op]) => op === 'getSessionTurns')).toBe(true)

    call.mockClear()
    chat.displayMode = 'detail'
    chat.hasMoreHistory = true
    await chat.loadMore()
    expect(call.mock.calls.some(([op]) => op === 'getSessionMessages')).toBe(true)
  })

  it('switching mode persists the preference and loads that mode’s data', async () => {
    const { chat, call } = boot()
    // default (main) is concise: the initial data path is turn history
    chat.displayMode = 'concise'
    await chat.toggleDisplayMode() // → detail
    expect(chat.displayMode).toBe('detail')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    expect(call.mock.calls.some(([op]) => op === 'getSessionMessages')).toBe(true)

    call.mockClear()
    await chat.toggleDisplayMode() // → concise
    expect(chat.displayMode).toBe('concise')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('concise')
    expect(call.mock.calls.some(([op]) => op === 'getSessionTurns')).toBe(true)
  })

  it('concurrent mode toggles collapse into one switch', async () => {
    const { chat } = boot()
    chat.displayMode = 'concise'
    await Promise.all([chat.toggleDisplayMode(), chat.toggleDisplayMode()])
    expect(chat.displayMode).toBe('detail')
  })
})

// Regression: 精简模式下 `messages` 只累积了实时 socket 消息（流式 chunk），历史仍在
// 服务端。旧逻辑把「列表非空」当成「历史已加载」，切到明细后只显示流式消息，
// 而且 `hasMoreHistory` 还是初始的 false（列表顶部显示「没有更多历史消息了」）。
describe('detail mode history loading', () => {
  const historyMessage = (id: string, text: string) =>
    message('agent_response', {
      message_id: id,
      sender_id: 'a-1',
      agent_id: 'a-1',
      data: { content: JSON.stringify({ content: text }) },
    })

  function mockHistory(call: ReturnType<typeof boot>['call'], page: { messages: Message[]; total: number }) {
    call.mockImplementation((async (op: string) => {
      if (op === 'getSessionMessages') return { total: page.total, messages: page.messages }
      if (op === 'getSessionTurns') return { total: 0, turns: [] }
      return { status: 'alive' }
    }) as never)
  }

  it('loads the first history page when concise mode already accumulated live messages', async () => {
    const { chat, call } = boot()
    mockHistory(call, {
      total: 120,
      messages: [historyMessage('hist-0', 'old question'), historyMessage('hist-1', 'old answer')],
    })
    chat.displayMode = 'concise'
    chat.addMessage(historyMessage('live-1', 'streaming now'))
    expect(chat.messages).toHaveLength(1)

    await chat.toggleDisplayMode() // → detail

    expect(chat.displayMode).toBe('detail')
    const request = call.mock.calls.find(([op]) => op === 'getSessionMessages')
    expect(request?.[1]).toMatchObject({ session_id: 's-1', skip: 0 })
    expect(chat.historyLoaded).toBe(true)
    // 历史在前，实时流式消息保留在末尾（没落库的不能被冲掉）
    expect(chat.messages.map((m) => m.message_id)).toEqual(['hist-0', 'hist-1', 'live-1'])
    // 50 < 120：列表顶部必须显示 “Load more”，而不是 “没有更多历史消息了”
    expect(chat.hasMoreHistory).toBe(true)
  })

  it('does not refetch when toggling back to detail after the history is loaded', async () => {
    const { chat, call } = boot()
    mockHistory(call, { total: 2, messages: [historyMessage('hist-0', 'a'), historyMessage('hist-1', 'b')] })
    chat.displayMode = 'concise'
    await chat.toggleDisplayMode() // → detail (loads page 1)
    expect(chat.hasMoreHistory).toBe(false)

    await chat.toggleDisplayMode() // → concise
    call.mockClear()
    chat.addMessage(historyMessage('live-1', 'new streamed turn'))
    await chat.toggleDisplayMode() // → detail

    expect(call.mock.calls.some(([op]) => op === 'getSessionMessages')).toBe(false)
    expect(chat.messages.map((m) => m.message_id)).toEqual(['hist-0', 'hist-1', 'live-1'])
  })

  it('loadMore fetches page 1 when detail history was never loaded', async () => {
    const { chat, call } = boot()
    mockHistory(call, { total: 1, messages: [historyMessage('hist-0', 'a')] })
    chat.displayMode = 'detail'
    expect(chat.hasMoreHistory).toBe(false)

    await chat.loadMore()

    expect(call).toHaveBeenCalledWith('getSessionMessages', {
      session_id: 's-1',
      skip: 0,
      limit: 50,
      execution_id: undefined,
    })
    expect(chat.messages.map((m) => m.message_id)).toEqual(['hist-0'])
  })

  it('a session switch resets the detail paging bookkeeping', async () => {
    const { chat, call } = boot()
    mockHistory(call, { total: 120, messages: [historyMessage('hist-0', 'a')] })
    chat.displayMode = 'detail'
    await chat.loadHistory('s-1')
    expect(chat.hasMoreHistory).toBe(true)

    await chat.cleanupSession()

    expect(chat.hasMoreHistory).toBe(false)
    expect(chat.historyLoaded).toBe(false)

    call.mockClear()
    chat.displayMode = 'concise'
    await chat.toggleDisplayMode() // → detail: must start from page 1, not skip=50
    const request = call.mock.calls.find(([op]) => op === 'getSessionMessages')
    expect(request?.[1]).toMatchObject({ skip: 0 })
  })
})

describe('turn card user message attribution', () => {
  const apiTurn = (overrides: Record<string, unknown> = {}) => ({
    turn_id: 't-1',
    sequence_number: 1,
    agent_id: 'a-1',
    agent_name: 'Main',
    user_message: 'hi',
    user_messages: ['hi'],
    status: 'completed',
    started_at: '2025-01-01T00:00:00Z',
    ended_at: '2025-01-01T00:00:10Z',
    created_at: '2025-01-01T00:00:00Z',
    current_file_path: null,
    current_todo_list: [],
    duration_seconds: 10,
    total_steps: 1,
    tool_call_stats: [],
    final_response: 'ok',
    is_active: false,
    is_reverted: false,
    last_message_id: 'm-last',
    changed_files: {},
    user_files: null,
    ...overrides,
  })

  function mockTurns(call: ReturnType<typeof boot>['call'], turns: unknown[]): void {
    call.mockImplementation((async (op: string) => {
      if (op === 'getSessionTurns') return { total: turns.length, turns }
      return { status: 'alive' }
    }) as never)
  }

  it('keeps the backend from-agent flags aligned with the message list', async () => {
    const { chat, call } = boot()
    mockTurns(call, [
      apiTurn({
        user_message: 'hi',
        user_messages: ['hi', '[Request from scout]: ping'],
        user_messages_from_agent: [false, true],
      }),
    ])

    await chat.loadTurnHistory('s-1')

    expect(chat.turnSummaries[0]!.userMessages).toEqual(['hi', '[Request from scout]: ping'])
    expect(chat.turnSummaries[0]!.userMessageFromAgent).toEqual([false, true])
  })

  it('treats payloads without flags (old backend) as human-authored', async () => {
    const { chat, call } = boot()
    mockTurns(call, [apiTurn()])

    await chat.loadTurnHistory('s-1')

    expect(chat.turnSummaries[0]!.userMessageFromAgent).toEqual([false])
  })

  it('flags live agent-sourced user messages as they arrive', () => {
    const { chat } = boot()
    chat.onTurnStart(message('turn_start', { data: { turn_id: 't-9' } }), 'a-1')
    chat.updateTurnSummaryOnMessage(
      message('user_message', {
        turn_id: 't-9',
        data: { raw_input: 'hi', from_agent: false },
      }),
    )
    chat.updateTurnSummaryOnMessage(
      message('user_message', {
        message_id: 'm-agent',
        turn_id: 't-9',
        data: { raw_input: '[Request from scout]: ping', from_agent: true },
      }),
    )

    const turn = chat.turnSummaries[0]!
    expect(turn.userMessages).toEqual(['hi', '[Request from scout]: ping'])
    expect(turn.userMessageFromAgent).toEqual([false, true])
  })
})

describe('streaming chunk ingestion', () => {
  function agentChunk(content: string, index: number, messageId = 'resp-1'): Message {
    return message('agent_response', {
      message_id: messageId,
      turn_id: 't-9',
      agent_id: 'a-1',
      sender_id: 'a-1',
      data: { content: JSON.stringify({ content, reasoning_content: '', index }) },
    })
  }

  it('does not duplicate streaming text when the socket is re-bound', async () => {
    const { chat } = boot()
    // Reconnects (session switches / remounts) must not stack transport listeners.
    await chat.doConnect()
    await chat.doConnect()
    chat.onTurnStart(message('turn_start', { data: { turn_id: 't-9' } }), 'a-1')

    ctx.emitEvent('message', agentChunk('Hel', 0))
    ctx.emitEvent('message', agentChunk('lo', 1))

    const text = JSON.parse(String(chat.messages[0]!.data.content)).content as string
    expect(text).toBe('Hello')
    expect(chat.turnSummaries[0]!.finalResponse).toBe('Hello')
  })

  it('rebinds a single listener after cleanup + remount', async () => {
    const { chat } = boot()
    await chat.doConnect()
    chat.cleanup()
    await chat.doConnect()

    ctx.emitEvent('message', agentChunk('Hel', 0))

    expect(chat.messages).toHaveLength(1)
    expect(JSON.parse(String(chat.messages[0]!.data.content)).content).toBe('Hel')
  })

  it('ignores a re-delivered chunk with the same message id and index', () => {
    const { chat } = boot()
    chat.onTurnStart(message('turn_start', { data: { turn_id: 't-9' } }), 'a-1')

    chat.addMessage(agentChunk('Hel', 0))
    chat.addMessage(agentChunk('lo', 1))
    chat.addMessage(agentChunk('Hel', 0)) // transport replay

    const text = JSON.parse(String(chat.messages[0]!.data.content)).content as string
    expect(text).toBe('Hello')
  })
})

// Regression: 精简模式下「上拉加载更多」拉的是更早的一页（后端按 sequence_number desc
// 分页后反转，第一页是最新的 5 条，第二页是更早的 5 条）。旧逻辑把 `more` 分支的
// 本地基准置空（`const live = more ? [] : turnSummaries.value`），于是合并结果只剩新
// 拉回来的一页，已经渲染的 turn 全部消失。
describe('concise mode turn paging', () => {
  const apiTurn = (seq: number) => ({
    turn_id: `t-${seq}`,
    sequence_number: seq,
    agent_id: 'a-1',
    agent_name: 'Main',
    user_message: `q${seq}`,
    user_messages: [`q${seq}`],
    status: 'completed',
    started_at: '2025-01-01T00:00:00Z',
    ended_at: '2025-01-01T00:00:10Z',
    created_at: '2025-01-01T00:00:00Z',
    current_file_path: null,
    current_todo_list: [],
    duration_seconds: 10,
    total_steps: 1,
    tool_call_stats: [],
    final_response: 'ok',
    is_active: false,
    is_reverted: false,
    last_message_id: `m-${seq}`,
    changed_files: {},
    user_files: null,
  })

  /** Fake the backend: newest page first, each page returned oldest-first. */
  function mockPagedTurns(call: ReturnType<typeof boot>['call'], total: number, limit = 5): void {
    call.mockImplementation((async (op: string, params: { skip?: number } = {}) => {
      if (op !== 'getSessionTurns') return { status: 'alive' }
      const skip = params.skip ?? 0
      // desc window [skip, skip + limit), then reversed to ascending
      const desc = Array.from({ length: total }, (_, i) => total - i)
      const page = desc.slice(skip, skip + limit).reverse()
      return { total, turns: page.map((seq) => apiTurn(seq)) }
    }) as never)
  }

  it('keeps the already-loaded turns when an older page arrives', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    mockPagedTurns(call, 10)

    await chat.loadTurnHistory('s-1')
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual(['t-6', 't-7', 't-8', 't-9', 't-10'])
    expect(chat.hasMoreTurns).toBe(true)

    await chat.loadMore()

    // 更早的一页必须前置到顶部，而不是把已有 turn 挤掉
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual([
      't-1',
      't-2',
      't-3',
      't-4',
      't-5',
      't-6',
      't-7',
      't-8',
      't-9',
      't-10',
    ])
    expect(chat.hasMoreTurns).toBe(false)
  })

  // Regression: 卡片排序改成「按结束时间」之后，`startedAt` 是否解析正确会直接影响顺序。
  // 后端时间是 `...Z` / `+00:00` 结尾的 ISO，旧的 `parseISODate` 认不出 `Z` 结尾，
  // 把 `...ZZ` 交给 `Date` 得到 Invalid Date → `startedAt` 退化成「现在」→ 后拉回来的
  // **更早**一页反而排到列表末尾（翻页顺序错乱，且随时序漂移偶发）。
  it('parses backend ISO timestamps into real start/end times', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    mockPagedTurns(call, 10)
    await chat.loadTurnHistory('s-1')

    const newest = chat.turnSummaries.find((t) => t.turnId === 't-10')!
    expect(newest.startedAt).toBe(Date.parse('2025-01-01T00:00:00Z'))
    expect(newest.endedAt).toBe(Date.parse('2025-01-01T00:00:10Z'))

    await chat.loadMore()
    // 结束时间相同 → 轮次号 tie-break，顺序必须是 1..10（与请求时序无关）
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual([
      't-1',
      't-2',
      't-3',
      't-4',
      't-5',
      't-6',
      't-7',
      't-8',
      't-9',
      't-10',
    ])
  })

  it('keeps live socket progress of the newest turn across a load-more', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    mockPagedTurns(call, 10)
    await chat.loadTurnHistory('s-1')

    chat.onTurnStart(message('turn_start', { data: { turn_id: 't-live' } }), 'a-1')
    chat.updateTurnSummaryOnMessage(
      message('agent_response', {
        message_id: 'resp-live',
        turn_id: 't-live',
        agent_id: 'a-1',
        sender_id: 'a-1',
        data: { content: JSON.stringify({ content: 'streaming', reasoning_content: '', index: 0 }) },
      }),
    )

    await chat.loadMore()

    const live = chat.turnSummaries.find((t) => t.turnId === 't-live')
    expect(live?.isActive).toBe(true)
    expect(live?.finalResponse).toBe('streaming')
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual([
      't-1',
      't-2',
      't-3',
      't-4',
      't-5',
      't-6',
      't-7',
      't-8',
      't-9',
      't-10',
      't-live',
    ])
  })

  /** Same fake backend, but the given sequences come back as reverted (filtered out). */
  function mockPagedTurnsWithReverted(
    call: ReturnType<typeof boot>['call'],
    total: number,
    reverted: number[],
    limit = 5,
  ): void {
    call.mockImplementation((async (op: string, params: { skip?: number } = {}) => {
      if (op !== 'getSessionTurns') return { status: 'alive' }
      const skip = params.skip ?? 0
      const desc = Array.from({ length: total }, (_, i) => total - i)
      const page = desc.slice(skip, skip + limit).reverse()
      return {
        total,
        turns: page.map((seq) => ({ ...apiTurn(seq), is_reverted: reverted.includes(seq) })),
      }
    }) as never)
  }

  const turnSkips = (call: ReturnType<typeof boot>['call']) =>
    call.mock.calls.filter(([op]) => op === 'getSessionTurns').map(([, params]) => (params as { skip?: number }).skip)

  it('does not page while the first page is still in flight', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    let resolveFirst: (value: unknown) => void = () => {}
    const firstPage = new Promise((resolve) => {
      resolveFirst = resolve
    })
    call.mockImplementation((async (op: string) => {
      if (op !== 'getSessionTurns') return { status: 'alive' }
      return firstPage
    }) as never)

    const loading = chat.loadTurnHistory('s-1')
    expect(chat.loadingTurns).toBe(true)
    // 首屏还没回来就上拉：若真发出请求，两次响应会各自推进游标，
    // 中间一页 turn 就被永久跳过（列表出现缺口）。
    await chat.loadMore()
    expect(turnSkips(call)).toEqual([0])

    resolveFirst({ total: 10, turns: [6, 7, 8, 9, 10].map(apiTurn) })
    await loading

    expect(chat.loadingTurns).toBe(false)
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual(['t-6', 't-7', 't-8', 't-9', 't-10'])
    expect(chat.hasMoreTurns).toBe(true)
  })

  it('pages from the last cursor after a mode switch instead of re-fetching page 1', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    mockPagedTurns(call, 15)
    await chat.loadTurnHistory('s-1') // skip 0 → t-11..t-15
    await chat.loadMore() // skip 5 → t-6..t-10

    call.mockClear()
    await chat.setDisplayMode('detail')
    await chat.setDisplayMode('concise') // 刷新首屏：游标必须保留

    // 游标保留 → 直接续翻第 3 页（t-1..t-5），既不会重复渲染已加载的页，
    // 也不会把中间那一页漏掉。
    expect(turnSkips(call)).toEqual([10])
    expect(chat.turnSummaries).toHaveLength(15)
    expect(chat.turnSummaries[0]!.turnId).toBe('t-1')
    expect(chat.hasMoreTurns).toBe(false)
  })

  // Regression（session_14b7783a31cb490b）: 后端默认把内部子 agent（session-memory /
  // explorer / sub-agent）的 turn **附加**在每页结果里但不占 `limit` 配额，于是
  // `turns.length > limit`。旧游标推进用的是 `skip + response.turns.length`，每个附加行
  // 都让游标多前进一格 → 每翻一页就整页跳过主 agent 的 turn（真实会话 73 个主 turn
  // 只翻出 15 个，用户看到「有些 main-agent 的 turn 在前端看不到」）。
  // 修复：后端给出 `next_skip`（= skip + 消耗配额的 main turn 数），前端按它前进。
  it('advances the cursor by consumed quota (next_skip), not by returned rows', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    const TOTAL_MAIN = 10
    const SUB_ROWS_PER_PAGE = 3 // 每页附带的内部 sub-agent turn，不占配额
    const skips: number[] = []

    call.mockImplementation((async (op: string, params: { skip?: number; limit?: number } = {}) => {
      if (op !== 'getSessionTurns') return { status: 'alive' }
      const skip = params.skip ?? 0
      const limit = params.limit ?? 5
      skips.push(skip)
      const desc = Array.from({ length: TOTAL_MAIN }, (_, i) => TOTAL_MAIN - i)
      const mainPage = desc.slice(skip, skip + limit).reverse()
      const subRows = Array.from({ length: SUB_ROWS_PER_PAGE }, (_, i) => ({
        ...apiTurn(100 + i),
        turn_id: `sub-${i}`,
        agent_id: 'sub-1',
      }))
      return {
        total: TOTAL_MAIN, // 只计 main turn，与 next_skip 同口径
        skip,
        limit,
        next_skip: skip + mainPage.length,
        turns: [...mainPage.map((seq) => apiTurn(seq)), ...subRows],
      }
    }) as never)

    await chat.loadTurnHistory('s-1')
    expect(chat.hasMoreTurns).toBe(true)
    while (chat.hasMoreTurns) await chat.loadMore()

    // 旧逻辑会变成 [0, 8]（8 = 5 main + 3 sub）→ 主 agent turn 大面积丢失
    expect(skips).toEqual([0, 5])
    const mainTurnIds = chat.turnSummaries
      .filter((t) => t.agentId === 'a-1')
      .map((t) => t.turnId)
      .sort()
    expect(mainTurnIds).toEqual(Array.from({ length: TOTAL_MAIN }, (_, i) => `t-${i + 1}`).sort())
    expect(chat.hasMoreTurns).toBe(false)
  })

  it('keeps clicking through pages that only contain reverted turns', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    // 中间一页（seq 6..10）全部已撤销，会被前端过滤掉
    mockPagedTurnsWithReverted(call, 15, [6, 7, 8, 9, 10])
    await chat.loadTurnHistory('s-1')

    await chat.loadMore()

    // skip=5 那页什么都没留下 → 自动补翻下一页，而不是停在原地让用户以为「点了没反应」
    expect(turnSkips(call)).toEqual([0, 5, 10])
    expect(chat.turnSummaries.map((t) => t.turnId)).toEqual([
      't-1',
      't-2',
      't-3',
      't-4',
      't-5',
      't-11',
      't-12',
      't-13',
      't-14',
      't-15',
    ])
    expect(chat.hasMoreTurns).toBe(false)
  })

  it('drops a page that lands after the session switched', async () => {
    const { chat, call } = boot()
    chat.displayMode = 'concise'
    let resolveOld: (value: unknown) => void = () => {}
    call.mockImplementation((async (op: string) => {
      if (op !== 'getSessionTurns') return { status: 'alive' }
      return new Promise((resolve) => {
        resolveOld = resolve
      })
    }) as never)

    const stale = chat.loadTurnHistory('s-1')
    chat.sessionId = 's-2'
    resolveOld({ total: 1, turns: [apiTurn(1)] })
    await stale

    expect(chat.turnSummaries).toHaveLength(0)
    expect(chat.hasMoreTurns).toBe(true) // 仍是首屏的乐观值，等新会话自己的首屏收敛
  })
})
