// C02/C12: turn_end is authoritative. Late streaming chunks may append content
// but must never drag a completed turn back into an in-progress status.
import { describe, expect, it, vi } from 'vitest'
import { resetPlatformForTests, providePlatform } from '@broca/protocol'
import type { Message } from '@broca/protocol'
import { createTurnsSlice } from './turnsSlice.ts'
import { createTestPlatform } from './testPlatform.ts'

function msg(type: string, data: Record<string, unknown> = {}, turnId = 'turn-1'): Message {
  return {
    message_id: `m-${type}`,
    timestamp: new Date().toISOString(),
    role: 'system',
    turn_id: turnId,
    data,
    message_type: type as Message['message_type'],
  }
}

describe('turn terminal-state guard', () => {
  it('ignores late tool_call/agent_response status changes after turn_end but keeps content', () => {
    resetPlatformForTests()
    providePlatform(createTestPlatform())
    const turns = createTurnsSlice({
      sessionId: () => 's1',
      executionId: () => undefined,
      visibleAgentIds: () => [],
      agentName: (id) => id,
      defaultAgentId: () => 'agent-1',
      historyLoaded: () => false,
      loadHistory: async () => {},
    })
    turns.handleTurnStart(msg('turn_start'), 'agent-1')
    expect(turns.turnSummaries.value[0]?.isActive).toBe(true)
    turns.handleTurnEnd(msg('turn_end', { status: 'completed' }))
    const turn = turns.turnSummaries.value[0]!
    expect(turn.isActive).toBe(false)
    expect(turn.status).toBe('completed')
    turns.updateTurnSummaryOnMessage(msg('agent_response', { content: JSON.stringify({ content: 'late chunk' }) }))
    turns.updateTurnSummaryOnMessage(msg('tool_call', { tool_name: 'read_file' }))
    expect(turn.isActive).toBe(false)
    expect(turn.status).toBe('completed')
    expect(turn.finalResponse).toContain('late chunk')
  })
})

function backendTurn(overrides: Record<string, unknown> = {}) {
  return {
    turn_id: 'turn-1',
    sequence_number: 1,
    agent_id: 'agent-1',
    agent_name: 'Agent',
    started_at: new Date().toISOString(),
    ended_at: null,
    duration_seconds: 0,
    created_at: '',
    status: 'active',
    user_message: null,
    user_messages: [],
    total_steps: 0,
    tool_call_stats: [],
    current_file_path: null,
    current_todo_list: [],
    final_response: '',
    is_reverted: false,
    last_message_id: null,
    ...overrides,
  }
}

function makeTurnsSlice() {
  resetPlatformForTests()
  const ctx = createTestPlatform()
  providePlatform(ctx)
  const turns = createTurnsSlice({
    sessionId: () => 's1',
    executionId: () => 'exec-1',
    visibleAgentIds: () => [],
    agentName: (id) => id,
    defaultAgentId: () => 'agent-1',
    historyLoaded: () => false,
    loadHistory: async () => {},
  })
  return { ctx, turns }
}

