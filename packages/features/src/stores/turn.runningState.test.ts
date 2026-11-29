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
