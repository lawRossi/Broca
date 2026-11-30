// R3.4 coverage backfill — chat store composition (17.3%): event fan-out to the
// permission/turn/runner slices, session bootstrap per display mode, and the
// send/abort/cleanup lifecycle. Everything runs against the in-memory platform.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  crewEvent,
  messageEvent,
  permissionRequestEvent,
  requestResolvedEvent,
  toolCallEvent,
  resetPlatformForTests,
  providePlatform,
  socketLifecycleEvents,
  socketMessageEvents,
} from '@broca/protocol'
import type { Message } from '@broca/protocol'
import { useChatStore } from './chat.ts'
import { useAgentStore } from './agent.ts'
import { useRealtimeStore } from './realtime.ts'
import { setNavigationHooks, resetNavigationHooks } from './context.ts'
import { DISPLAY_MODE_KEY } from './preferences.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

const AGENT_RESPONSE = socketMessageEvents.agent_response.name
const TURN_START = socketMessageEvents.turn_start.name
const TURN_END = socketMessageEvents.turn_end.name
const COMMAND_RESULT = socketMessageEvents.command_result.name
const CONNECT = socketLifecycleEvents.connect.name
const DISCONNECT = socketLifecycleEvents.disconnect.name

function msg(type: string, data: Record<string, unknown> = {}, extra: Partial<Message> = {}): Message {
  return {
    message_id: `m-${type}-${Math.random().toString(16).slice(2, 8)}`,
    message_type: type as Message['message_type'],
    role: 'assistant',
    timestamp: new Date().toISOString(),
    sender_id: 'a-main',
    data,
    ...extra,
  } as Message
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let ctx: TestPlatform
// a real ref so `urlSessionId` (a computed over the navigation hook) actually invalidates
let routeSessionId = ref('')
let width = 1280
let resizeHandlers: Array<() => void> = []

function boot(initialWidth = 1280) {
  resetPlatformForTests()
  setActivePinia(createPinia())
  ctx = createTestPlatform()
  providePlatform(ctx)
  routeSessionId = ref('')
  width = initialWidth
  resizeHandlers = []
  setNavigationHooks({
    sessionId: () => routeSessionId.value,
    navigate: () => {},
    viewportWidth: () => width,
    onResize: (handler) => {
      resizeHandlers.push(handler)
      return () => {
        resizeHandlers = resizeHandlers.filter((h) => h !== handler)
      }
    },
  })
  const api = new Map<string, unknown>([
    ['getSessionAgents', [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }]],
    ['getAgentConfig', { agent_id: 'a-main', config_content: {} }],
    ['getSessionMessages', { total: 0, messages: [] }],
    ['getSessionTurns', { total: 0, turns: [] }],
    ['getRunnerStatus', { status: 'alive' }],
  ])
  const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!api.has(op)) throw new Error(`unexpected op: ${op}`)
    return api.get(op)
  }) as never)
  return { chat: useChatStore(), agents: useAgentStore(), call }
}

