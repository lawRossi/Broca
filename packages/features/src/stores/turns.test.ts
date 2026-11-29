// C02/C12: turn_end is authoritative. Late streaming chunks may append content
// but must never drag a completed turn back into an in-progress status.
import { describe, expect, it } from 'vitest'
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
