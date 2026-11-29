/**
 * Web Realtime 适配器回归（R3.4 覆盖率补测）。
 *
 * `realtimeAdapter.ts`（55 行 / 9%）把平台无关的 `Realtime` 端口映射到
 * `BrocaSocketClient`。这里替换 socket 客户端（不连 6666 端口），验证事件分发、
 * emit 通道表、crew 订阅分流与 disconnect 清理。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (payload: unknown) => void

class FakeSocketClient {
  static instances: FakeSocketClient[] = []
  handlers = new Map<string, Set<Handler>>()
  sent: Array<[string, unknown]> = []
  connect = vi.fn(async () => {})
  disconnect = vi.fn(async () => {})
  subscribe = vi.fn(async () => {})
  unsubscribe = vi.fn(async () => {})
  sendUserMessage = vi.fn(async (params: unknown) => {
    this.sent.push(['user_message', params])
  })
  sendCommand = vi.fn(async (params: unknown) => {
    this.sent.push(['command', params])
  })
  sendPermissionResponse = vi.fn(async (params: unknown) => {
    this.sent.push(['permission', params])
  })
  sendUserAnswer = vi.fn(async (params: unknown) => {
    this.sent.push(['answer', params])
  })
  options: Record<string, unknown>

  constructor(options: Record<string, unknown>) {
    this.options = options
    FakeSocketClient.instances.push(this)
  }

  on(event: string, handler: Handler): () => void {
    const set = this.handlers.get(event) ?? new Set<Handler>()
    set.add(handler)
    this.handlers.set(event, set)
    return () => {
      set.delete(handler)
    }
  }

  emitTo(event: string, payload: unknown): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) handler(payload)
  }
}

vi.mock('@/platform/realtime', () => ({
  BrocaSocketClient: class extends FakeSocketClient {},
}))

const { createWebRealtime } = await import('@/platform/realtimeAdapter')
const { webViewToExtensionChannels } = await import('@broca/protocol')

const channels = webViewToExtensionChannels

function boot() {
  FakeSocketClient.instances = []
  const realtime = createWebRealtime()
  // touching connect() materialises the socket client (lazy by design)
  return realtime
}

async function bootConnected() {
  const realtime = boot()
  await realtime.connect()
  const socket = FakeSocketClient.instances[FakeSocketClient.instances.length - 1] as FakeSocketClient
  return { realtime, socket }
}

describe('createWebRealtime', () => {
  beforeEach(() => {
    FakeSocketClient.instances = []
    localStorage.clear()
    vi.clearAllMocks()
  })

  it('connects lazily to the same origin (empty socket env) and stored user id', async () => {
    localStorage.setItem('user_id', 'u-1')
    const realtime = boot()
    expect(FakeSocketClient.instances).toHaveLength(0)

    await realtime.connect()
    const socket = FakeSocketClient.instances[0]!
    // Regression: an empty VITE_BROCA_SOCKET_SERVER_URL must connect to the
    // SAME origin (empty serverUrl => `io('')` uses the page origin) so the
    // dev-server/deployment proxy can route `/socket.io` to the backend. The
    // refactored adapter previously forced `${protocol}//${hostname}:6666`,
    // bypassing the proxy and breaking the https-frontend/plain-socket setup.
    expect(socket.options.serverUrl).toBe('')
    expect(socket.options.clientType).toBe('web')
    expect(socket.options.userId).toBe('u-1')
    expect(String(socket.options.clientId)).toMatch(/^browser_/)
    expect(socket.connect).toHaveBeenCalledTimes(1)
  })

  it('shares one in-flight connect promise', async () => {
    const realtime = boot()
    await Promise.all([realtime.connect(), realtime.connect()])
    expect(FakeSocketClient.instances).toHaveLength(1)
    expect(FakeSocketClient.instances[0]!.connect).toHaveBeenCalledTimes(1)
  })

  it('forwards socket lifecycle + message + crew events to named handlers', async () => {
    const { realtime, socket } = await bootConnected()
    const seen: string[] = []
    realtime.on('connect', () => seen.push('connect'))
    realtime.on('disconnect', () => seen.push('disconnect'))
    realtime.onMessage((message) => seen.push(`message:${message.message_id}`))
    realtime.on('agent_response', () => seen.push('typed'))
    const crew: unknown[] = []
    realtime.on('crewEvent', (payload) => crew.push(payload))

    socket.emitTo('connect', { connected: true })
    socket.emitTo('disconnect', '')
    const plain = { message_id: 'm-1', message_type: 'agent_response', timestamp: '', role: 'assistant', data: {} }
    socket.emitTo('message', plain)
    socket.emitTo('message', { ...plain, message_id: 'm-2', message_type: 'system_message', data: { crew_event: 'x' } })

    expect(seen).toEqual(['connect', 'disconnect', 'message:m-1', 'typed', 'message:m-2'])
    expect(crew).toHaveLength(1)
  })

  it('on() returns an unsubscribe that fully detaches the handler', async () => {
    const { realtime, socket } = await bootConnected()
    const handler = vi.fn()
    const off = realtime.on('connect', handler)
    off()
    socket.emitTo('connect', {})
    expect(handler).not.toHaveBeenCalled()
  })

  it('emit maps every webview channel onto the socket client', async () => {
    const { realtime, socket } = await bootConnected()

    await realtime.emit(channels.sendMessage.name, { messageId: 'm', content: 'hi', receiverId: 'a' })
    await realtime.emit(channels.abort.name, { receiverId: 'a', subscription: 's' })
    await realtime.emit(channels.undo.name, { receiverId: 'a', targetMessageId: 'm', level: 'turn' })
    await realtime.emit(channels.redo.name, { receiverId: 'a' })
    await realtime.emit(channels.respondPermission.name, { granted: true, requestId: 'r' })
    await realtime.emit(channels.respondAgentQuery.name, { answer: 'yes', requestId: 'q' })

    expect(socket.sendUserMessage).toHaveBeenCalledWith(expect.objectContaining({ content: 'hi' }))
    expect(socket.sendCommand).toHaveBeenCalledWith({ command: 'abort', receiverId: 'a', subscription: 's' })
    expect(socket.sendCommand).toHaveBeenCalledWith({
      command: 'undo',
      arguments: { target_message_id: 'm', level: 'turn' },
      receiverId: 'a',
    })
    expect(socket.sendCommand).toHaveBeenCalledWith({ command: 'redo', receiverId: 'a' })
    expect(socket.sendPermissionResponse).toHaveBeenCalledWith(expect.objectContaining({ granted: true }))
    expect(socket.sendUserAnswer).toHaveBeenCalledWith(expect.objectContaining({ answer: 'yes' }))
  })

  it('an unknown channel is a noop envelope instead of an error', async () => {
    const { realtime, socket } = await bootConnected()
    const envelope = await realtime.emit('mystery_channel', {})
    expect(envelope).toMatchObject({ id: 'noop', ok: true, data: null })
    expect(socket.sendCommand).not.toHaveBeenCalled()
  })

  it('emit tolerates an empty payload for abort/undo', async () => {
    const { realtime, socket } = await bootConnected()
    await realtime.emit(channels.abort.name, undefined as never)
    expect(socket.sendCommand).toHaveBeenCalledWith({ command: 'abort', receiverId: '', subscription: '' })
  })

  it('subscribe routes crew channels to crewEvent and unsubscribes on release', async () => {
    const { realtime, socket } = await bootConnected()
    const crewHandler = vi.fn()
    const messageHandler = vi.fn()

    const offCrew = realtime.subscribe('crew:s-1', crewHandler)
    const offChat = realtime.subscribe('s-1', messageHandler)
    expect(socket.subscribe).toHaveBeenCalledWith('crew:s-1')
    expect(socket.subscribe).toHaveBeenCalledWith('s-1')

    socket.emitTo('message', { message_id: 'x', message_type: 'agent_response', data: {} })
    expect(messageHandler).toHaveBeenCalledTimes(1)
    expect(crewHandler).not.toHaveBeenCalled()

    offCrew()
    offChat()
    expect(socket.unsubscribe).toHaveBeenCalledWith('crew:s-1')
    expect(socket.unsubscribe).toHaveBeenCalledWith('s-1')
  })

  it('a failing subscribe is swallowed (no unhandled rejection)', async () => {
    const { realtime, socket } = await bootConnected()
    socket.subscribe.mockRejectedValueOnce(new Error('no such session') as never)
    const off = realtime.subscribe('crew:bad', () => {})
    await Promise.resolve()
    socket.unsubscribe.mockRejectedValueOnce(new Error('already gone') as never)
    off()
    await Promise.resolve()
  })

  it('disconnect clears the client and every handler', async () => {
    const { realtime, socket } = await bootConnected()
    const handler = vi.fn()
    realtime.on('connect', handler)

    realtime.disconnect()
    expect(socket.disconnect).toHaveBeenCalled()
    socket.emitTo('connect', {})
    expect(handler).not.toHaveBeenCalled()

    // a second connect builds a fresh client
    await realtime.connect()
    expect(FakeSocketClient.instances).toHaveLength(2)
  })

  it('a rejected connect surfaces to the caller and can be retried', async () => {
    const realtime = boot()
    await realtime.connect()
    const socket = FakeSocketClient.instances[0]!
    socket.connect.mockRejectedValueOnce(new Error('server down') as never)

    // the same client is reused after a failure (the in-flight promise is released)
    await expect(realtime.connect()).rejects.toThrow('server down')
    await expect(realtime.connect()).resolves.toBeUndefined()
  })
})