describe('chat store — layout + message state', () => {
  beforeEach(() => {
    boot()
  })
  afterEach(() => {
    resetNavigationHooks()
    vi.useRealTimers()
  })

  it('toggles the three per-message panels without clearing their siblings', () => {
    const { chat } = boot()
    chat.messages.push(msg(AGENT_RESPONSE))
    const id = chat.messages[0]!.message_id

    chat.toggleToolParameters(id)
    expect(chat.messageStates.get(id)).toEqual({ showParameters: true, showResult: false, showReasoning: false })
    chat.toggleToolResult(id)
    expect(chat.messageStates.get(id)).toMatchObject({ showParameters: true, showResult: true })
    chat.toggleReasoning(id)
    expect(chat.messageStates.get(id)).toMatchObject({ showReasoning: true })
    chat.toggleToolParameters(id)
    expect(chat.messageStates.get(id)).toMatchObject({ showParameters: false })
  })

  it('sidebars are mutually exclusive and mobile layout starts collapsed', () => {
    const { chat } = boot()
    // Desktop keeps both sidebars; turning one *on* closes the other.
    chat.init()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, true])
    chat.showLeftSidebar = false
    chat.showRightSidebar = false
    chat.toggleRightSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, true])
    chat.toggleRightSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, false])
    chat.toggleLeftSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, false])
  })

  it('移动端初始两侧栏都收起，切换时最多只有一侧浮层打开', () => {
    // 用 iPhone 视口创建 store：首帧就必须收起，不能等 onMounted 才收起。
    const { chat } = boot(390)
    expect([chat.isMobile, chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, false, false])
    chat.init()
    expect([chat.isMobile, chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, false, false])

    chat.toggleLeftSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, false])
    chat.toggleRightSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, true])
    chat.toggleRightSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, false])

    // 异常的双开状态点一次开关也必须彻底收起，不能留下一个挡住聊天区。
    chat.showLeftSidebar = true
    chat.showRightSidebar = true
    chat.toggleLeftSidebar()
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, false])
  })

  it('init tracks the viewport and restores both sidebars on desktop', () => {
    const { chat } = boot()
    chat.init()
    expect(resizeHandlers).toHaveLength(1)
    expect(chat.isMobile).toBe(false) // 1280px desktop → not mobile

    width = 800
    resizeHandlers[0]!()
    expect(chat.isMobile).toBe(true)
    // 桌面 → 移动端：两侧栏一起收起，避免整屏浮层叠在聊天页上。
    expect([chat.showLeftSidebar, chat.showRightSidebar]).toEqual([false, false])
    // 移动端内部尺寸变化（横竖屏切换）保留用户已打开的那一侧。
    width = 700
    resizeHandlers[0]!()
    chat.toggleLeftSidebar()
    width = 760
    resizeHandlers[0]!()
    expect([chat.isMobile, chat.showLeftSidebar, chat.showRightSidebar]).toEqual([true, true, false])

    chat.toggleLeftSidebar()
    width = 1440
    resizeHandlers[0]!()
    expect(chat.isMobile).toBe(false)
    expect(chat.showLeftSidebar).toBe(true)
    expect(chat.showRightSidebar).toBe(true)
  })
})