describe('turn reconciliation against authoritative backend state', () => {
  it('test_reconcile_finalizes_backend_ended_turn', async () => {
    const { ctx, turns } = makeTurnsSlice()
    turns.handleTurnStart(msg('turn_start'), 'agent-1')
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
      total: 1,
      turns: [
        backendTurn({
          is_active: false,
          ended_at: '2026-01-01T00:00:00Z',
          status: 'error',
          last_message_id: 'msg_orphan_end_turn-1',
        }),
      ],
    } as never)

    await turns.reconcileActiveTurns()

    const turn = turns.turnSummaries.value[0]!
    expect(turn.isActive).toBe(false)
    expect(turn.status).toBe('error')
    expect(turn.lastMessageId).toBe('msg_orphan_end_turn-1')
    turns.stopDurationTimer()
  })

  it('test_reconcile_preserves_live_turn', async () => {
    const { ctx, turns } = makeTurnsSlice()
    turns.handleTurnStart(msg('turn_start'), 'agent-1')
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
      total: 1,
      turns: [backendTurn({ is_active: true, ended_at: null, status: 'active' })],
    } as never)

    await turns.reconcileActiveTurns()

    const turn = turns.turnSummaries.value[0]!
    expect(turn.isActive).toBe(true)
    expect(turn.status).toBe('active')
    expect(clearSpy).not.toHaveBeenCalled()
    clearSpy.mockRestore()
    turns.stopDurationTimer()
  })

  it('test_reconcile_missing_turn', async () => {
    const { ctx, turns } = makeTurnsSlice()
    turns.handleTurnStart(msg('turn_start'), 'agent-1')
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({ total: 0, turns: [] } as never)

    await turns.reconcileActiveTurns()
    expect(turns.turnSummaries.value[0]!.isActive).toBe(true)

    await turns.reconcileActiveTurns({ forceTerminal: true })
    expect(turns.turnSummaries.value[0]!.isActive).toBe(false)
    expect(turns.turnSummaries.value[0]!.status).toBe('error')
    turns.stopDurationTimer()
  })

  /**
   * 回归（时序 flake）：这条用例曾经按下标断言 —— `[0]` 是 reconcile 收尾的 turn-1（error）、
   * `[1]` 是 turn_end 收尾的 turn-2（completed）。但 `compareTurnOrder` 对终态卡片是**按结束
   * 时间**排、序号只做同时结束时的 tie-break（`turns.order.test.ts` 已锁定该语义）。于是：
   * 两次 `finalizeTurn` 落在同一毫秒 → 靠序号兜底 → 恰好 `[turn-1, turn-2]` → 绿；
   * 机器一忙、跨了一毫秒（turn-2 先结束）→ `[turn-2, turn-1]` → 断言在 `[0]` 取到 'completed'
   * 而不是 'error' → 偶发变红。全量门禁因此随机失败。
   *
   * 修法：① 按 `turnId` 取卡片，顺序不再影响断言；② 用假时钟把**两种时序**都跑一遍
   * （同毫秒 tie / turn-2 早 5ms），并各自断掉列表顺序 —— 既证明 reconcile 的只读与
   * 「不复活终态卡」性质，也把「为什么不能按下标断言」钉在用例里。
   */
  it('test_reconcile_is_read_only_and_never_reactivates_terminal_card', async () => {
    // offset = 0：两次收尾落在同一毫秒（序号兜底）；offset > 0：turn-2 先结束、排在前面。
    for (const offset of [0, 5]) {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
        const { ctx, turns } = makeTurnsSlice()
        turns.handleTurnStart(msg('turn_start'), 'agent-1')
        turns.handleTurnStart(msg('turn_start', {}, 'turn-2'), 'agent-1')
        turns.handleTurnEnd(msg('turn_end', { status: 'completed' }, 'turn-2'))
        const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
          total: 2,
          turns: [
            backendTurn({ is_active: false, ended_at: '2026-01-01T00:00:00Z', status: 'error' }),
            backendTurn({ turn_id: 'turn-2', is_active: true, ended_at: null, status: 'active' }),
          ],
        } as never)

        // reconcile 的 finalizeTurn 用 Date.now() 记结束时间：这里让它和 turn-2 同毫秒或晚几毫秒。
        vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 0, 0, offset)))
        await turns.reconcileActiveTurns()

        const card = (turnId: string) => {
          const found = turns.turnSummaries.value.find((t) => t.turnId === turnId)
          expect(
            found,
            `turn card ${turnId} missing from ${JSON.stringify(turns.turnSummaries.value.map((t) => t.turnId))}`,
          ).toBeDefined()
          return found!
        }

        // 后端说 turn-1 已 error 终止 → reconcile 收尾它（只读：状态来自后端，不是本地推断）。
        const reconciled = card('turn-1')
        expect(reconciled.isActive).toBe(false)
        expect(reconciled.status).toBe('error')

        // turn-2 已在本地 turn_end 收尾，后端却仍说 active → 不得被复活、不得改状态。
        const terminal = card('turn-2')
        expect(terminal.isActive).toBe(false)
        expect(terminal.status).toBe('completed')

        // 顺序随结束时间变（这就是不能按下标断言的原因），但两种时序都必须成立。
        expect(turns.turnSummaries.value.map((t) => t.turnId)).toEqual(
          offset === 0 ? ['turn-1', 'turn-2'] : ['turn-2', 'turn-1'],
        )

        expect(call).toHaveBeenCalledTimes(1)
        expect(call.mock.calls[0]![0]).toBe('getSessionTurns')
        expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's1', skip: 0, execution_id: 'exec-1' })
        turns.stopDurationTimer()
      } finally {
        vi.useRealTimers()
      }
    }
  })
})

