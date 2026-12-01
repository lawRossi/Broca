/**
 * 浏览器音频采集回归（迁移自 `broca-web/frontend/src/platform/__tests__/audioRecorder.test.ts`）。
 *
 * `audioRecorder.ts` 是 88 行零覆盖的纯浏览器胶水：安全上下文校验、stream 复用、
 * 16kHz 降采样与 Float32→Int16 转换都没有任何用例。这里用手写 stub 顶替
 * `AudioContext`/`AudioWorkletNode`（jsdom 两个都没有），不触发真实麦克风。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioRecorder } from './audioRecorder.ts'

class FakeTrack {
  readyState: MediaStreamTrackState = 'live'
  stopped = false
  stop(): void {
    this.stopped = true
  }
}

class FakeStream {
  tracks: FakeTrack[]
  constructor(tracks: FakeTrack[] = [new FakeTrack()]) {
    this.tracks = tracks
  }
  getTracks(): FakeTrack[] {
    return this.tracks
  }
}

class FakeWorkletNode {
  port = { onmessage: null as ((event: MessageEvent) => void) | null }
  connected: unknown[] = []
  disconnect = vi.fn()
  context: unknown
  name: string
  options: Record<string, unknown>
  // No parameter properties: the app tsconfig sets `erasableSyntaxOnly`.
  constructor(context: unknown, name: string, options: Record<string, unknown>) {
    this.context = context
    this.name = name
    this.options = options
  }
  connect(target: unknown): void {
    this.connected.push(target)
  }
  emitFrame(samples: Float32Array): void {
    this.port.onmessage?.({ data: samples } as MessageEvent)
  }
}

class FakeGain {
  gain = { value: 1 }
  connected: unknown[] = []
  disconnect = vi.fn()
  connect(target: unknown): void {
    this.connected.push(target)
  }
}

class FakeSource {
  connected: unknown[] = []
  disconnect = vi.fn()
  stream: unknown
  constructor(stream: unknown) {
    this.stream = stream
  }
  connect(target: unknown): void {
    this.connected.push(target)
  }
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null
  static failExplicitRate = false
  static supportsWorklet = true
  sampleRate: number
  destination = { name: 'destination' }
  audioWorklet: { addModule: (url: string) => Promise<void> } | undefined
  closed = false
  close = vi.fn(async () => {
    this.closed = true
  })

  constructor(options?: { sampleRate?: number }) {
    if (options?.sampleRate && FakeAudioContext.failExplicitRate) {
      throw new DOMException('unsupported sample rate', 'NotSupportedError')
    }
    this.sampleRate = options?.sampleRate ?? 48000
    this.audioWorklet = FakeAudioContext.supportsWorklet ? { addModule: vi.fn(async () => {}) } : undefined
    FakeAudioContext.last = this
  }

  createMediaStreamSource(stream: unknown): FakeSource {
    return new FakeSource(stream)
  }
  createGain(): FakeGain {
    return new FakeGain()
  }
}

const getUserMedia = vi.fn(async () => new FakeStream())

function installBrowserEnv(): void {
  // jsdom 没有 `URL.createObjectURL`，而扩展把 AudioWorklet 源码内联成 Blob URL 加载。
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:voice-input-worklet'),
    writable: true,
    configurable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode)
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
}

function uninstallBrowserEnv(): void {
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
}

function lastWorklet(): FakeWorkletNode {
  const recorderContext = FakeAudioContext.last
  expect(recorderContext).not.toBeNull()
  return (recorderContext as unknown as { created?: FakeWorkletNode }).created as FakeWorkletNode
}

describe('AudioRecorder', () => {
  let recorder: AudioRecorder
  const consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => {})

  beforeEach(() => {
    installBrowserEnv()
    FakeAudioContext.failExplicitRate = false
    FakeAudioContext.supportsWorklet = true
    getUserMedia.mockClear()
    consoleDebug.mockClear()
    recorder = new AudioRecorder()
    // capture the worklet node created by the recorder so tests can push frames
    const OriginalWorklet = FakeWorkletNode
    vi.stubGlobal(
      'AudioWorkletNode',
      class extends OriginalWorklet {
        constructor(...args: [unknown, string, Record<string, unknown>]) {
          super(...args)
          ;(FakeAudioContext.last as unknown as { created?: FakeWorkletNode }).created = this
        }
      },
    )
  })

  afterEach(() => {
    recorder.destroy()
    uninstallBrowserEnv()
  })

  it('start rejects outside a secure context (iPhone over plain HTTP)', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    await expect(recorder.start(() => {})).rejects.toThrow(/HTTPS/)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(recorder.isRecording).toBe(false)
  })

  it('start rejects when getUserMedia is unavailable', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
    await expect(recorder.start(() => {})).rejects.toThrow(/getUserMedia/)
  })

  it('start wires source → worklet → zero gain → destination and streams Int16 frames', async () => {
    const frames: ArrayBuffer[] = []
    await recorder.start((data) => frames.push(data))

    expect(recorder.isRecording).toBe(true)
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    })
    expect(FakeAudioContext.last?.sampleRate).toBe(16000)

    const worklet = lastWorklet()
    expect(worklet.name).toBe('pcm-collector')
    expect(worklet.options.processorOptions).toEqual({ targetMs: 128 })
    const gain = worklet.connected[0] as FakeGain
    expect(gain.gain.value).toBe(0)
    expect(gain.connected[0]).toBe(FakeAudioContext.last!.destination)

    worklet.emitFrame(new Float32Array([0, 1, -1]))
    expect(frames).toHaveLength(1)
    expect([...new Int16Array(frames[0]!)]).toEqual([0, 32767, -32768])
  })

  it('falls back to the default sample rate and resamples to 16kHz', async () => {
    FakeAudioContext.failExplicitRate = true
    const frames: ArrayBuffer[] = []
    await recorder.start((data) => frames.push(data))

    expect(FakeAudioContext.last?.sampleRate).toBe(48000)
    const worklet = lastWorklet()
    worklet.emitFrame(new Float32Array([0, 0.5, 1, 0.5, 0, 0.5]))

    // 48k → 16k is a 3:1 decimation (linear interpolation), 6 → 2 samples
    expect(new Int16Array(frames[0]!).length).toBe(2)
  })

  it('start fails when AudioWorklet is missing', async () => {
    FakeAudioContext.supportsWorklet = false
    await expect(recorder.start(() => {})).rejects.toThrow(/AudioWorklet/)
  })

  it('restart reuses a live stream but rebuilds the audio graph', async () => {
    await recorder.start(() => {})
    await recorder.start(() => {})
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })

  it('a dead cached stream is re-requested on the next start', async () => {
    await recorder.start(() => {})
    const stream = (await getUserMedia.mock.results[0]!.value) as FakeStream
    stream.tracks[0]!.readyState = 'ended'
    await recorder.start(() => {})
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  it('frames arriving after stop are dropped', async () => {
    const frames: ArrayBuffer[] = []
    await recorder.start((data) => frames.push(data))
    const worklet = lastWorklet()
    recorder.stop()
    worklet.emitFrame(new Float32Array([0.5, 0.5]))
    expect(frames).toHaveLength(0)
    expect(recorder.isRecording).toBe(false)
  })

  it('stop tears the graph down and releases the microphone (tab indicator off)', async () => {
    await recorder.start(() => {})
    const context = FakeAudioContext.last!
    const stream = (await getUserMedia.mock.results[0]!.value) as FakeStream

    recorder.stop()

    expect(context.close).toHaveBeenCalled()
    expect(recorder.isRecording).toBe(false)
    // 回归：以前为了「下次复用」故意不停 track，结果关掉录音后浏览器 tab 一直显示录音中。
    expect(stream.tracks.every((t) => t.stopped)).toBe(true)
  })

  it('a recording started after stop re-acquires the microphone', async () => {
    const frames: ArrayBuffer[] = []
    await recorder.start((data) => frames.push(data))
    recorder.stop()

    await recorder.start((data) => frames.push(data))

    // 第二次录音必须重新 getUserMedia（权限已授予，不再弹窗），并且能重新出帧。
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(recorder.isRecording).toBe(true)
    lastWorklet().emitFrame(new Float32Array([0, 1, -1]))
    expect(frames).toHaveLength(1)
  })

  it('logs a diagnostic RMS line every 20 frames', async () => {
    await recorder.start(() => {})
    const worklet = lastWorklet()
    for (let i = 0; i < 20; i += 1) worklet.emitFrame(new Float32Array([0.5, 0.5]))
    expect(consoleDebug).toHaveBeenCalledTimes(1)
    expect(String(consoleDebug.mock.calls[0]![0])).toMatch(/frame#20 samples=2 rms=/)
  })

  it('destroy stops the stream tracks as well', async () => {
    await recorder.start(() => {})
    const stream = (await getUserMedia.mock.results[0]!.value) as FakeStream
    recorder.destroy()
    expect(stream.tracks[0]!.stopped).toBe(true)
    expect(recorder.isRecording).toBe(false)
  })

  it('destroy on a never-started recorder is a no-op', () => {
    expect(() => new AudioRecorder().destroy()).not.toThrow()
  })

  it('checkPermission reports false without a secure context or mediaDevices', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    await expect(AudioRecorder.checkPermission()).resolves.toBe(false)

    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    await expect(AudioRecorder.checkPermission()).resolves.toBe(false)
  })

  it('checkPermission stops the probe track and tolerates a rejection', async () => {
    const probe = new FakeStream()
    getUserMedia.mockResolvedValueOnce(probe as never)
    await expect(AudioRecorder.checkPermission()).resolves.toBe(true)
    expect(probe.tracks[0]!.stopped).toBe(true)

    getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError') as never)
    await expect(AudioRecorder.checkPermission()).resolves.toBe(false)
  })
})
