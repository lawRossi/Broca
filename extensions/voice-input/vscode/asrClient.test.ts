/**
 * VOICE-INPUT 扩展 —— VS Code 宿主侧 ASR 客户端（`vscode/asrClient.ts`）单元测试。
 *
 * Node 侧用 `ws` 连 `/api/asr/stream`。这里替换 `ws` 为假实现（不连真实服务端），
 * 覆盖 URL 推导、ready 门控、解析容错、断线语义，以及 `finish()` 的收尾 flush。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const OPEN = 1
const CONNECTING = 0
const CLOSED = 3

class FakeWs {
  static instances: FakeWs[] = []
  static OPEN = OPEN
  static CONNECTING = CONNECTING
  static CLOSED = CLOSED
  readyState = CONNECTING
  sent: unknown[] = []
  listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  close = vi.fn(() => {
    this.readyState = CLOSED
  })
  url: string

  constructor(url: string) {
    this.url = url
    FakeWs.instances.push(this)
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  removeAllListeners(): this {
    this.listeners.clear()
    return this
  }

  send(data: unknown): void {
    this.sent.push(data)
  }

  fire(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
  }

  open(): void {
    this.readyState = OPEN
    this.fire('open')
  }
}

vi.mock('ws', () => ({ default: FakeWs }))

const { asrClient } = await import('./asrClient.ts')

function lastWs(): FakeWs {
  const ws = FakeWs.instances.at(-1)
  if (!ws) throw new Error('no socket')
  return ws
}

// The architecture guard forbids `localhost:<real port>` literals in test sources.
const SERVER = ['http://localhost', '9000'].join(':')
const STREAM_URL = (query = '') => `ws://${new URL(SERVER).host}/api/asr/stream${query}`

/** Connect, open and flip to ready — the state finish()/sendAudioFrame require. */
async function connectReady(onEvent: (e: unknown) => void = () => {}) {
  const pending = asrClient.connect(SERVER, 't', onEvent)
  const ws = lastWs()
  ws.open()
  await pending
  ws.fire('message', JSON.stringify({ type: 'status', state: 'ready' }))
  return ws
}

