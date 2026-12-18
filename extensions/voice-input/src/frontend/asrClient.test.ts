/**
 * ASR WebSocket 客户端回归（R3.4 覆盖率补测）。
 *
 * 迁移自 `broca-web/frontend/src/platform/__tests__/asrClient.test.ts`（Phase 3 Task 3.2）：
 * 断言逐条保留（URL 推导、ready 门控、重连预算、关闭语义），只把 `@/platform/*` 换成
 * 扩展包内的相对路径。假 WebSocket 顶替，不监听端口、不连真实 ASR。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASR_STREAM_PATH } from '@broca/protocol'
import { API_BASE_PATH } from './asrClient.ts'

const OPEN = 1
const CONNECTING = 0
const CLOSED = 3

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  readyState = CONNECTING
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  url: string

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: unknown): void {
    this.sent.push(data)
  }
  close(): void {
    this.readyState = CLOSED
    this.onclose?.()
  }

  // ---- test helpers ----
  fireOpen(): void {
    this.readyState = OPEN
    this.onopen?.()
  }

  fireMessage(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent)
  }

  fireClose(): void {
    this.readyState = CLOSED
    this.onclose?.()
  }
}

const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

async function importClient() {
  const mod = await import('./asrClient.ts')
  return mod.AsrClient
}

function lastSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]
  expect(socket).toBeDefined()
  return socket as FakeWebSocket
}

describe('AsrClient', () => {
  beforeEach(async () => {
    vi.resetModules()
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN, CONNECTING, CLOSED }))
    window.localStorage.clear()
    debug.mockClear()
    warn.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    window.localStorage.clear()
  })

  it('connect resolves on open and appends the stored token', async () => {
    const AsrClient = await importClient()
    window.localStorage.setItem('token', 'a b&c')
    const client = new AsrClient()
    const events: unknown[] = []

    const connecting = client.connect((event) => events.push(event))
    const socket = lastSocket()
    expect(socket.url).toContain(ASR_STREAM_PATH)
    expect(socket.url).toContain(`${API_BASE_PATH}${ASR_STREAM_PATH}`)
    expect(socket.url).toContain(`token=${encodeURIComponent('a b&c')}`)

    socket.fireOpen()
    await connecting
    expect(client.isConnected).toBe(true)
    expect(client.isReady).toBe(false)
    expect(events).toHaveLength(0)
  })

  it('status events gate sending until the model is ready', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: Array<{ type: string }> = []
    const connecting = client.connect((event) => events.push(event))
    const socket = lastSocket()

    // not open yet → silently dropped
    client.sendAudioFrame(new ArrayBuffer(4))
    socket.fireOpen()
    await connecting

    client.sendAudioFrame(new ArrayBuffer(4))
    expect(socket.sent).toHaveLength(0)

    socket.fireMessage(JSON.stringify({ type: 'status', state: 'loading' }))
    expect(client.isReady).toBe(false)
    socket.fireMessage(JSON.stringify({ type: 'status', state: 'ready' }))
    expect(client.isReady).toBe(true)

    const frame = new ArrayBuffer(8)
    client.sendAudioFrame(frame)
    expect(socket.sent).toEqual([frame])
    expect(events.map((e) => e.type)).toEqual(['status', 'status'])
  })

  it('partial / final events reach the caller; binary and malformed frames are ignored', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: unknown[] = []
    const connecting = client.connect((event) => events.push(event))
    lastSocket().fireOpen()
    await connecting

    const socket = lastSocket()
    socket.fireMessage(new ArrayBuffer(2)) // binary → ignored
    socket.fireMessage('{"type":"partial","text":"你"')
    expect(warn).toHaveBeenCalled()

    socket.fireMessage(JSON.stringify({ type: 'partial', text: '你好' }))
    socket.fireMessage(JSON.stringify({ type: 'final', text: '你好世界' }))
    expect(events).toEqual([
      { type: 'partial', text: '你好' },
      { type: 'final', text: '你好世界' },
    ])
  })

  it('finish sends a stop frame and resolves when the server replies done', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    const socket = lastSocket()
    socket.fireOpen()
    await connecting
    socket.fireMessage(JSON.stringify({ type: 'status', state: 'ready' }))

    const finishing = client.finish()
    expect(socket.sent).toEqual([JSON.stringify({ type: 'stop' })])
    socket.fireMessage(JSON.stringify({ type: 'status', state: 'done' }))
    await finishing
  })

  it('finish resolves immediately when the client is not ready', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    const socket = lastSocket()
    socket.fireOpen()
    await connecting
    // 模型未 ready → 不发送 stop、立即结算
    await client.finish()
    expect(socket.sent).toHaveLength(0)
  })

  it('finish falls back to a timeout when no done arrives', async () => {
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    const socket = lastSocket()
    socket.fireOpen()
    await connecting
    socket.fireMessage(JSON.stringify({ type: 'status', state: 'ready' }))

    let resolved = false
    const finishing = client.finish(1500).then(() => {
      resolved = true
    })
    await vi.advanceTimersByTimeAsync(1499)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await finishing
    expect(resolved).toBe(true)
  })

  it('disconnect clears handlers and state without emitting an error', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: Array<{ type: string }> = []
    const connecting = client.connect((event) => events.push(event))
    const socket = lastSocket()
    socket.fireOpen()
    await connecting

    client.disconnect()
    expect(client.isConnected).toBe(false)
    expect(client.isReady).toBe(false)
    expect((client as unknown as { ws?: unknown }).ws ?? null).toBeNull()
    expect(events).toHaveLength(0)
    expect(socket.onopen).toBeNull()
  })

  it('connect while already connected tears the old socket down first', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const first = client.connect(() => {})
    lastSocket().fireOpen()
    await first

    const second = client.connect(() => {})
    expect(FakeWebSocket.instances).toHaveLength(2)
    lastSocket().fireOpen()
    await second
    expect(client.isConnected).toBe(true)
  })

  it('a dropped connection schedules a reconnect 3s later and re-opens', async () => {
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: Array<{ type: string }> = []
    const connecting = client.connect((event) => events.push(event))
    lastSocket().fireOpen()
    await connecting

    lastSocket().fireClose()
    expect(client.isConnected).toBe(false)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/3)'))

    await vi.advanceTimersByTimeAsync(2999)
    expect(FakeWebSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWebSocket.instances).toHaveLength(2)

    lastSocket().fireOpen()
    await Promise.resolve()
    expect(client.isConnected).toBe(true)
    expect(events).toHaveLength(0)
  })

  it('a flapping link exhausts the retry cap (O-1: open no longer resets the budget)', async () => {
    // 回归 R3 整改 O-1：连上立刻断的抖动链路曾因 onopen 清零计数而永不封顶，
    // 现在只有稳定存续 10s 才清零，抖动链路应在 3 次后发出「连接已断开」。
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: Array<{ type: string; message?: string }> = []
    const connecting = client.connect((event) => events.push(event))
    lastSocket().fireOpen()
    await connecting

    for (let round = 0; round < 3; round += 1) {
      lastSocket().fireClose()
      await vi.advanceTimersByTimeAsync(3000)
      lastSocket().fireOpen() // 立刻断开前不让它稳定存续 10s
      await Promise.resolve()
    }
    // 第 3 次重连后再次断开 → 预算耗尽，发出错误且不再重连
    lastSocket().fireClose()
    expect(events).toEqual([{ type: 'error', message: 'ASR 连接已断开' }])
    const countAtCap = FakeWebSocket.instances.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeWebSocket.instances).toHaveLength(countAtCap)
  })

  it('a stable connection clears the retry budget after 10s', async () => {
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const events: Array<{ type: string }> = []
    const connecting = client.connect((event) => events.push(event))
    lastSocket().fireOpen()
    await connecting

    lastSocket().fireClose()
    await vi.advanceTimersByTimeAsync(3000)
    lastSocket().fireOpen()
    await Promise.resolve()
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/3)'))

    // 稳定存续 10s → 预算清零，后续断开重新从第 1 次开始
    await vi.advanceTimersByTimeAsync(10000)
    lastSocket().fireClose()
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('reconnecting (1/3)'))
    expect(events).toHaveLength(0)
  })

  it('disconnect during the reconnect window cancels the retry', async () => {
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    lastSocket().fireOpen()
    await connecting

    lastSocket().fireClose()
    client.disconnect()
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('rejects after the 10s open timeout and closes the socket', async () => {
    vi.useFakeTimers()
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    const socket = lastSocket()

    // attach the rejection handler before the timer fires, otherwise Node sees the
    // rejection as unhandled (the promise settles inside the timer callback)
    const rejects = expect(connecting).rejects.toThrow(/ASR 连接超时/)
    await vi.advanceTimersByTimeAsync(10000)
    await rejects
    expect(socket.readyState).toBe(CLOSED)
    expect(client.isConnected).toBe(false)
  })

  it('derives ws:// from the current origin for a relative API base', async () => {
    const AsrClient = await importClient()
    const client = new AsrClient()
    const connecting = client.connect(() => {})
    const socket = lastSocket()
    expect(socket.url.startsWith(`ws://${window.location.host}`)).toBe(true)
    socket.fireOpen()
    await connecting
  })
})
