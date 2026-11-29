/**
 * R3.4 覆盖率补测 —— webview 端口：`apiClient` + `feedback` + `realtime`。
 *
 * 三者共用一个 envelope messenger（`messenger.ts` 已有 C02 并发用例）。这里用假
 * messenger 顶替宿主，覆盖 web-only 拒绝、信封解包、legacy 适配与引用计数订阅。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProtocolError, type PushEnvelope, type ResponseEnvelope } from '@broca/protocol'

const { createApiClient, uplinkChannelFor } = await import('./apiClient')
const { createFeedback } = await import('./feedback')
const { createRealtime } = await import('./realtime')

type LegacyMessage = { type: string; payload?: unknown }

function createFakeMessenger() {
  const legacyHandlers = new Set<(message: LegacyMessage) => void>()
  const pushHandlers = new Set<(envelope: PushEnvelope) => void>()
  const posted: Array<[string, unknown?]> = []
  const calls: Array<{ name: string; params: unknown }> = []
  let respond: (name: string, params: unknown) => ResponseEnvelope = () =>
    ({
      id: 'r-1',
      kind: 'call',
      ok: true,
      data: null,
    }) as ResponseEnvelope

  const messenger = {
    async call(name: string, params: unknown): Promise<ResponseEnvelope> {
      calls.push({ name, params })
      return respond(name, params)
    },
    postLegacy(type: string, payload?: unknown) {
      posted.push(payload === undefined ? [type] : [type, payload])
    },
    onPush(handler: (envelope: PushEnvelope) => void) {
      pushHandlers.add(handler)
      return () => {
        pushHandlers.delete(handler)
      }
    },
    onLegacy(handler: (message: LegacyMessage) => void) {
      legacyHandlers.add(handler)
      return () => {
        legacyHandlers.delete(handler)
      }
    },
    // ---- test drivers ----
    emitLegacy(message: LegacyMessage) {
      for (const handler of [...legacyHandlers]) handler(message)
    },
    emitPush(envelope: PushEnvelope) {
      for (const handler of [...pushHandlers]) handler(envelope)
    },
    setResponder(next: typeof respond) {
      respond = next
    },
    calls,
    posted,
  }
  return messenger
}

const okEnvelope = (data: unknown): ResponseEnvelope =>
  ({ id: 'r-1', kind: 'call', ok: true, data }) as ResponseEnvelope

const failEnvelope = (code: string, message: string): ResponseEnvelope =>
  ({ id: 'r-1', kind: 'call', ok: false, error: { code, message } }) as unknown as ResponseEnvelope

describe('webview apiClient', () => {
  it('maps an op onto its declared uplink channel and unwraps data', async () => {
    const messenger = createFakeMessenger()
    messenger.setResponder(() => okEnvelope({ sessions: [] }))
    const client = createApiClient(messenger as never)

    await expect(client.call('getSessions' as never, {} as never)).resolves.toEqual({ sessions: [] })
    const channel = uplinkChannelFor('getSessions' as never)
    expect(channel).toBeDefined()
    expect(messenger.calls[0]!.name).toBe(channel)
  })

  it('turns a failed envelope into a ProtocolError with the host code', async () => {
    const messenger = createFakeMessenger()
    messenger.setResponder(() => failEnvelope('INTERNAL', '宿主内部错误'))
    const client = createApiClient(messenger as never)

    await expect(client.call('getSessions' as never, {} as never)).rejects.toMatchObject({
      code: 'INTERNAL',
      message: '宿主内部错误',
    })
  })

  it('rejects web-only REST ops that have no webview uplink', async () => {
    const messenger = createFakeMessenger()
    const client = createApiClient(messenger as never)

    await expect(client.call('localLogin' as never, {} as never)).rejects.toMatchObject({
      code: 'UNKNOWN_OP',
    })
    expect(messenger.calls).toHaveLength(0)
  })

  it('an op absent from the protocol table fails before any host round-trip (O-2 fixed)', async () => {
    // 回归 R3 整改 O-2：`restUplinkName()` 早先无守卫，未知 op 抛 TypeError；
    // 现在 restOpBindings 抛 ProtocolError('UNKNOWN_OP')，上层可按 code 归类。
    const messenger = createFakeMessenger()
    const client = createApiClient(messenger as never)
    const call = client.call('definitelyNotAnOp' as never, {} as never)
    await expect(call).rejects.toBeInstanceOf(ProtocolError)
    await expect(call).rejects.toMatchObject({ code: 'UNKNOWN_OP' })
    expect(messenger.calls).toHaveLength(0)
  })

  it('uplinkChannelFor returns undefined for ops without a webview uplink', () => {
    expect(uplinkChannelFor('localLogin' as never)).toBeUndefined()
  })
})

describe('webview feedback', () => {
  it('posts showMessage with the matching level', () => {
    const messenger = createFakeMessenger()
    const feedback = createFeedback(messenger as never)

    feedback.info('已保存')
    feedback.warn('注意')
    feedback.error('失败')
    expect(messenger.posted).toEqual([
      ['showMessage', { level: 'info', message: '已保存' }],
      ['showMessage', { level: 'warn', message: '注意' }],
      ['showMessage', { level: 'error', message: '失败' }],
    ])
  })

  it('confirm defers to window.confirm and defaults to false when absent', async () => {
    const messenger = createFakeMessenger()
    const feedback = createFeedback(messenger as never)

    const confirmFn = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmFn)
    await expect(feedback.confirm('删除？')).resolves.toBe(true)
    expect(confirmFn).toHaveBeenCalledWith('删除？')

    vi.stubGlobal('confirm', undefined)
    await expect(feedback.confirm('删除？')).resolves.toBe(false)
    vi.unstubAllGlobals()
  })

  // Regression: webview 沙箱会吞掉 `window.confirm`（不弹窗、返回 undefined → 永远「取消」），
  // 会话/任务的删除确认就永久点不动。webview 内必须走内置的 UiConfirmHost 对话框。
  it('confirm uses the in-app dialog inside a VS Code webview', async () => {
    const { confirmRequests } = await import('@broca/ui')
    confirmRequests.splice(0)
    vi.stubGlobal('acquireVsCodeApi', () => ({}))
    const native = vi.fn(() => true)
    vi.stubGlobal('confirm', native)

    const feedback = createFeedback(createFakeMessenger() as never)
    const pending = feedback.confirm('确定要删除会话「s-1」吗？')
    expect(native).not.toHaveBeenCalled()
    expect(confirmRequests).toHaveLength(1)
    expect(confirmRequests[0]!.message).toContain('s-1')

    confirmRequests[0]!.resolve(true)
    await expect(pending).resolves.toBe(true)
    vi.unstubAllGlobals()
  })
})

describe('webview realtime', () => {
  let messenger: ReturnType<typeof createFakeMessenger>

  beforeEach(() => {
    messenger = createFakeMessenger()
  })

  it('connect announces readiness on the legacy uplink', async () => {
    const realtime = createRealtime(messenger as never)
    await realtime.connect()
    expect(messenger.posted).toEqual([['ready', {}]])
  })

  it('emit is a request/response call', async () => {
    messenger.setResponder(() => okEnvelope('ack'))
    const realtime = createRealtime(messenger as never)
    const envelope = await realtime.emit('sendMessage', { content: 'hi' })
    expect(envelope).toMatchObject({ ok: true, data: 'ack' })
    expect(messenger.calls[0]).toEqual({ name: 'sendMessage', params: { content: 'hi' } })
  })

  it('push envelopes reach the named channel handlers only', () => {
    const realtime = createRealtime(messenger as never)
    const messageHandler = vi.fn()
    const otherHandler = vi.fn()
    realtime.on('message', messageHandler)
    realtime.on('crewEvent', otherHandler)

    messenger.emitPush({ id: 'p-1', kind: 'event', name: 'message', payload: { message_id: 'm-1' } } as PushEnvelope)
    expect(messageHandler).toHaveBeenCalledWith({ message_id: 'm-1' })
    expect(otherHandler).not.toHaveBeenCalled()
  })

  it('legacy downlink messages hit both onMessage listeners and typed channels', () => {
    const realtime = createRealtime(messenger as never)
    const anyMessage = vi.fn()
    const typed = vi.fn()
    realtime.onMessage(anyMessage)
    realtime.on('agent_response', typed)

    messenger.emitLegacy({ type: 'agent_response', payload: { message_id: 'm-2' } })
    expect(anyMessage).toHaveBeenCalledWith({ message_id: 'm-2' })
    expect(typed).toHaveBeenCalledWith({ message_id: 'm-2' })
  })

  it('on() unsubscribes idempotently and drops the channel at refcount 0', () => {
    const realtime = createRealtime(messenger as never)
    const handler = vi.fn()
    const off = realtime.on('turn_end', handler)
    off()
    off() // second release must not double-count
    messenger.emitPush({ id: 'p-2', kind: 'event', name: 'turn_end', payload: {} } as PushEnvelope)
    expect(handler).not.toHaveBeenCalled()
  })

  it('keeps crew subscriptions isolated from chat channels', () => {
    const realtime = createRealtime(messenger as never)
    const crewHandler = vi.fn()
    const chatHandler = vi.fn()
    const offCrew = realtime.subscribe('crew:s-1', crewHandler)
    const offChat = realtime.subscribe('s-1', chatHandler)

    // 宿主下发的编排事件挂在 `crewEvent` downlink 上（不是订阅串 `crew:<sid>`），
    // 与 Web 适配器的映射一致：crew 订阅 → crewEvent，会话订阅 → message。
    messenger.emitPush({ id: 'p-3', kind: 'event', name: 'crewEvent', payload: { crew_event: 'x' } } as PushEnvelope)
    expect(crewHandler).toHaveBeenCalledTimes(1)
    expect(chatHandler).not.toHaveBeenCalled()

    messenger.emitPush({ id: 'p-5', kind: 'event', name: 'message', payload: { message_id: 'm-9' } } as PushEnvelope)
    expect(chatHandler).toHaveBeenCalledTimes(1)
    expect(crewHandler).toHaveBeenCalledTimes(1)

    offCrew()
    offCrew()
    offChat()
    messenger.emitPush({ id: 'p-4', kind: 'event', name: 'crewEvent', payload: {} } as PushEnvelope)
    expect(crewHandler).toHaveBeenCalledTimes(1)
  })

  it('disconnect clears every channel and message listener', () => {
    const realtime = createRealtime(messenger as never)
    const onMessage = vi.fn()
    const onTurn = vi.fn()
    realtime.onMessage(onMessage)
    realtime.on('turn_start', onTurn)

    realtime.disconnect()
    messenger.emitLegacy({ type: 'turn_start', payload: {} })
    messenger.emitPush({ id: 'p-5', kind: 'event', name: 'turn_start', payload: {} } as PushEnvelope)
    expect(onMessage).not.toHaveBeenCalled()
    expect(onTurn).not.toHaveBeenCalled()
  })

  it('onMessage unsubscribe stops delivery', () => {
    const realtime = createRealtime(messenger as never)
    const handler = vi.fn()
    const off = realtime.onMessage(handler)
    off()
    messenger.emitLegacy({ type: 'agent_response', payload: {} })
    expect(handler).not.toHaveBeenCalled()
  })
})