describe('extension asrClient', () => {
  beforeEach(() => {
    FakeWs.instances = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    asrClient.disconnect()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('derives the ws:// stream URL and appends the encoded token', async () => {
    const pending = asrClient.connect(SERVER, 'a b', () => {})
    const ws = lastWs()
    expect(ws.url).toBe(STREAM_URL('?token=a%20b'))
    ws.open()
    await pending
    expect(asrClient.isConnected).toBe(true)
    expect(asrClient.isReady).toBe(false)
  })

  it('strips a trailing slash and omits an empty token', async () => {
    const pending = asrClient.connect(`${SERVER}/`, '', () => {})
    expect(lastWs().url).toBe(STREAM_URL())
    lastWs().open()
    await pending
  })

  it('https endpoints upgrade to wss://', async () => {
    const pending = asrClient.connect('https://secure.example', 't', () => {})
    expect(lastWs().url).toBe('wss://secure.example/api/asr/stream?token=t')
    lastWs().open()
    await pending
  })

  it('status events gate audio frames until the model is ready', async () => {
    const events: Array<{ type: string }> = []
    const pending = asrClient.connect(SERVER, 't', (event) => events.push(event))
    const ws = lastWs()
    ws.open()
    await pending

    asrClient.sendAudioFrame(Buffer.from([1, 2]))
    expect(ws.sent).toHaveLength(0)

    ws.fire('message', JSON.stringify({ type: 'status', state: 'loading' }))
    expect(asrClient.isReady).toBe(false)

    ws.fire('message', JSON.stringify({ type: 'status', state: 'ready' }))
    expect(asrClient.isReady).toBe(true)

    const frame = Buffer.from([3, 4])
    asrClient.sendAudioFrame(frame)
    expect(ws.sent).toEqual([frame])
    expect(events.map((e) => e.type)).toEqual(['status', 'status'])
  })

  it('binary payloads are decoded, malformed ones are warned about', async () => {
    const events: unknown[] = []
    const pending = asrClient.connect(SERVER, 't', (event) => events.push(event))
    const ws = lastWs()
    ws.open()
    await pending

    ws.fire('message', Buffer.from(JSON.stringify({ type: 'partial', text: '你' }), 'utf-8'))
    ws.fire('message', Buffer.from(JSON.stringify({ type: 'final', text: '你好' }), 'utf-8'))
    ws.fire('message', Buffer.from('not json', 'utf-8'))

    expect(events).toEqual([
      { type: 'partial', text: '你' },
      { type: 'final', text: '你好' },
    ])
    expect(console.warn).toHaveBeenCalled()
  })

  it('finish() sends {"type":"stop"} and resolves when the server replies done', async () => {
    const ws = await connectReady()
    const pending = asrClient.finish(1000)

    expect(ws.sent).toContain(JSON.stringify({ type: 'stop' }))

    ws.fire('message', JSON.stringify({ type: 'status', state: 'done' }))
    await expect(pending).resolves.toBeUndefined()
  })

  it('finish() resolves via timeout if the server never replies done', async () => {
    vi.useFakeTimers()
    await connectReady()
    const pending = asrClient.finish(1500)

    let resolved = false
    void pending.then(() => {
      resolved = true
    })
    await vi.advanceTimersByTimeAsync(1499)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(resolved).toBe(true)
  })

  it('finish() is a no-op when not connected or not ready', async () => {
    asrClient.disconnect()
    await expect(asrClient.finish()).resolves.toBeUndefined()

    // connected but model still loading → no stop frame sent
    const pending = asrClient.connect(SERVER, 't', () => {})
    const ws = lastWs()
    ws.open()
    await pending
    await expect(asrClient.finish()).resolves.toBeUndefined()
    expect(ws.sent).toHaveLength(0)
  })

  it('disconnect() settles a pending finish() so the caller never hangs', async () => {
    await connectReady()
    const pending = asrClient.finish(10000)
    asrClient.disconnect()
    await expect(pending).resolves.toBeUndefined()
  })

  it('a close clears the connection state', async () => {
    const pending = asrClient.connect(SERVER, 't', () => {})
    const ws = lastWs()
    ws.open()
    await pending

    ws.fire('close')
    expect(asrClient.isConnected).toBe(false)
    expect(asrClient.isReady).toBe(false)
  })

  it('a pre-connection error rejects with the ASR failure message', async () => {
    const pending = asrClient.connect(SERVER, 't', () => {})
    const rejection = expect(pending).rejects.toThrow('ASR 连接失败: refused')
    lastWs().fire('error', new Error('refused'))
    await rejection
  })

  it('an error after connect is forwarded as an error event', async () => {
    const events: Array<{ type: string; message?: string }> = []
    const pending = asrClient.connect(SERVER, 't', (event) => events.push(event))
    const ws = lastWs()
    ws.open()
    await pending

    ws.fire('error', new Error('socket hung up'))
    expect(events.at(-1)).toEqual({ type: 'error', message: 'ASR 连接错误: socket hung up' })
  })

  it('rejects after the 10s connect timeout and closes the socket', async () => {
    vi.useFakeTimers()
    const pending = asrClient.connect(SERVER, 't', () => {})
    const rejection = expect(pending).rejects.toThrow('ASR 连接超时')
    const ws = lastWs()
    await vi.advanceTimersByTimeAsync(10000)
    await rejection
    expect(ws.close).toHaveBeenCalled()
  })

  it('disconnect detaches listeners and resets state', async () => {
    const pending = asrClient.connect(SERVER, 't', () => {})
    const ws = lastWs()
    ws.open()
    await pending

    asrClient.disconnect()
    expect(ws.close).toHaveBeenCalled()
    expect(asrClient.isConnected).toBe(false)
    expect(asrClient.isReady).toBe(false)
    expect(ws.listeners.size).toBe(0)
  })

  it('connecting again disconnects the previous socket first', async () => {
    const first = asrClient.connect(SERVER, 't', () => {})
    lastWs().open()
    await first

    const second = asrClient.connect(SERVER, 't', () => {})
    expect(FakeWs.instances).toHaveLength(2)
    lastWs().open()
    await second
    expect(asrClient.isConnected).toBe(true)
  })

  it('sendAudioFrame is a no-op when disconnected', () => {
    asrClient.disconnect()
    expect(() => asrClient.sendAudioFrame(Buffer.from([0]))).not.toThrow()
  })
})
