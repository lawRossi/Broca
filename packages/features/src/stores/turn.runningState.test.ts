// Turn-card live state regressions (main-branch parity):
//  1. `step_start` / `step_end` must reach the turn slice in **every** session, not only
//     in orchestration ones — otherwise `currentTool` is never cleared and the card is
//     stuck on 「当前调用」 while the model is actually thinking.
//  2. Reasoning chunks of one LLM call (same `message_id`) must accumulate; the per-turn
//     "last response id" tracker has to be updated on `agent_response` too, otherwise
//     every chunk is treated as a brand-new response and only the last fragment survives.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { messageEvent, providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { Message } from '@broca/protocol'
import { useChatStore } from './chat.ts'
import { setNavigationHooks, resetNavigationHooks } from './context.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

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
    ['getSessionAgents', [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }]],
    ['getAgentConfig', { agent_id: 'a-main', config_content: {} }],
    ['getSessionMessages', { total: 0, messages: [] }],
    ['getSessionTurns', { total: 0, turns: [] }],
    ['getRunnerStatus', { status: 'alive' }],
  ])
  vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!api.has(op)) throw new Error(`unexpected op: ${op}`)
    return api.get(op)
  }) as never)
  return useChatStore()
}

function msg(type: string, data: Record<string, unknown> = {}, extra: Partial<Message> = {}): Message {
  return {
    message_id: `m-${type}-${Math.random().toString(16).slice(2, 8)}`,
    message_type: type as Message['message_type'],
    role: 'assistant',
    timestamp: new Date().toISOString(),
    sender_id: 'a-main',
    turn_id: 't-1',
    data,
    ...extra,
  } as Message
}

/** One streamed `agent_response` chunk of the LLM call identified by `messageId`. */
function chunk(messageId: string, index: number, text: { content?: string; reasoning?: string }): Message {
  return msg(
    'agent_response',
    {
      content: JSON.stringify({
        content: text.content ?? '',
        reasoning_content: text.reasoning ?? '',
        index,
      }),
    },
    { message_id: messageId },
  )
}

function startTurn(chat: ReturnType<typeof useChatStore>) {
  ctx.emitEvent(messageEvent.name, msg('turn_start'))
  return () => chat.turnSummaries[0]!
}

beforeEach(() => {
  routeSessionId.value = 's-1'
})
afterEach(() => {
  resetNavigationHooks()
})

describe('turn card live state — step boundaries', () => {
  it('counts steps and clears 当前调用 on step_end in a normal (non-orchestration) session', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-1' }))
    expect(turn().totalSteps).toBe(1)

    ctx.emitEvent(
      messageEvent.name,
      msg('tool_call', {
        tool_call_id: 'tc-1',
        tool_name: 'read_file',
        arguments: { path: 'a.ts' },
      }),
    )
    expect(turn().currentTool).toBe('read_file')
    expect(turn().status).toBe('calling_tool')

    ctx.emitEvent(messageEvent.name, msg('step_end', { step_id: 's-1' }))
    expect(turn().currentTool).toBeNull()
  })

  it('keeps the step count in orchestration sessions as well', async () => {
    const chat = boot()
    await chat.doConnect()
    chat.isAgentOrchestration = true
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-1' }))
    ctx.emitEvent(messageEvent.name, msg('tool_call', { tool_call_id: 'tc-1', tool_name: 'bash' }))
    ctx.emitEvent(messageEvent.name, msg('step_end', { step_id: 's-1' }))

    expect(turn().totalSteps).toBe(1)
    expect(turn().currentTool).toBeNull()
  })
})

