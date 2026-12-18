/**
 * 适配器选择与 Web 适配器的行为契约。
 *
 * 最重要的两条：
 * 1. `platform.hostBridge.asr` 存在且可用时**原样返回**它（VS Code 形态：绝不能装第二份
 *    麦克风实现，也不许顺手建连）；
 * 2. 否则用扩展自带的 `AsrClient` + `AudioRecorder`（Web 形态），订阅不建连、`start()` 才建连。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWebAdapter, resolveAdapter, toMicError, type AsrClientPort, type AudioRecorderPort } from './adapter.ts'
import type { AsrEvent } from './asrClient.ts'

function makeClient() {
  let sink: ((event: AsrEvent) => void) | null = null
  return {
    connect: vi.fn(async (onEvent: (event: AsrEvent) => void) => {
      sink = onEvent
    }),
    sendAudioFrame: vi.fn(),
    finish: vi.fn(async () => {}),
    disconnect: vi.fn(() => {
      sink = null
    }),
    /** 测试辅助：模拟服务端推事件。 */
    emit(event: AsrEvent) {
      sink?.(event)
    },
  } satisfies AsrClientPort & { emit(event: AsrEvent): void }
}

function makeRecorder() {
  return {
    // 形参显式声明：否则 `mock.calls` 是空元组，取不到回调参数。
    start: vi.fn(async (_onFrame: (data: ArrayBuffer) => void) => {}),
    stop: vi.fn(),
  } satisfies AudioRecorderPort
}

function makeBridge(supported = true) {
  return {
    supported,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    onEvent: vi.fn(() => () => {}),
  }
}

describe('resolveAdapter', () => {
  it('prefers platform asr bridge', () => {
    const bridge = makeBridge(true)
    const client = makeClient()

    const adapter = resolveAdapter({ hostBridge: { asr: bridge } }, { client, recorder: makeRecorder() })

    expect(adapter).toBe(bridge)
    // 选择宿主实现时绝不能顺手建连（订阅 ≠ 连接）。
    expect(client.connect).not.toHaveBeenCalled()
  })

  it('falls back to the built-in web adapter when the host has no asr port', () => {
    const client = makeClient()

    const adapter = resolveAdapter({}, { client, recorder: makeRecorder() })

    expect(adapter).not.toBe(undefined)
    expect(adapter.onEvent).toBeTypeOf('function')
    expect(client.connect).not.toHaveBeenCalled()
  })

  it('falls back to the built-in web adapter when the host bridge is unsupported', () => {
    const bridge = makeBridge(false)

    const adapter = resolveAdapter({ hostBridge: { asr: bridge } }, { client: makeClient(), recorder: makeRecorder() })

    expect(adapter).not.toBe(bridge)
  })

  it('tolerates a null platform (unit tests / non-hosted renders)', () => {
    const adapter = resolveAdapter(null, { client: makeClient(), recorder: makeRecorder() })

    expect(adapter.onEvent).toBeTypeOf('function')
  })
})

describe('createWebAdapter', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    // `supported` 需要 WebSocket + getUserMedia 两条链路都“看起来”存在。
    vi.stubGlobal('WebSocket', originalWebSocket ?? class {})
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
      configurable: true,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  })

  it('subscribe does not connect; start connects then starts capturing', async () => {
    const client = makeClient()
    const recorder = makeRecorder()
    const adapter = createWebAdapter({ client, recorder })

    const events: unknown[] = []
    adapter.onEvent((event) => events.push(event))
    expect(client.connect).not.toHaveBeenCalled()

    await adapter.start()

    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(recorder.start).toHaveBeenCalledTimes(1)
    expect(events).toEqual([])

    // 采集到的帧必须转给 ASR 通道，否则「连上了但一帧没发」= 点了麦克风没反应。
    const onFrame = recorder.start.mock.calls[0]![0] as (data: ArrayBuffer) => void
    const frame = new ArrayBuffer(8)
    onFrame(frame)
    expect(client.sendAudioFrame).toHaveBeenCalledWith(frame)
  })

  it('forwards server events in AsrAdapterEvent shape', async () => {
    const client = makeClient()
    const adapter = createWebAdapter({ client, recorder: makeRecorder() })
    const events: unknown[] = []
    adapter.onEvent((event) => events.push(event))
    await adapter.start()

    client.emit({ type: 'status', state: 'ready' })
    client.emit({ type: 'partial', text: '你' })
    client.emit({ type: 'final', text: '你好' })
    client.emit({ type: 'error', message: 'ASR 连接已断开' })

    expect(events).toEqual([
      { type: 'status' },
      { type: 'partial', text: '你' },
      { type: 'final', text: '你好' },
      { type: 'error', error: 'ASR 连接已断开' },
    ])
  })

  it('stop releases the capture and closes the socket', async () => {
    const client = makeClient()
    const recorder = makeRecorder()
    const adapter = createWebAdapter({ client, recorder })
    adapter.onEvent(() => {})
    await adapter.start()

    await adapter.stop()

    expect(recorder.stop).toHaveBeenCalledTimes(1)
    // 非流式引擎：stop 先 flush（finish）再断开，避免丢尾部语音段。
    expect(client.finish).toHaveBeenCalledTimes(1)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })

  it('stop still disconnects when finish rejects', async () => {
    const client = makeClient()
    client.finish.mockRejectedValueOnce(new Error('boom'))
    const recorder = makeRecorder()
    const adapter = createWebAdapter({ client, recorder })
    adapter.onEvent(() => {})
    await adapter.start()

    await adapter.stop()

    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })

  it('a failed start cleans up and surfaces a readable message', async () => {
    const client = makeClient()
    const recorder = makeRecorder()
    recorder.start.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    const adapter = createWebAdapter({ client, recorder })
    adapter.onEvent(() => {})

    await expect(adapter.start()).rejects.toThrow('麦克风权限被拒绝')
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(recorder.stop).toHaveBeenCalledTimes(1)
  })

  it('detaching the subscriber releases the capture too', async () => {
    const client = makeClient()
    const recorder = makeRecorder()
    const adapter = createWebAdapter({ client, recorder })
    const detach = adapter.onEvent(() => {})
    await adapter.start()

    detach()

    expect(recorder.stop).toHaveBeenCalledTimes(1)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })
})

describe('toMicError', () => {
  it('maps DOMException names to the messages shipped before the migration', () => {
    expect(toMicError(new DOMException('x', 'NotAllowedError')).message).toBe('麦克风权限被拒绝')
    expect(toMicError(new DOMException('x', 'SecurityError')).message).toBe('麦克风权限被拒绝')
    expect(toMicError(new DOMException('x', 'NotFoundError')).message).toBe('未找到麦克风设备')
    expect(toMicError(new DOMException('x', 'OverconstrainedError')).message).toBe('未找到麦克风设备')
    expect(toMicError(new Error('boom')).message).toBe('boom')
    expect(toMicError('plain string').message).toBe('plain string')
  })
})
