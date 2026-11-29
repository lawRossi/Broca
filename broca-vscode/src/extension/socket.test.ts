/**
 * R3.4 覆盖率补测 —— Extension Host socket 客户端（`socket.ts`，109 行零覆盖）。
 *
 * socket.io 被替换为假实现（不连 6666 端口）：重点覆盖重连后重新订阅、
 * 引用计数订阅、401 类 connect_error 触发自动登出，以及四类上行消息的信封形状。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => void

class FakeSocket {
  static instances: FakeSocket[] = []
  connected = false
  listeners = new Map<string, Set<Listener>>()
  onceListeners = new Map<string, Set<Listener>>()
  emitted: Array<{ event: string; payload: unknown }> = []
  /** Ack payload for submit-style emits; tests override it to simulate server errors. */
  defaultAck: unknown = {}
  disconnect = vi.fn(() => {
    this.connected = false
  })
  url: string
  options: Record<string, unknown>

  constructor(url: string, options: Record<string, unknown>) {
    this.url = url
    this.options = options
    FakeSocket.instances.push(this)
  }

  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  once(event: string, listener: Listener): this {
    const set = this.onceListeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.onceListeners.set(event, set)
    return this
  }

  emit(event: string, payload?: unknown, callback?: (response: unknown) => void): this {
    this.emitted.push({ event, payload })
    if (callback) {
      const ack = this.defaultAck
      queueMicrotask(() => callback(ack))
    }
    return this
  }

  // ---- test drivers ----
  fire(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
    const once = this.onceListeners.get(event)
    if (once) {
      this.onceListeners.delete(event)
      for (const listener of [...once]) listener(...args)
    }
  }

  becomeConnected(): void {
    this.connected = true
    this.fire('connect')
  }
}

vi.mock('socket.io-client', () => ({
  io: (url: string, options: Record<string, unknown>) => new FakeSocket(url, options),
}))

const { SocketClient } = await import('./socket.ts')

const configManager = { serverUrl: 'http://host:1', wsUrl: `http://${'localhost'}:${6666}` }

function createClient(token: string | null = 'tok') {
  const client = new SocketClient(configManager as never, () => token)
  return client
}

function lastSocket(): FakeSocket {
  const socket = FakeSocket.instances.at(-1)
  if (!socket) throw new Error('no socket created')
  return socket
}