// 用户可见症状回归：turn 卡片的「步骤」曾经显示成实际的两倍。
//
// 根因在投递层（会话订阅与通用 `message` 总线在传输层是**同一个频道**，
// `subscriptionChannel(sessionId) === MESSAGE_CHANNEL`，两端一致），
// 由 `realtime.test.ts` 的「一条线上消息只投递给通用总线一次」守住。
//
// 这里守的是**症状**：走生产的完整 bootstrap 路径（含会话订阅），确认计数器、
// 正文折进都对。注意它单独**不能**证明根因修好了 —— `totalSteps` 自己有
// `step_id` 幂等守卫，重复投递会被吞掉，所以根因回归时这些用例照样是绿的。
// 上面的老用例只调 `doConnect()`（没有会话订阅），同样覆盖不到订阅这条路径。
describe('turn card live state — 一条线上消息只处理一次（含会话订阅）', () => {
  async function bootSubscribed() {
    const chat = boot()
    await chat.autoConnectAndSubscribe()
    return chat
  }

  afterEach(() => {
    // bootstrap 起了时长定时器与 runner 轮询，用例结束必须停掉。
  })

  it('一条 step_start 只算一步', async () => {
    const chat = await bootSubscribed()
    expect(chat.subscriptionCounts).toEqual({ 's-1': 1 }) // 服务端 join 不能因为修复而丢失
    ctx.emitEvent(messageEvent.name, msg('turn_start'))
    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-1' }))

    expect(chat.turnSummaries[0]?.totalSteps).toBe(1)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('三步就是三步，不翻倍', async () => {
    const chat = await bootSubscribed()
    ctx.emitEvent(messageEvent.name, msg('turn_start'))
    for (const stepId of ['s-1', 's-2', 's-3']) {
      ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: stepId }))
      ctx.emitEvent(messageEvent.name, msg('step_end', { step_id: stepId }))
    }

    expect(chat.turnSummaries[0]?.totalSteps).toBe(3)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('同一次 LLM 调用的正文只折进卡片一次', async () => {
    const chat = await bootSubscribed()
    ctx.emitEvent(messageEvent.name, msg('turn_start'))
    ctx.emitEvent(messageEvent.name, chunk('call-1', 0, { content: '你好' }))

    expect(chat.turnSummaries[0]?.finalResponse).toBe('你好')
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('计数器本身对重复投递幂等（同一个 step_id 只算一步）', async () => {
    const chat = boot()
    await chat.doConnect()
    ctx.emitEvent(messageEvent.name, msg('turn_start'))
    const step = msg('step_start', { step_id: 's-dup' })

    // 传输层重放 / 监听器重复绑定都可能把同一条消息送来两遍。
    ctx.emitEvent(messageEvent.name, step)
    ctx.emitEvent(messageEvent.name, step)
    expect(chat.turnSummaries[0]?.totalSteps).toBe(1)

    // 不同的 step 照常累加。
    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-next' }))
    expect(chat.turnSummaries[0]?.totalSteps).toBe(2)
  })
})

describe('turn card live state — reasoning accumulation', () => {
  it('accumulates every reasoning chunk of the same LLM call', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mr-1', 0, { reasoning: '先看' }))
    ctx.emitEvent(messageEvent.name, chunk('mr-1', 1, { reasoning: '一下' }))
    ctx.emitEvent(messageEvent.name, chunk('mr-1', 2, { reasoning: '文件' }))

    expect(turn().reasoningContent).toBe('先看一下文件')
    expect(turn().status).toBe('thinking')
  })

  it('restarts reasoning for a new LLM call and drops it when content starts', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mr-1', 0, { reasoning: '旧思考' }))
    expect(turn().reasoningContent).toBe('旧思考')

    // tool call ends the thinking phase of this call
    ctx.emitEvent(messageEvent.name, msg('tool_call', { tool_call_id: 'tc-1', tool_name: 'bash' }))
    expect(turn().reasoningContent).toBe('')

    // a brand-new LLM call starts its own reasoning stream
    ctx.emitEvent(messageEvent.name, chunk('mr-2', 0, { reasoning: '新思考' }))
    expect(turn().reasoningContent).toBe('新思考')

    // answering content ends it again
    ctx.emitEvent(messageEvent.name, chunk('mr-2', 1, { content: '答案是 42' }))
    expect(turn().reasoningContent).toBe('')
    expect(turn().finalResponse).toBe('答案是 42')
    expect(turn().status).toBe('thinking')
  })

  it('is idempotent when a chunk is re-delivered', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    const replay = chunk('mr-1', 0, { reasoning: '一次' })
    ctx.emitEvent(messageEvent.name, replay)
    ctx.emitEvent(messageEvent.name, replay)

    expect(turn().reasoningContent).toBe('一次')
  })
})

describe('turn card live state — 当前调用文件路径归属', () => {
  function tool(id: string, toolName: string, path?: string): Message {
    return msg('tool_call', {
      tool_call_id: id,
      tool_name: toolName,
      ...(path === undefined ? {} : { arguments: JSON.stringify({ path }) }),
    })
  }

  it('一轮内后续文件工具不会覆盖当前调用的路径，同 id 的正式消息能补上预览缺失的路径', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    // write_file 的预览没有 arguments；此时另一文件调用带着自己的 path 先到。
    ctx.emitEvent(messageEvent.name, tool('tc-a', 'write_file'))
    ctx.emitEvent(messageEvent.name, tool('tc-b', 'read_file', '/repo/b.ts'))
    expect(turn().currentTool).toBe('write_file')
    expect(turn().currentFilePath).toBeNull()

    // 同一 write_file 调用的正式消息到达，才允许写入路径。
    ctx.emitEvent(messageEvent.name, tool('tc-a', 'write_file', '/repo/a.ts'))
    expect(turn().currentFilePath).toBe('/repo/a.ts')
  })

  it('step 切换后新调用的预览不会挂上上一步的路径', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-1' }))
    ctx.emitEvent(messageEvent.name, tool('tc-a', 'write_file', '/repo/step1.ts'))
    expect(turn().currentFilePath).toBe('/repo/step1.ts')

    ctx.emitEvent(messageEvent.name, msg('step_end', { step_id: 's-1' }))
    ctx.emitEvent(messageEvent.name, msg('step_start', { step_id: 's-2' }))
    ctx.emitEvent(messageEvent.name, tool('tc-c', 'write_file'))
    expect(turn().currentTool).toBe('write_file')
    expect(turn().currentFilePath).toBeNull()

    ctx.emitEvent(messageEvent.name, tool('tc-c', 'write_file', '/repo/step2.ts'))
    expect(turn().currentFilePath).toBe('/repo/step2.ts')
  })
})

