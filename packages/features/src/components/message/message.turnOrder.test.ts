import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { Message } from '@broca/protocol'
import MessageList from './MessageList.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'

/**
 * 简洁模式 turn 卡片排序（回归）：
 *   1. 所有「进行中」卡片一律压到最后；
 *   2. 其余状态的卡片按**结束时间**排（开始 + 时长），而不是创建时间 / 轮次号。
 *
 * 旧实现按 `createdAt` 排：并行 Agent、非阻塞注入、多端并发时「先创建、后结束」的一轮
 * 会排在「后创建、先结束」的一轮下面；进行中的卡片也可能被后来结束的历史卡片挤到中间。
 */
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
    totalSteps: 1,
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

/** ISO timestamp for an epoch-ms value (turn times are built from epoch ms). */
const iso = (ms: number) => new Date(ms).toISOString()

/**
 * 三个 turn 故意让「创建顺序」「轮次号」「结束时间」三者互相冲突：
 *
 * | turn | 轮次号 | 开始时间 | 结束时间 |
 * |------|--------|----------|----------|
 * | A    | 1      | 最早     | 最晚（但仍已结束） |
 * | B    | 2      | 居中     | 最早     |
 * | live | 3      | 最晚     | 进行中（+∞） |
 */
const turnA = turn({
  turnId: 't-a',
  sequenceNumber: 1,
  status: 'completed',
  startedAt: 1_000_000,
  totalDuration: 100,
  createdAt: iso(1_000_000),
})
const turnB = turn({
  turnId: 't-b',
  sequenceNumber: 2,
  status: 'error',
  startedAt: 1_002_000,
  totalDuration: 5,
  createdAt: iso(1_002_000),
})
const liveTurn = turn({
  turnId: 't-live',
  sequenceNumber: 3,
  status: 'active',
  isActive: true,
  startedAt: 1_200_000,
  totalDuration: 0,
  createdAt: iso(1_200_000),
  finalResponse: '',
})

/** 时间线关键节点（ms）：t-a 1_000_000→1_100_000，t-b 1_002_000→1_007_000，live 1_200_000→∞。 */
const DURING_B = 1_004_000
const DURING_A = 1_050_000
const BETWEEN_A_AND_LIVE = 1_150_000
const DURING_LIVE = 1_300_000

/** Rendered row order: turn ids and standalone message ids, in DOM order. */
function renderedOrder(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper
    .findAll('.broca-message-list__items > *')
    .map((node) => node.attributes('data-turn-id') ?? node.attributes('data-message-id') ?? '?')
}

function mountConcise(turns: TurnSummary[], messages: Message[] = []): ReturnType<typeof mount> {
  return mount(MessageList, { props: { messages, turns, displayMode: 'concise' } })
}

