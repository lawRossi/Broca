import { describe, expect, it } from 'vitest'
import { compareTurnOrder, isTurnInProgress, turnEndTime } from './turnsSlice.ts'
import type { TurnSummary } from './turnsSlice.ts'

/**
 * 简洁模式时间线排序的**唯一**规则（store 与 `MessageList` 共用）：
 * 进行中卡片永远在最后，其余按结束时间升序，轮次号只做 tie-break。
 */
function turn(overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
    turnId: 'turn-1',
    sequenceNumber: 1,
    agentId: 'a1',
    agentName: 'Agent',
    userMessage: null,
    userMessages: [],
    userMessageFromAgent: [],
    status: 'completed',
    currentTool: null,
    currentFilePath: null,
    currentTodoList: [],
    totalDuration: 10,
    totalSteps: 1,
    toolCallStats: [],
    finalResponse: '',
    reasoningContent: '',
    isActive: false,
    startedAt: 1_000,
    createdAt: '1970-01-01T00:00:01Z',
    lastMessageId: null,
    changedFiles: null,
    errorMessage: null,
    errorSeverity: null,
    recoveryHint: null,
    userFiles: null,
    ...overrides,
  }
}

const ids = (turns: TurnSummary[]) => [...turns].sort(compareTurnOrder).map((t) => t.turnId)

describe('turn ordering (compareTurnOrder)', () => {
  it('treats every non-terminal status as in progress', () => {
    expect(isTurnInProgress(turn({ status: 'active', isActive: true }))).toBe(true)
    expect(isTurnInProgress(turn({ status: 'thinking', isActive: false }))).toBe(true)
    expect(isTurnInProgress(turn({ status: 'calling_tool', isActive: false }))).toBe(true)
    expect(isTurnInProgress(turn({ status: 'completed', isActive: false }))).toBe(false)
    expect(isTurnInProgress(turn({ status: 'error', isActive: false }))).toBe(false)
  })

  it('derives the end time from start + duration', () => {
    expect(turnEndTime(turn({ startedAt: 1_000, totalDuration: 2.5 }))).toBe(3_500)
    expect(turnEndTime(turn({ status: 'error', startedAt: 1_000, totalDuration: 0 }))).toBe(1_000)
    // 进行中的卡片没有结束时间（时长还在累加），排到最末由 +∞ 表达。
    expect(turnEndTime(turn({ status: 'active', isActive: true }))).toBe(Number.POSITIVE_INFINITY)
  })

  it('prefers the backend ended_at over start + duration', () => {
    // 历史 turn 的 `started_at` 可能为空 → `startedAt` 退化成「现在」，
    // `duration_seconds` 也可能为 null；此时排序必须靠 `ended_at`。
    const missingStart = turn({ startedAt: Date.now(), totalDuration: 0, endedAt: 5_000 })
    expect(turnEndTime(missingStart)).toBe(5_000)
    const both = turn({ startedAt: 1_000, totalDuration: 10, endedAt: 9_000 })
    expect(turnEndTime(both)).toBe(9_000)
  })

  it('sorts terminal turns by end time, not by sequence number', () => {
    const slowStartSlowEnd = turn({ turnId: 't-a', sequenceNumber: 1, startedAt: 1_000, totalDuration: 100 })
    const lateStartQuickEnd = turn({ turnId: 't-b', sequenceNumber: 2, startedAt: 2_000, totalDuration: 5 })
    expect(ids([slowStartSlowEnd, lateStartQuickEnd])).toEqual(['t-b', 't-a'])
    expect(ids([lateStartQuickEnd, slowStartSlowEnd])).toEqual(['t-b', 't-a'])
  })

  it('pins in-progress turns to the very end regardless of sequence', () => {
    const done = turn({ turnId: 't-done', sequenceNumber: 2, startedAt: 1_000, totalDuration: 1 })
    const running = turn({ turnId: 't-run', sequenceNumber: 1, status: 'active', isActive: true, startedAt: 500 })
    expect(ids([running, done])).toEqual(['t-done', 't-run'])
    // 多个进行中：先开始的在上面。
    const later = turn({ turnId: 't-run-2', sequenceNumber: 3, status: 'thinking', isActive: false, startedAt: 900 })
    expect(ids([running, done, later])).toEqual(['t-done', 't-run', 't-run-2'])
  })

  it('breaks end-time ties with the sequence number', () => {
    const first = turn({ turnId: 't-1', sequenceNumber: 1, startedAt: 5_000, totalDuration: 5 })
    const second = turn({ turnId: 't-2', sequenceNumber: 2, startedAt: 2_000, totalDuration: 8 })
    expect(ids([second, first])).toEqual(['t-1', 't-2'])
    expect(ids([first, second])).toEqual(['t-1', 't-2'])
  })
})