describe('chat store — incoming message fan-out', () => {
  beforeEach(() => {
    boot()
  })
  afterEach(() => {
    resetNavigationHooks()
    vi.useRealTimers()
  })

  it('drops CLIENT_NOT_FOUND errors before they reach the list', async () => {
    const { chat } = boot()
    await chat.doConnect()
    ctx.emitEvent(messageEvent.name, msg('error', { error_code: 'CLIENT_NOT_FOUND' }))
    expect(chat.messages).toHaveLength(0)
  })

  it('routes turn_start/turn_end through agent status and the turn slice', async () => {
    const { chat, agents } = boot()
    agents.agents = [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' } as never]
    await chat.doConnect()

    ctx.emitEvent(messageEvent.name, msg(TURN_START, {}, { sender_id: 'a-main', turn_id: 't-1' }))
    expect(agents.getAgentById('a-main')?.status).toBe('running')

    ctx.emitEvent(messageEvent.name, msg(TURN_END, { status: 'completed' }, { sender_id: 'a-main', turn_id: 't-1' }))
    expect(agents.getAgentById('a-main')?.status).toBe('idle')
    expect(chat.turnSummaries[0]?.status).toBe('completed')
  })

  it('undo/redo command results drive the redo affordance and reload history', async () => {
    const { chat, call } = boot()
    await chat.doConnect()
    const historyCalls = () => call.mock.calls.filter(([op]) => op === 'getSessionMessages').length

    ctx.emitEvent(
      messageEvent.name,
      msg(COMMAND_RESULT, { command: 'undo', result: { code: 0 } }, { sender_id: 'a-main' }),
    )
    expect(chat.showRedoButton).toBe(true)
    expect(chat.redoReceiverId).toBe('a-main')

    ctx.emitEvent(
      messageEvent.name,
      msg(COMMAND_RESULT, { command: 'redo', result: { code: 0 } }, { sender_id: 'a-main' }),
    )
    expect(chat.showRedoButton).toBe(false)

    // a non-zero exit code is not a successful undo
    ctx.emitEvent(messageEvent.name, msg(COMMAND_RESULT, { command: 'undo', result: { code: 1 } }))
    expect(chat.showRedoButton).toBe(false)
    expect(historyCalls()).toBe(2) // undo + redo each reload history
  })

  it('clear_context keeps the notice, clear_history also refetches', async () => {
    const { chat, call } = boot()
    await chat.doConnect()
    const historyCalls = () => call.mock.calls.filter(([op]) => op === 'getSessionMessages').length

    ctx.emitEvent(messageEvent.name, msg(COMMAND_RESULT, { command: 'clear_context' }))
    expect(chat.messages).toHaveLength(1)
    expect(historyCalls()).toBe(0)

    ctx.emitEvent(messageEvent.name, msg(COMMAND_RESULT, { command: 'clear_history' }))
    expect(historyCalls()).toBe(1)
  })

  it('tool_call / agent_response mark the sender busy and clear stale redo', async () => {
    const { chat, agents } = boot()
    agents.agents = [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' } as never]
    await chat.doConnect()
    chat.showRedoButton = true

    // the busy flag comes from the type-specific transport event, not the generic `message` one
    ctx.emitEvent(
      toolCallEvent.name,
      msg('tool_call', { tool_call_id: 'tc-1', tool_name: 'read' }, { sender_id: 'a-main' }),
    )
    expect(agents.getAgentById('a-main')?.status).toBe('running')
    expect(chat.messages.some((m) => m.message_type === 'tool_call')).toBe(false)

    ctx.emitEvent(
      messageEvent.name,
      msg('tool_call', { tool_call_id: 'tc-2', tool_name: 'write' }, { sender_id: 'a-main' }),
    )
    expect(chat.showRedoButton).toBe(false)
    expect(chat.messages.some((m) => m.message_type === 'tool_call')).toBe(true)
  })

  it('permission + agent-query events open the dialogs, request_resolved closes them', async () => {
    const { chat } = boot()
    await chat.doConnect()

    ctx.emitEvent(
      permissionRequestEvent.name,
      msg('permission_request', {
        request_id: 'req-1',
        tool_name: 'shell',
        params: {},
        agent_id: 'a-main',
      }),
    )
    expect(chat.permissionDialog.visible).toBe(true)
    expect(chat.permissionDialog.requestId).toBe('req-1')

    ctx.emitEvent(
      requestResolvedEvent.name,
      msg('request_resolved', { request_id: 'req-1', resolved_type: 'permission' }),
    )
    expect(chat.permissionDialog.visible).toBe(false)

    ctx.emitEvent(
      socketMessageEvents.agent_query.name,
      msg('agent_query', {
        request_id: 'q-1',
        question: 'which?',
        options: ['a', 'b'],
      }),
    )
    expect(chat.agentQueryDialog.visible).toBe(true)
    expect(chat.agentQueryDialog.options).toEqual(['a', 'b'])
  })

  it('disconnect parks every agent, reconnect restores the previous statuses', async () => {
    const { chat, agents } = boot()
    agents.agents = [
      { agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'running' },
      { agent_id: 'a-2', name: 'Other', role: 'assistant', status: 'idle' },
    ] as never
    await chat.doConnect()

    ctx.emitEvent(DISCONNECT, {})
    expect(agents.agents.map((a) => a.status)).toEqual(['disconnected', 'disconnected'])

    agents.agents = [{ agent_id: 'a-3', name: 'New', role: 'assistant', status: 'disconnected' }] as never
    ctx.emitEvent(CONNECT, {})
    expect(agents.agents[0]?.status).toBe('idle')
  })
})

describe('chat store — send / abort / cleanup', () => {
  beforeEach(() => {
    boot()
  })
  afterEach(() => {
    resetNavigationHooks()
    vi.useRealTimers()
  })

  it('sendUserMessage is a no-op for empty input', async () => {
    const { chat } = boot()
    const emit = vi.spyOn(ctx.realtime, 'emit')
    await chat.sendUserMessage()
    await chat.sendUserMessage('   ')
    expect(emit).not.toHaveBeenCalled()
    expect(chat.messages).toHaveLength(0)
  })

  it('sendUserMessage resolves a leading @mention and clears the composer', async () => {
    const { chat, agents } = boot()
    agents.agents = [
      { agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' },
      { agent_id: 'a-code', name: 'Coder', role: 'code_assistant', status: 'idle' },
    ] as never
    const emit = vi.spyOn(ctx.realtime, 'emit')
    chat.input = '@Coder please fix'

    await chat.sendUserMessage()

    expect(chat.input).toBe('')
    expect(chat.messages[0]).toMatchObject({ message_type: 'user_message', receiver_id: 'a-code' })
    expect(chat.messages[0]!.data?.content).toBe('please fix')
    expect(emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        content: 'please fix',
        receiverId: 'a-code',
      }),
    )
  })

  it('sendUserMessage honours an explicit target and keeps the composer when prefilled', async () => {
    const { chat, agents } = boot()
    agents.agents = [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }] as never
    chat.input = 'draft'
    await chat.sendUserMessage('@Coder routed', 'a-code')
    expect(chat.input).toBe('draft')
    expect(chat.messages[0]!.receiver_id).toBe('a-code')
    expect(chat.messages[0]!.data?.content).toBe('@Coder routed')
  })

  it('sendUserMessage allows a files-only message and rejects a bare mention', async () => {
    const { chat, agents } = boot()
    agents.agents = [
      { agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' },
      { agent_id: 'a-code', name: 'Coder', role: 'code_assistant', status: 'idle' },
    ] as never
    const emit = vi.spyOn(ctx.realtime, 'emit')

    await chat.sendUserMessage('@Coder', undefined, [{ path: '/tmp/a.png' }])
    expect(chat.messages[0]!.data?.files).toEqual([{ path: '/tmp/a.png' }])
    expect(emit).toHaveBeenCalledTimes(1)

    chat.messages.splice(0)
    await chat.sendUserMessage('@Coder')
    expect(chat.messages).toHaveLength(0)
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('sendAbort only fires for a running agent', async () => {
    const { chat, agents } = boot()
    agents.agents = [
      { agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' },
      { agent_id: 'a-run', name: 'Runner', role: 'assistant', status: 'running' },
    ] as never
    const emit = vi.spyOn(ctx.realtime, 'emit')

    await chat.sendAbort('a-main')
    expect(emit).not.toHaveBeenCalled()

    await chat.sendAbort('a-run')
    expect(emit).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ receiverId: 'a-run' }))

    await chat.sendAbort()
    expect(emit).toHaveBeenCalledTimes(1)
  })
})

describe('chat store — session bootstrap', () => {
  beforeEach(() => {
    boot()
  })
  afterEach(() => {
    resetNavigationHooks()
    vi.useRealTimers()
  })

  it('autoConnectAndSubscribe does nothing without a route session', async () => {
    const { chat, call } = boot()
    await chat.autoConnectAndSubscribe()
    expect(call).not.toHaveBeenCalled()
    expect(chat.sessionId).toBe('')
  })

  it('concise mode loads turn history and starts the duration timer', async () => {
    const { chat, call } = boot()
    routeSessionId.value = 's-1'
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')

    await chat.autoConnectAndSubscribe('exec-1')

    expect(chat.sessionId).toBe('s-1')
    expect(chat.executionId).toBe('exec-1')
    expect(chat.displayMode).toBe('concise')
    expect(call.mock.calls.map(([op]) => op)).toContain('getSessionTurns')
    expect(call.mock.calls.map(([op]) => op)).not.toContain('getSessionMessages')
    expect(chat.runnerAlive).toBe(true)
    expect(chat.connectingSession).toBe(false)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('setDisplayMode persists the preference and skips reloading without a session', async () => {
    const { chat, call } = boot()
    await chat.setDisplayMode('detail')
    expect(chat.displayMode).toBe('detail')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    // 设置页可能在无会话时保存：只落盘，不用空 session_id 发请求。
    expect(call).not.toHaveBeenCalled()

    routeSessionId.value = 's-3'
    ctx.storage.set(DISPLAY_MODE_KEY, 'detail')
    await chat.autoConnectAndSubscribe()
    expect(chat.sessionId).toBe('s-3')
    call.mockClear()

    await chat.setDisplayMode('concise')
    expect(chat.displayMode).toBe('concise')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('concise')
    expect(call.mock.calls.map(([op]) => op)).toContain('getSessionTurns')
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('detail mode loads the flat message history instead', async () => {
    const { chat, call } = boot()
    routeSessionId.value = 's-2'
    ctx.storage.set(DISPLAY_MODE_KEY, 'detail')

    await chat.autoConnectAndSubscribe()

    expect(chat.displayMode).toBe('detail')
    expect(call.mock.calls.map(([op]) => op)).toContain('getSessionMessages')
    expect(call.mock.calls.map(([op]) => op)).not.toContain('getSessionTurns')
    chat.stopRunnerPolling()
  })

  it('re-bootstrapping the same session refetches, switching session resets state', async () => {
    const { chat, call } = boot()
    routeSessionId.value = 's-1'
    await chat.autoConnectAndSubscribe()
    const agentCalls = call.mock.calls.filter(([op]) => op === 'getSessionAgents').length

    // a settled bootstrap is not memoised (only *concurrent* calls are deduped), so a
    // re-entry refetches against the same session instead of leaving stale state
    await chat.autoConnectAndSubscribe()
    expect(call.mock.calls.filter(([op]) => op === 'getSessionAgents').length).toBe(agentCalls + 1)
    expect(chat.sessionId).toBe('s-1')

    chat.messages.push(msg('user_message', { content: 'stale' }))
    routeSessionId.value = 's-2'
    await chat.autoConnectAndSubscribe()
    expect(chat.sessionId).toBe('s-2')
    expect(chat.messages).toHaveLength(0)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('switching sessions releases the previous socket subscription', async () => {
    const { chat } = boot()
    routeSessionId.value = 's-1'
    await chat.autoConnectAndSubscribe()
    expect(chat.subscriptionCounts).toEqual({ 's-1': 1 })
    expect(ctx.handlers('subscription:s-1').size).toBe(1)

    routeSessionId.value = 's-2'
    await chat.autoConnectAndSubscribe()

    expect(chat.sessionId).toBe('s-2')
    expect(chat.subscriptionCounts).toEqual({ 's-2': 1 })
    expect(ctx.handlers('subscription:s-1').size).toBe(0)
    expect(ctx.handlers('subscription:s-2').size).toBe(1)

    // 切回旧会话时只能有一条订阅，不能因为历史残留重复计数。
    routeSessionId.value = 's-1'
    await chat.autoConnectAndSubscribe()
    expect(chat.subscriptionCounts).toEqual({ 's-1': 1 })
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('a late subscribe from an abandoned session is released immediately', async () => {
    const { chat } = boot()
    const realtime = useRealtimeStore()
    routeSessionId.value = 's-1'
    // 模拟 subscribe 在 await 期间才解析：句柄在切换之后才回到 bootstrap。
    const staleHandle = await realtime.subscribe('s-1')
    const gate = deferred<typeof staleHandle>()
    const originalSubscribe = realtime.subscribe.bind(realtime)
    const subscribeSpy = vi
      .spyOn(realtime, 'subscribe')
      .mockImplementation((sid, includeCrew) => (sid === 's-1' ? gate.promise : originalSubscribe(sid, includeCrew)))

    const first = chat.autoConnectAndSubscribe()
    await vi.waitFor(() => expect(subscribeSpy).toHaveBeenCalledWith('s-1', false))

    routeSessionId.value = 's-2'
    await chat.autoConnectAndSubscribe()
    // 这个 s-1 是测试为了模拟“迟到的句柄”手动订阅的，切换本身没有认知它。
    expect(chat.subscriptionCounts).toEqual({ 's-1': 1, 's-2': 1 })

    gate.resolve(staleHandle)
    await first

    expect(chat.subscriptionCounts).toEqual({ 's-2': 1 })
    expect(ctx.handlers('subscription:s-1').size).toBe(0)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('a failing bootstrap clears the session id and the connecting flag', async () => {
    const { chat } = boot()
    routeSessionId.value = 's-bad'
    // the transport, not the REST layer, is what aborts a bootstrap
    vi.spyOn(ctx.realtime, 'connect').mockRejectedValue(new Error('offline') as never)

    await chat.autoConnectAndSubscribe()
    expect(chat.sessionId).toBe('')
    expect(chat.connectingSession).toBe(false)
  })

  it('cleanup unsubscribes transport handlers and empties the store', async () => {
    const { chat } = boot()
    routeSessionId.value = 's-1'
    await chat.autoConnectAndSubscribe()
    chat.init()
    chat.messages.push(msg('user_message', { content: 'hi' }))
    chat.messageStates.set('x', { showParameters: true, showResult: false, showReasoning: false })
    chat.pendingChunks.set('x', [msg(AGENT_RESPONSE)])

    chat.cleanup()

    expect(chat.messages).toHaveLength(0)
    expect(chat.messageStates.size).toBe(0)
    expect(chat.pendingChunks.size).toBe(0)
    expect(chat.sessionId).toBe('')
    expect(chat.connectingSession).toBe(false)
    expect(chat.subscriptionCounts).toEqual({})
    expect(ctx.handlers('subscription:s-1').size).toBe(0)
    // Every handler this store registered is released: a remount must not stack
    // listeners (stacked `message` handlers duplicated streamed response text).
    expect(ctx.handlers(messageEvent.name).size).toBe(0)
    // the realtime store keeps its own connect/disconnect listener; chat's is gone
    expect(ctx.handlers(CONNECT).size).toBe(1)

    // …and a later connect re-binds exactly one listener for the message stream.
    await chat.doConnect()
    expect(ctx.handlers(messageEvent.name).size).toBe(1)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('cleanupSession clears state and releases the session subscription', async () => {
    const { chat, agents } = boot()
    routeSessionId.value = 's-1'
    await chat.autoConnectAndSubscribe()
    chat.messages.push(msg('user_message', { content: 'hi' }))
    // 回归：切换会话时旧的 turn 卡片必须一起清掉（detail 模式只换 messages）
    chat.turnSummaries.push({
      turnId: 't-1',
      sequenceNumber: 1,
      agentId: 'a-1',
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      status: 'completed',
      isActive: false,
    } as never)

    await chat.cleanupSession()

    expect(chat.messages).toHaveLength(0)
    expect(chat.turnSummaries).toHaveLength(0)
    expect(agents.agents).toHaveLength(0)
    expect(chat.sessionId).toBe('s-1')
    // 全局事件监听器仍可复用（切换后要继续接收消息），但按 session 的频道
    // 订阅必须释放，否则旧 session 会一直留在 realtime 的引用计数表里。
    expect(chat.subscriptionCounts).toEqual({})
    expect(ctx.handlers('subscription:s-1').size).toBe(0)
    expect(ctx.handlers(messageEvent.name).size).toBeGreaterThan(0)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('does not subscribe twice when the same bootstrap runs while connecting', async () => {
    const { chat, call } = boot()
    routeSessionId.value = 's-1'
    const first = chat.autoConnectAndSubscribe()
    const second = chat.autoConnectAndSubscribe()
    await Promise.all([first, second])
    expect(call.mock.calls.filter(([op]) => op === 'getSessionAgents')).toHaveLength(1)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('overlaps agents/connect/subscribe but waits for all before loading history', async () => {
    const { chat, call } = boot()
    routeSessionId.value = 's-parallel'
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')

    const agentsD = deferred<unknown>()
    const runnerD = deferred<unknown>()
    call.mockImplementation((async (op: string) => {
      if (op === 'getSessionAgents') return agentsD.promise
      if (op === 'getRunnerStatus') return runnerD.promise
      if (op === 'getSessionTurns') return { total: 0, turns: [] }
      if (op === 'getSessionMessages') return { total: 0, messages: [] }
      if (op === 'getAgentConfig') return { agent_id: 'a-main', config_content: {} }
      throw new Error(`unexpected op: ${op}`)
    }) as never)
    const connectSpy = vi.spyOn(ctx.realtime, 'connect')
    const subscribeSpy = vi.spyOn(ctx.realtime, 'subscribe')

    const bootstrap = chat.autoConnectAndSubscribe()
    await vi.waitFor(() => {
      expect(call.mock.calls.filter(([op]) => op === 'getSessionAgents')).toHaveLength(1)
      expect(connectSpy).toHaveBeenCalledTimes(1)
      expect(subscribeSpy).toHaveBeenCalledTimes(1)
    })
    // 两个远端请求仍挂着：历史加载必须等它们落地。串行实现会在 fetchAgents
    // 处卡住，连 connect/subscribe 都发不出，上面的 waitFor 就会超时。
    expect(call.mock.calls.filter(([op]) => op === 'getSessionTurns')).toHaveLength(0)

    agentsD.resolve([{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }])
    runnerD.resolve({ status: 'alive' })
    await bootstrap

    expect(call.mock.calls.filter(([op]) => op === 'getSessionTurns')).toHaveLength(1)
    expect(call.mock.calls.filter(([op]) => op === 'getRunnerStatus')).toHaveLength(1)
    chat.stopDurationTimer()
    chat.stopRunnerPolling()
  })

  it('a rejected parallel subscribe clears sessionId with no unhandled rejection', async () => {
    const { chat } = boot()
    routeSessionId.value = 's-fail'
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')
    // fetchAgents/fetchRunnerStatus 各自吞掉错误；subscribe 是并行组里真正会
    // reject 的一环，allSettled 必须把它转成 catch 以保证既有清理行为。
    // 注意 spy 的是 realtime slice 的 subscribe（doSubscribe await 的那一层），
    // 而不是 transport 的 ctx.realtime.subscribe（slice 内部同步赋值、不 await）。
    vi.spyOn(useRealtimeStore(), 'subscribe').mockRejectedValue(new Error('subscribe offline') as never)

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      await chat.autoConnectAndSubscribe()
      expect(chat.sessionId).toBe('')
      expect(chat.connectingSession).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toHaveLength(0)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('parseMention is delegated to the agent store', () => {
    const { chat, agents } = boot()
    agents.agents = [{ agent_id: 'a-code', name: 'Coder', role: 'code_assistant', status: 'idle' }] as never
    expect(chat.parseMention('@Coder hi')).toEqual({ targetAgentId: 'a-code', cleanText: 'hi' })
  })

  it('crew subscriptions are exposed for the crew screens', async () => {
    const { chat } = boot()
    const off = await chat.subscribeCrew('s-1')
    ctx.emitEvent(crewEvent.name, { crew_event: 'execution_updated', payload: {} })
    expect(ctx.handlers('subscription:crew:s-1').size).toBe(1)
    await off.unsubscribe()
  })
})

describe('chat store — orphan turn reconciliation', () => {
  function backendTurn(overrides: Record<string, unknown> = {}) {
    return {
      turn_id: 't-orphan',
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
      ...overrides,
    }
  }

  function stubTurns(call: ReturnType<typeof vi.spyOn>, turns: Record<string, unknown>[]) {
    const defaultImpl = call.getMockImplementation()!
    call.mockImplementation((async (op: string, params: unknown) => {
      if (op === 'getSessionTurns') return { total: turns.length, turns }
      return defaultImpl(op, params)
    }) as never)
  }

  it('test_connect_reconciles_stale_turn', async () => {
    const { chat, agents, call } = boot()
    agents.agents = [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }] as never
    await chat.doConnect()
    chat.sessionId = 's-orphan'
    ctx.emitEvent(messageEvent.name, msg(TURN_START, {}, { sender_id: 'a-main', turn_id: 't-orphan' }))
    expect(chat.turnSummaries[0]?.isActive).toBe(true)
    stubTurns(call, [
      backendTurn({
        is_active: false,
        ended_at: '2026-01-01T00:00:00Z',
        status: 'error',
        last_message_id: 'msg_orphan_end_t-orphan',
      }),
    ])

    ctx.emitEvent(CONNECT, {})

    await vi.waitFor(() => expect(chat.turnSummaries[0]?.status).toBe('error'))
    expect(chat.turnSummaries[0]?.isActive).toBe(false)
    expect(agents.getAgentById('a-main')?.status).toBe('idle')
    chat.stopDurationTimer()
  })

  it('test_runner_death_reconciles_turn', async () => {
    const { chat, agents, call } = boot()
    agents.agents = [{ agent_id: 'a-main', name: 'Main', role: 'main_agent', status: 'idle' }] as never
    await chat.doConnect()
    chat.sessionId = 's-death'
    ctx.emitEvent(messageEvent.name, msg(TURN_START, {}, { sender_id: 'a-main', turn_id: 't-orphan' }))
    // Backend has no row on the first page; dead runner authorizes forceTerminal.
    stubTurns(call, [])
    chat.runnerInfo = { status: 'alive' } as never
    expect(chat.runnerAlive).toBe(true)
    await Promise.resolve()
    expect(chat.turnSummaries[0]?.isActive).toBe(true)

    chat.runnerInfo = { status: 'dead' } as never

    await vi.waitFor(() => expect(chat.turnSummaries[0]?.status).toBe('error'))
    expect(chat.turnSummaries[0]?.isActive).toBe(false)
    expect(agents.getAgentById('a-main')?.status).toBe('idle')
    chat.stopDurationTimer()
  })

  it('test_reconnect_guards', async () => {
    const { chat, call } = boot()
    await chat.doConnect()
    const reconcileCalls = () => call.mock.calls.filter(([op]) => op === 'getSessionTurns').length
    const before = reconcileCalls()

    // No session yet: CONNECT must not fire any API call or throw.
    ctx.emitEvent(CONNECT, {})
    await Promise.resolve()
    expect(reconcileCalls()).toBe(before)

    // Bootstrap in flight: history load will fetch authoritative state anyway.
    chat.sessionId = 's-bootstrap'
    chat.connectingSession = true
    ctx.emitEvent(CONNECT, {})
    await Promise.resolve()
    expect(reconcileCalls()).toBe(before)
    chat.stopDurationTimer()
  })
})
