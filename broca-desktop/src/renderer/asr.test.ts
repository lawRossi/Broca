import { describe, expect, it } from 'vitest'
import { asrWsUrlFromRest, float32To16Bit, transcribeSegment } from './asr'

class MockWS {
  binaryType = ''
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: unknown[] = []
  closed = false
  constructor(public url: string) {
    lastWs = this
  }
  send(data: unknown): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
  }
  emit(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) })
  }
}
let lastWs: MockWS | null = null

describe('asr（ASR WebSocket 客户端）', () => {
  it('asrWsUrlFromRest maps http(s) restUrl to ws(s)/api/asr/stream', () => {
    expect(asrWsUrlFromRest('http://localhost:9001')).toBe('ws://localhost:9001/api/asr/stream')
    expect(asrWsUrlFromRest('https://host/')).toBe('wss://host/api/asr/stream')
  })

  it('float32To16Bit converts range to s16', () => {
    const out = float32To16Bit(new Float32Array([0, 1, -1]))
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(32767)
    expect(out[2]).toBe(-32768)
  })

  it('transcribeSegment sends pcm frames after ready, sends stop, accumulates finals until done', async () => {
    lastWs = null
    const pcm = new Float32Array(1600).fill(0.5)
    const p = transcribeSegment('ws://x/api/asr/stream', pcm, {
      WebSocketImpl: MockWS as unknown as typeof WebSocket,
      frameBytes: 400,
      timeoutMs: 5000,
    })
    const ws = lastWs as unknown as MockWS
    expect(ws).toBeTruthy()
    // loading 阶段不发送
    ws.emit({ type: 'status', state: 'loading' })
    expect(ws.sent.length).toBe(0)
    // ready → 发分帧 + stop
    ws.emit({ type: 'status', state: 'ready' })
    expect(ws.sent.length).toBeGreaterThan(1)
    const last = ws.sent[ws.sent.length - 1] as string
    expect(JSON.parse(last)).toEqual({ type: 'stop' })
    // finals 累加
    ws.emit({ type: 'final', text: '你好' })
    ws.emit({ type: 'final', text: '世界' })
    ws.emit({ type: 'status', state: 'done' })
    await expect(p).resolves.toBe('你好世界')
    expect(ws.closed).toBe(true)
  })

  it('transcribeSegment sends config client_vad frame before pcm (skip backend re-VAD)', async () => {
    lastWs = null
    const pcm = new Float32Array(1600).fill(0.5)
    const p = transcribeSegment('ws://x/api/asr/stream', pcm, {
      WebSocketImpl: MockWS as unknown as typeof WebSocket,
      frameBytes: 400,
      timeoutMs: 5000,
    })
    const ws = lastWs as unknown as MockWS
    ws.emit({ type: 'status', state: 'ready' })
    // 第一帧必须是 config（在音频帧之前）
    const first = JSON.parse(ws.sent[0] as string)
    expect(first).toEqual({ type: 'config', sample_rate: 16000, client_vad: true })
    // 之后才是二进制音频帧
    expect(ws.sent[1]).toBeInstanceOf(ArrayBuffer)
    ws.emit({ type: 'status', state: 'done' })
    await p
  })

  it('transcribeSegment rejects on error frame', async () => {
    lastWs = null
    const p = transcribeSegment('ws://x/api/asr/stream', new Float32Array(16), {
      WebSocketImpl: MockWS as unknown as typeof WebSocket,
      timeoutMs: 5000,
    })
    const ws = lastWs as unknown as MockWS
    ws.emit({ type: 'error', message: 'model not loaded' })
    await expect(p).rejects.toThrow('model not loaded')
  })

  it('transcribeSegment rejects when connection errors (endpoint missing)', async () => {
    lastWs = null
    const p = transcribeSegment('ws://x/api/asr/stream', new Float32Array(16), {
      WebSocketImpl: MockWS as unknown as typeof WebSocket,
      timeoutMs: 5000,
    })
    const ws = lastWs as unknown as MockWS
    ws.onerror?.()
    await expect(p).rejects.toThrow(/ASR 连接失败/)
  })
})