// ===== 卡片正文（agent response）的实时语义 =====
// 期望：卡片永远只展示**当前这次 LLM 调用**的流式输出 ——
//   同一 message_id（同一次调用）的增量拼接；
//   不同 / 未知 message_id（新调用、刷新后新调用）一律覆盖，绝不累加。
function backendTurn(overrides: Record<string, unknown> = {}) {
  return {
    turn_id: 't-1',
    sequence_number: 1,
    agent_id: 'a-main',
    agent_name: 'Main',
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
    is_active: true,
    ...overrides,
  }
}

/** 覆盖 `call` 实现，让 `getSessionTurns` 返回指定 snapshot。 */
function stubTurnHistory(turns: Array<Record<string, unknown>>) {
  const api = new Map<string, unknown>([
    ['getSessionAgents', [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }]],
    ['getAgentConfig', { agent_id: 'a-main', config_content: {} }],
    ['getSessionMessages', { total: 0, messages: [] }],
    ['getSessionTurns', { total: turns.length, turns, next_skip: turns.length }],
    ['getRunnerStatus', { status: 'alive' }],
  ])
  vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!api.has(op)) throw new Error(`unexpected op: ${op}`)
    return api.get(op)
  }) as never)
}

describe('turn card live response — 覆盖 / 拼接', () => {
  it('appends deltas of one LLM call', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mc-1', 0, { content: '第一' }))
    ctx.emitEvent(messageEvent.name, chunk('mc-1', 1, { content: '段' }))

    expect(turn().finalResponse).toBe('第一段')
  })

  it('overwrites the card when a new LLM call (new message_id) starts', async () => {
    const chat = boot()
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mc-1', 0, { content: '调用的想法' }))
    ctx.emitEvent(messageEvent.name, msg('tool_call', { tool_call_id: 'tc-1', tool_name: 'bash' }))
    ctx.emitEvent(messageEvent.name, chunk('mc-2', 0, { content: '最终答案' }))

    expect(turn().finalResponse).toBe('最终答案')
  })

  it('still appends the same call after a same-session turn-history refresh', async () => {
    const chat = boot()
    chat.sessionId = 's-1'
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mc-1', 0, { content: '第一' }))
    // 流式过程中同会话刷新 turn 历史（切显示模式 / 重连 / undo 后的重载）。
    stubTurnHistory([])
    await chat.loadTurnHistory('s-1')
    expect(turn().finalResponse).toBe('第一')

    ctx.emitEvent(messageEvent.name, chunk('mc-1', 1, { content: '段' }))
    expect(turn().finalResponse).toBe('第一段')
  })

  it('does not accumulate a new call on top of text kept across a same-session refresh', async () => {
    const chat = boot()
    chat.sessionId = 's-1'
    await chat.doConnect()
    const turn = startTurn(chat)

    ctx.emitEvent(messageEvent.name, chunk('mc-1', 0, { content: '上一次调用' }))
    stubTurnHistory([])
    await chat.loadTurnHistory('s-1')
    expect(turn().finalResponse).toBe('上一次调用')

    ctx.emitEvent(messageEvent.name, chunk('mc-2', 0, { content: '新调用' }))
    expect(turn().finalResponse).toBe('新调用')
  })

  it('overwrites a card restored from history when a new call streams in', async () => {
    // 刷新页面：本地卡片不存在，卡片正文来自后端落库的最后一次调用。
    const chat = boot()
    chat.sessionId = 's-1'
    await chat.doConnect()
    stubTurnHistory([backendTurn({ final_response: '已落库的答案' })])
    await chat.loadTurnHistory('s-1')

    const card = () => chat.turnSummaries.find((t) => t.turnId === 't-1')!
    expect(card().finalResponse).toBe('已落库的答案')

    // 进行中的那次调用继续流式输出 → 覆盖，而不是接在落库文本后面。
    ctx.emitEvent(messageEvent.name, chunk('mc-9', 0, { content: '这次调用' }))
    expect(card().finalResponse).toBe('这次调用')
  })
})
