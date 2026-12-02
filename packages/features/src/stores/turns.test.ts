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

  it('test_reconcile_is_read_only_and_never_reactivates_terminal_card', async () => {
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

    await turns.reconcileActiveTurns()

    expect(turns.turnSummaries.value[0]!.status).toBe('error')
    const terminal = turns.turnSummaries.value[1]!
    expect(terminal.isActive).toBe(false)
    expect(terminal.status).toBe('completed')
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]![0]).toBe('getSessionTurns')
    expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's1', skip: 0, execution_id: 'exec-1' })
    turns.stopDurationTimer()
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