describe('turn card ordering — in-progress turns stay last', () => {
  it('test_active_turn_sorts_last_after_history_merge', async () => {
    const { ctx, turns } = makeTurnsSlice()
    // 本地活跃 turn 的 sequence 较小，后端历史里有一条序号更大的终态 turn。
    turns.handleTurnStart(msg('turn_start'), 'agent-1')
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
      total: 1,
      turns: [
        backendTurn({
          turn_id: 'turn-newer',
          sequence_number: 9,
          is_active: false,
          ended_at: '2026-01-01T00:00:00Z',
          status: 'completed',
        }),
      ],
    } as never)

    await turns.loadTurnHistory('s1')

    expect(turns.turnSummaries.value.map((t) => t.turnId)).toEqual(['turn-newer', 'turn-1'])
    expect(turns.turnSummaries.value.at(-1)?.isActive).toBe(true)

    // 结束后归位：终态卡片按**结束时间**排（不再按轮次号）—— turn-1 刚刚结束，
    // 结束时间最晚，所以落在 turn-newer 之后。
    turns.handleTurnEnd(msg('turn_end', { status: 'completed' }, 'turn-1'))
    expect(turns.turnSummaries.value.map((t) => t.turnId)).toEqual(['turn-newer', 'turn-1'])
    turns.stopDurationTimer()
  })

  // 回归：排序改成「按结束时间」后，刚结束的卡片不能「粘」在末尾，而是要按自己的
  // 结束时间插回时间线（否则它下面的历史卡片看起来是后发生的）。
  it('places a just-ended turn by its end time instead of keeping it at the tail', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      const { ctx, turns } = makeTurnsSlice()
      turns.handleTurnStart(msg('turn_start'), 'agent-1')
      vi.setSystemTime(new Date('2026-01-01T00:05:00Z'))
      turns.handleTurnEnd(msg('turn_end', { status: 'completed' }, 'turn-1'))

      // 后端历史：00:02 与 00:10 各结束一条（轮次号都比本地那条大，旧规则会排错）。
      vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
        total: 2,
        turns: [
          backendTurn({
            turn_id: 'turn-early',
            sequence_number: 8,
            is_active: false,
            ended_at: '2026-01-01T00:02:00Z',
            status: 'completed',
          }),
          backendTurn({
            turn_id: 'turn-late',
            sequence_number: 9,
            is_active: false,
            ended_at: '2026-01-01T00:10:00Z',
            status: 'completed',
          }),
        ],
      } as never)

      await turns.loadTurnHistory('s1')

      expect(turns.turnSummaries.value.map((t) => t.turnId)).toEqual(['turn-early', 'turn-1', 'turn-late'])
      turns.stopDurationTimer()
    } finally {
      vi.useRealTimers()
    }
  })
})