describe('concise mode turn card ordering', () => {
  it('orders terminal cards by end time and pins in-progress cards to the end', () => {
    // 输入顺序故意与期望顺序不一致（store 保证不了，视图层必须自己排）。
    const wrapper = mountConcise([liveTurn, turnA, turnB])
    expect(renderedOrder(wrapper)).toEqual(['t-b', 't-a', 't-live'])
  })

  it('keeps the in-progress card at the end even when it was created first', () => {
    const earlyLive = turn({
      turnId: 't-live',
      sequenceNumber: 1,
      status: 'calling_tool',
      isActive: true,
      startedAt: 10,
      totalDuration: 0,
      createdAt: iso(10),
    })
    const wrapper = mountConcise([earlyLive, turnA, turnB])
    expect(renderedOrder(wrapper)).toEqual(['t-b', 't-a', 't-live'])
  })

  it('treats every non-terminal status as in progress', () => {
    for (const status of ['active', 'thinking', 'calling_tool'] as const) {
      const running = turn({ turnId: 't-run', status, isActive: false, startedAt: 10, createdAt: iso(10) })
      const wrapper = mountConcise([running, turnA, turnB])
      expect(renderedOrder(wrapper)).toEqual(['t-b', 't-a', 't-run'])
    }
  })

  it('falls back to sequence number when two cards end at the same moment', () => {
    // 两轮都在 10_000 结束（t-1：5_000+5s，t-2：2_000+8s）→ tie-break 用轮次号，
    // 与输入顺序无关。
    const tie1 = turn({ turnId: 't-1', sequenceNumber: 1, startedAt: 5_000, totalDuration: 5 })
    const tie2 = turn({ turnId: 't-2', sequenceNumber: 2, startedAt: 2_000, totalDuration: 8 })
    expect(renderedOrder(mountConcise([tie2, tie1]))).toEqual(['t-1', 't-2'])
    expect(renderedOrder(mountConcise([tie1, tie2]))).toEqual(['t-1', 't-2'])
  })

  it('uses the backend end time even when the start time is missing', () => {
    // `started_at` 为空时 store 用「现在」兜底、`duration_seconds` 也可能为 null：
    // 只有 `ended_at` 能让历史卡片的排序正确（否则它会莫名其妙跳到最末）。
    const legacy = turn({
      turnId: 't-legacy',
      sequenceNumber: 9,
      status: 'completed',
      startedAt: Date.now(),
      totalDuration: 0,
      endedAt: 3_000,
      createdAt: iso(3_000),
    })
    expect(renderedOrder(mountConcise([legacy, turnA, turnB]))).toEqual(['t-legacy', 't-b', 't-a'])
  })

  it('attaches a standalone error message below the card it belongs to', () => {
    // 消息在 t-b 运行期间产生（t-b：1_002_000 → 1_007_000）。卡片按结束时间排在 t-a
    // 之前；如果按全局时间戳插队（1_004_000 < 1_007_000），这条错误会跑到 t-b 卡片
    // **上方** —— 看起来像错误发生在本轮开始之前。正确位置是紧跟 t-b 卡片之后。
    const duringB: Message = {
      message_id: 'err-during-b',
      message_type: 'agent_error',
      role: 'assistant',
      timestamp: iso(DURING_B),
      data: { content: 'boom' },
    }
    expect(renderedOrder(mountConcise([liveTurn, turnA, turnB], [duringB]))).toEqual([
      't-b',
      'err-during-b',
      't-a',
      't-live',
    ])
  })

  it('attaches late messages to the turn that was running when they arrived', () => {
    // t-b 已结束（1_007_000），live 还没开始（1_200_000）：这条只落在 t-a 的区间里。
    const duringA: Message = {
      message_id: 'err-during-a',
      message_type: 'error',
      role: 'system',
      timestamp: iso(DURING_A),
      data: { content: 'context compressed' },
    }
    expect(renderedOrder(mountConcise([liveTurn, turnA, turnB], [duringA]))).toEqual([
      't-b',
      't-a',
      'err-during-a',
      't-live',
    ])
  })

  it('attaches gap messages to the turn that just ended', () => {
    // 落在 t-a 结束（1_100_000）之后、live 开始（1_200_000）之前：归属刚刚结束的 t-a
    // （而不是更早结束的 t-b）。
    const gap: Message = {
      message_id: 'sys-gap',
      message_type: 'agent_system_message',
      role: 'system',
      timestamp: iso(BETWEEN_A_AND_LIVE),
      data: { content: '上下文已压缩' },
    }
    expect(renderedOrder(mountConcise([liveTurn, turnA, turnB], [gap]))).toEqual(['t-b', 't-a', 'sys-gap', 't-live'])
  })

  it('places messages raised during an in-progress turn below the pinned card', () => {
    // 进行中的卡片压在最末，它的错误/系统消息必须跟着沉到最末，而不是浮在卡片上方。
    const duringLive = [
      {
        message_id: 'sys-live',
        message_type: 'agent_system_message',
        role: 'system',
        timestamp: iso(DURING_LIVE),
        data: { content: '记忆已更新' },
      } as Message,
      {
        message_id: 'err-live',
        message_type: 'agent_error',
        role: 'assistant',
        timestamp: iso(DURING_LIVE + 1_000),
        data: { content: 'boom' },
      } as Message,
    ]
    // live 的区间是 [1_200_000, ∞)，两条都落在里面 → 都排在卡片下方。
    expect(renderedOrder(mountConcise([liveTurn, turnA, turnB], duringLive))).toEqual([
      't-b',
      't-a',
      't-live',
      'sys-live',
      'err-live',
    ])
  })

  it('keeps messages that predate every card in timestamp order at the top', () => {
    const orphanA: Message = {
      message_id: 'sys-early',
      message_type: 'agent_system_message',
      role: 'system',
      timestamp: iso(100),
      data: { content: 'session started' },
    }
    const orphanB: Message = {
      message_id: 'err-early',
      message_type: 'agent_error',
      role: 'assistant',
      timestamp: iso(200),
      data: { content: 'connect failed' },
    }
    expect(renderedOrder(mountConcise([liveTurn, turnA, turnB], [orphanB, orphanA]))).toEqual([
      'sys-early',
      'err-early',
      't-b',
      't-a',
      't-live',
    ])
  })
})