describe('SocketClient connection lifecycle', () => {
  beforeEach(() => {
    FakeSocket.instances = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('connects with the vscode client identity and resolves on connect', async () => {
    const client = createClient()
    const connected = vi.fn()
    client.on('onConnect', 'view', connected)

    const pending = client.connect()
    const socket = lastSocket()
    expect(socket.url).toBe(configManager.wsUrl)
    expect(socket.options).toMatchObject({
      transports: ['websocket', 'polling'],
      auth: { client_type: 'vscode', token: 'tok' },
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
    })
    expect(String((socket.options.auth as { client_id: string }).client_id)).toMatch(/^vscode_/)

    socket.becomeConnected()
    await pending
    expect(client.connected).toBe(true)
    expect(connected).toHaveBeenCalled()
  })

  it('is idempotent while already connected', async () => {
    const client = createClient()
    const pending = client.connect()
    lastSocket().becomeConnected()
    await pending

    await client.connect()
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('rejects when the connection times out', async () => {
    vi.useFakeTimers()
    const client = createClient()
    const pending = client.connect()
    const rejection = expect(pending).rejects.toThrow('Connection timeout')
    await vi.advanceTimersByTimeAsync(20000)
    await rejection
  })

  it('rejects with the connect_error payload', async () => {
    const client = createClient()
    const pending = client.connect()
    const rejection = expect(pending).rejects.toThrow('boom')
    lastSocket().fire('connect_error', new Error('boom'))
    await rejection
  })

  it('re-subscribes every live channel after a reconnect', async () => {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending

    const off = await client.subscribe('s-1')
    expect(socket.emitted.filter((e) => e.event === 'subscribe').map((e) => e.payload)).toEqual([
      { subscription: 's-1' },
      { subscription: 'crew:s-1' },
    ])

    socket.emitted.length = 0
    socket.becomeConnected() // reconnect
    expect(socket.emitted.filter((e) => e.event === 'subscribe')).toHaveLength(2)
    await off()
  })

  it('disconnect and message events fan out to every registered handler', async () => {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending

    const onDisconnect = vi.fn()
    const onMessage = vi.fn()
    const onError = vi.fn()
    client.on('onDisconnect', 'a', onDisconnect)
    client.on('onMessage', 'a', onMessage)
    client.on('onError', 'a', onError)

    socket.fire('disconnect', 'transport close')
    expect(onDisconnect).toHaveBeenCalled()

    socket.fire('message', { message_id: 'm-1', message_type: 'agent_response', data: { content: 'x' } })
    expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ message_id: 'm-1', role: 'assistant' }))

    socket.fire('connect_error', new Error('network'))
    expect(onError).toHaveBeenCalled()
  })

  it('a 401-ish connect_error triggers the automatic logout hook', async () => {
    const client = createClient('expired')
    const onAuthError = vi.fn()
    client.onAuthError = onAuthError
    const pending = client.connect()
    pending.catch(() => undefined)

    lastSocket().fire('connect_error', new Error('401 Unauthorized'))
    expect(onAuthError).toHaveBeenCalledTimes(1)

    lastSocket().fire('connect_error', Object.assign(new Error('x'), { data: { status: 401 } }))
    expect(onAuthError).toHaveBeenCalledTimes(2)

    lastSocket().fire('connect_error', new Error('ECONNREFUSED'))
    expect(onAuthError).toHaveBeenCalledTimes(2)
  })

  it('a malformed inbound message is logged instead of crashing', async () => {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending

    const onMessage = vi.fn(() => {
      throw new Error('handler blew up')
    })
    client.on('onMessage', 'bad', onMessage)
    socket.fire('message', { message_id: 'm-2' })
    expect(onMessage).toHaveBeenCalled()
    expect(console.error).toHaveBeenCalled()
  })

  it('handlers can be removed individually and in bulk', async () => {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending

    const single = vi.fn()
    const off = client.on('onConnect', 'x', single)
    off()
    socket.becomeConnected()
    expect(single).not.toHaveBeenCalled()

    const bulk = vi.fn()
    client.setEventHandlers({ onConnect: bulk })
    socket.becomeConnected()
    expect(bulk).toHaveBeenCalled()

    client.off('onConnect', 'default')
    socket.becomeConnected()
    expect(bulk).toHaveBeenCalledTimes(1)
  })

  it('disconnect clears the socket and the subscription refcounts', async () => {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending
    await client.subscribe('s-1')

    client.disconnect()
    expect(socket.disconnect).toHaveBeenCalled()
    expect(client.connected).toBe(false)

    // reconnects from scratch afterwards
    const reconnect = client.connect()
    lastSocket().becomeConnected()
    await reconnect
    expect(FakeSocket.instances).toHaveLength(2)
  })
})

describe('SocketClient subscriptions', () => {
  beforeEach(() => {
    FakeSocket.instances = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function connectedClient() {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending
    socket.emitted.length = 0
    return { client, socket }
  }

  it('subscribing before connect throws', async () => {
    const client = createClient()
    await expect(client.subscribe('s-1')).rejects.toThrow('Not connected')
  })

  it('refcounts a session + crew channel pair', async () => {
    const { client, socket } = await connectedClient()

    const offA = await client.subscribe('s-1')
    const offB = await client.subscribe('s-1')
    // second subscriber reuses the live channels
    expect(socket.emitted.filter((e) => e.event === 'subscribe')).toHaveLength(2)

    await offA()
    expect(socket.emitted.filter((e) => e.event === 'unsubscribe')).toHaveLength(0) // still one holder

    await offB()
    expect(socket.emitted.filter((e) => e.event === 'unsubscribe').map((e) => e.payload)).toEqual([
      { subscription: 's-1' },
      { subscription: 'crew:s-1' },
    ])
  })

  it('a subscribe rejection surfaces the server error', async () => {
    const { client, socket } = await connectedClient()
    socket.defaultAck = { error: 'session not found' }
    await expect(client.subscribe('s-bad')).rejects.toThrow('session not found')
  })

  it('an unsubscribe error is swallowed on release', async () => {
    const { client, socket } = await connectedClient()
    const off = await client.subscribe('s-1')
    socket.defaultAck = { error: 'already gone' }
    await expect(off()).resolves.toBeUndefined()
  })
})

describe('SocketClient uplink messages', () => {
  beforeEach(() => {
    FakeSocket.instances = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function connectedClient() {
    const client = createClient()
    const pending = client.connect()
    const socket = lastSocket()
    socket.becomeConnected()
    await pending
    socket.emitted.length = 0
    return { client, socket }
  }

  it('every uplink rejects while disconnected', async () => {
    const client = createClient()
    await expect(client.sendUserMessage({ messageId: 'm', content: 'x' })).rejects.toThrow('Not connected')
    await expect(client.sendCommand({ command: 'undo' })).rejects.toThrow('Not connected')
    await expect(client.sendPermissionResponse({ granted: true })).rejects.toThrow('Not connected')
    await expect(client.sendUserAnswer({ answer: 'yes' })).rejects.toThrow('Not connected')
  })

  it('sendUserMessage emits a user_message envelope including file refs', async () => {
    const { client, socket } = await connectedClient()
    const files = [{ name: 'a.txt', url: 'u', path: 'p', size: 1, type: 'text/plain', upload_time: 't' }]
    await client.sendUserMessage({ messageId: 'm-1', content: 'hi', receiverId: 'a-1', subscription: 's-1', files })

    const emitted = socket.emitted.at(-1)!
    expect(emitted.event).toBe('message')
    expect(emitted.payload).toMatchObject({
      message_id: 'm-1',
      message_type: 'user_message',
      role: 'user',
      receiver_id: 'a-1',
      subscription: 's-1',
      data: { content: 'hi', files },
    })
  })

  it('sendUserMessage rejects when the server reports an error', async () => {
    const { client, socket } = await connectedClient()
    socket.defaultAck = { error: 'rate limited' }
    await expect(client.sendUserMessage({ messageId: 'm-2', content: 'hi' })).rejects.toThrow('rate limited')
  })

  it('sendCommand wraps the command in a message envelope', async () => {
    const { client, socket } = await connectedClient()
    await client.sendCommand({ command: 'undo', arguments: { level: 'turn' }, receiverId: 'a-1' })

    expect(socket.emitted.at(-1)!.payload).toMatchObject({
      message_type: 'command',
      data: { command: 'undo', arguments: { level: 'turn' } },
    })
  })

  it('sendPermissionResponse includes session_action only when provided', async () => {
    const { client, socket } = await connectedClient()
    await client.sendPermissionResponse({ granted: true, requestId: 'r-1' })
    expect(socket.emitted.at(-1)!.payload).toMatchObject({
      message_type: 'permission_response',
      data: { granted: true, request_id: 'r-1' },
    })
    expect((socket.emitted.at(-1)!.payload as { data: Record<string, unknown> }).data).not.toHaveProperty(
      'session_action',
    )

    await client.sendPermissionResponse({ granted: false, session_action: 'always', requestId: 'r-2' })
    expect((socket.emitted.at(-1)!.payload as { data: Record<string, unknown> }).data).toMatchObject({
      granted: false,
      session_action: 'always',
    })
  })

  it('sendUserAnswer carries the answer and request id', async () => {
    const { client, socket } = await connectedClient()
    await client.sendUserAnswer({ answer: 'yes', requestId: 'q-1' })
    expect(socket.emitted.at(-1)!.payload).toMatchObject({
      message_type: 'user_answer',
      data: { answer: 'yes', request_id: 'q-1' },
    })
  })

  it('a server error on command/permission/answer rejects', async () => {
    const { client, socket } = await connectedClient()
    for (const [ack, call, message] of [
      [{ error: 'noop' }, () => client.sendCommand({ command: 'redo' }), 'noop'],
      [{ error: 'expired' }, () => client.sendPermissionResponse({ granted: true }), 'expired'],
      [{ error: 'stale' }, () => client.sendUserAnswer({ answer: 'x' }), 'stale'],
    ] as const) {
      socket.defaultAck = ack
      await expect(call()).rejects.toThrow(message)
    }
  })
})