// 简洁模式翻页加固：一页只有 `TURN_PAGE_SIZE = 5` 条，而侧边栏的 agent 过滤是纯前端的
// （`filteredTurnSummaries`）。用户取消勾选某个 agent 后，一页可能整页都是它的 turn，
// 渲染出来是空的。旧实现把「有 turn 被合并进列表」当成进展（`added > 0`），于是
// 「加载更多」点一次只前进一页，用户得连点很多次才看得见东西。
// 现在判据改成**可见 turn**，与 `messagesSlice.MAX_PAGING_PAGES` 同源。
describe('turns slice — paging past turns of an unchecked agent', () => {
  const MAIN = 'agent-main'
  const HIDDEN = 'agent-explorer'

  function makeSlice(visible: () => string[]) {
    resetPlatformForTests()
    const ctx = createTestPlatform()
    providePlatform(ctx)
    const turns = createTurnsSlice({
      sessionId: () => 's1',
      executionId: () => undefined,
      visibleAgentIds: visible,
      agentName: (id) => id,
      defaultAgentId: () => MAIN,
      historyLoaded: () => false,
      loadHistory: async () => {},
    })
    return { ctx, turns }
  }

  /**
   * 后端一页：`rows` 是占配额的 turn，`total` / `nextSkip` 与真实 service 同口径。
   *
   * `started_at` 由 `seq` 推导，**不**沿用 `backendTurn` 默认的「此刻」：这些夹具
   * `status` 都是 `active`（进行中），`compareTurnOrder` 对进行中的卡片按 `startedAt`
   * 升序排。用「此刻」时，两个 `page()` 只要跨过毫秒边界（全量跑、机器忙时必然发生），
   * 期望顺序就会 flip —— 本用例要钉的是「一次点击跨多少页」，不该被时钟抖动左右。
   * 推导出来的值也符合语义：序号越大 = 创建越晚。
   */
  function page(rows: Array<[id: string, agent: string, seq: number]>, total: number, nextSkip: number) {
    const startedAt = (seq: number): string => new Date(Date.UTC(2026, 0, 1) + seq * 1000).toISOString()
    return {
      total,
      next_skip: nextSkip,
      turns: rows.map(([id, agent, seq]) =>
        backendTurn({ turn_id: id, agent_id: agent, sequence_number: seq, started_at: startedAt(seq) }),
      ),
    }
  }

  it('keeps paging past a page whose turns all belong to an unchecked agent', async () => {
    const { ctx, turns } = makeSlice(() => [MAIN])
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce(
      page(
        [
          ['e-0', HIDDEN, 5],
          ['e-1', HIDDEN, 4],
        ],
        100,
        5,
      ) as never,
    )
    call.mockResolvedValueOnce(page([['m-0', MAIN, 3]], 100, 10) as never)

    await turns.loadTurnHistory('s1')

    expect(call).toHaveBeenCalledTimes(2)
    expect(call).toHaveBeenNthCalledWith(2, 'getSessionTurns', {
      session_id: 's1',
      skip: 5,
      limit: 5,
      execution_id: undefined,
    })
    expect(turns.filteredTurnSummaries.value.map((t) => t.turnId)).toEqual(['m-0'])
    expect(turns.hasMoreTurns.value).toBe(true)
    turns.stopDurationTimer()
  })

  it('walks a single "load more" across unchecked pages until a visible turn shows up', async () => {
    const { ctx, turns } = makeSlice(() => [MAIN])
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce(page([['m-1', MAIN, 9]], 100, 5) as never)
    await turns.loadTurnHistory('s1')
    expect(call).toHaveBeenCalledTimes(1)

    call.mockResolvedValueOnce(page([['e-0', HIDDEN, 8]], 100, 10) as never)
    call.mockResolvedValueOnce(page([['e-1', HIDDEN, 7]], 100, 15) as never)
    call.mockResolvedValueOnce(page([['m-0', MAIN, 6]], 100, 20) as never)

    await turns.loadTurnHistory('s1', true)

    expect(call).toHaveBeenCalledTimes(4)
    expect(turns.filteredTurnSummaries.value.map((t) => t.turnId)).toEqual(['m-0', 'm-1'])
    turns.stopDurationTimer()
  })

  it('stops after a bounded number of pages and stays paginatable when everything is unchecked', async () => {
    const { ctx, turns } = makeSlice(() => [MAIN])
    const call = vi
      .spyOn(ctx.apiClient, 'call')
      .mockImplementation((async (_op: string, params: { skip: number }) =>
        page([[`e-${params.skip}`, HIDDEN, 100 - params.skip]], 100_000, params.skip + 5)) as never)

    await turns.loadTurnHistory('s1')

    // 有上限（不能无限往下拉），但明显多于旧实现的 3 页
    expect(call.mock.calls.length).toBeGreaterThan(3)
    expect(call.mock.calls.length).toBeLessThanOrEqual(20)
    expect(turns.filteredTurnSummaries.value).toHaveLength(0)
    // 游标照常前进、hasMoreTurns 仍为 true ⇒ 下一次点击能接着往前翻
    expect(turns.hasMoreTurns.value).toBe(true)
    turns.stopDurationTimer()
  })

  it('does not keep paging when the timeline already holds a visible turn', async () => {
    const { ctx, turns } = makeSlice(() => [MAIN])
    // 实时卡片（还没落库）已经让屏幕不空了
    turns.handleTurnStart(msg('turn_start', {}, 'live-1'), MAIN)
    const call = vi.spyOn(ctx.apiClient, 'call')
    call.mockResolvedValueOnce(page([['e-0', HIDDEN, 5]], 100, 5) as never)

    await turns.loadTurnHistory('s1')

    expect(call).toHaveBeenCalledTimes(1)
    expect(turns.filteredTurnSummaries.value.map((t) => t.turnId)).toEqual(['live-1'])
    turns.stopDurationTimer()
  })
})
