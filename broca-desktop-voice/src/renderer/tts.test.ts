import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TtsController } from './tts'

/**
 * TtsController 单测（node 环境）：用假的 `window.voiceApi.ttsSynthesize` / `Audio` /
 * `URL.createObjectURL` 驱动 Edge TTS 流式播报路径，验证：
 * - 按句切分后逐句合成（流式）；
 * - 合成与播放流水线推进；
 * - stop() 立即停音频、清队列、通知主进程中止、并作废在途合成结果（epoch）；
 * - 合成失败走降级提示。
 */
class FakeAudio {
  static instances: FakeAudio[] = []
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  paused = false
  played = false
  constructor(src: string) {
    this.src = src
    FakeAudio.instances.push(this)
  }
  play(): Promise<void> {
    this.played = true
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
  }
  end(): void {
    this.onended?.()
  }
}

let ttsSynthesize: ReturnType<typeof vi.fn>
let ttsAbortAll: ReturnType<typeof vi.fn>

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  FakeAudio.instances = []
  ttsSynthesize = vi.fn(async (_reqId: string, text: string) => ({
    ok: true,
    audio: Buffer.from(`audio:${text}`, 'utf8').toString('base64'),
  }))
  ttsAbortAll = vi.fn()
  ;(globalThis as unknown as { window: unknown }).window = {
    voiceApi: { ttsSynthesize, ttsAbortAll, ttsAbort: vi.fn() },
  }
  ;(globalThis as unknown as { Audio: unknown }).Audio = FakeAudio
  ;(URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:fake')
  ;(URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
  delete (globalThis as unknown as { Audio?: unknown }).Audio
})

describe('TtsController（Edge TTS 流式播报 / 打断）', () => {
  it('echoCancelable 为 true（<audio> 播报走 Chromium 音频服务，Chrome-wide AEC 能消掉）', () => {
    const tts = new TtsController({ onDegrade: vi.fn() })
    expect(tts.echoCancelable).toBe(true)
  })

  it('speak 整段文本 → 命中句末标点却可派发合成并进入朗读态', async () => {
    const onSpeakingChange = vi.fn()
    const tts = new TtsController({ onDegrade: vi.fn(), onSpeakingChange })
    tts.speak('你好。', { voiceName: 'zh-CN-XiaoxiaoNeural' })
    expect(tts.isSpeaking).toBe(true)
    expect(onSpeakingChange).toHaveBeenCalled()
    await tick()
    expect(ttsSynthesize).toHaveBeenCalledTimes(1)
    expect(ttsSynthesize.mock.calls[0][1]).toBe('你好。')
    expect(ttsSynthesize.mock.calls[0][2]).toBe('zh-CN-XiaoxiaoNeural')
  })

  it('流式：未成句不派发，命中句末后逐句派发', async () => {
    const tts = new TtsController({ onDegrade: vi.fn() })
    tts.enqueue('你好')
    await tick()
    expect(ttsSynthesize).toHaveBeenCalledTimes(0)
    tts.enqueue('。世界！')
    await tick()
    expect(ttsSynthesize.mock.calls.map((c) => c[1])).toEqual(['你好。', '世界！'])
  })

  it('flush 把残留半句作为最后一段派发', async () => {
    const tts = new TtsController({ onDegrade: vi.fn() })
    tts.enqueue('没有句末标点的一段话')
    await tick()
    expect(ttsSynthesize).not.toHaveBeenCalled()
    tts.flush()
    await tick()
    expect(ttsSynthesize).toHaveBeenCalledTimes(1)
    expect(ttsSynthesize.mock.calls[0][1]).toBe('没有句末标点的一段话')
  })

  it('stop() 停音频、清队列并通知主进程中止', async () => {
    const onSpeakingChange = vi.fn()
    const tts = new TtsController({ onDegrade: vi.fn(), onSpeakingChange })
    tts.speak('第一句话。')
    await tick()
    // 进入播放态：有 FakeAudio 实例在播
    expect(FakeAudio.instances.length).toBe(1)
    onSpeakingChange.mockClear()
    tts.stop()
    expect(tts.isSpeaking).toBe(false)
    expect(ttsAbortAll).toHaveBeenCalled()
    expect(FakeAudio.instances[0].paused).toBe(true)
    expect(onSpeakingChange).toHaveBeenCalled()
  })

  it('stop() 后到达的在途合成结果被丢弃（epoch 作废），不会播放', async () => {
    let resolveSynth: (v: { ok: boolean; audio: string }) => void = () => {}
    ttsSynthesize.mockImplementation(
      () => new Promise((r) => (resolveSynth = r)),
    )
    const tts = new TtsController({ onDegrade: vi.fn() })
    tts.speak('稍后到达。')
    await tick()
    tts.stop() // 打断：epoch++
    resolveSynth({ ok: true, audio: btoa('audio') })
    await tick()
    expect(FakeAudio.instances.length).toBe(0) // 没有新的播放实例产生
    expect(tts.isSpeaking).toBe(false)
  })

  it('合成失败 → 走 onDegrade 提示，不崩溃', async () => {
    ttsSynthesize.mockResolvedValue({ ok: false, error: '网络错误' })
    const onDegrade = vi.fn()
    const tts = new TtsController({ onDegrade })
    tts.speak('这句话会合成失败。')
    await tick()
    expect(onDegrade).toHaveBeenCalled()
  })

  it('被主动打断（aborted）的合成失败不弹降级提示', async () => {
    ttsSynthesize.mockResolvedValue({ ok: false, error: 'aborted', aborted: true })
    const onDegrade = vi.fn()
    const tts = new TtsController({ onDegrade })
    tts.speak('被中止的句子。')
    await tick()
    expect(onDegrade).not.toHaveBeenCalled()
  })

  it('NO_AUDIO（文本无可朗读内容）静默跳过，不弹降级提示', async () => {
    ttsSynthesize.mockResolvedValue({ ok: false, error: 'no audio', code: 'NO_AUDIO' })
    const onDegrade = vi.fn()
    const tts = new TtsController({ onDegrade })
    tts.speak('正常句子。')
    await tick()
    expect(onDegrade).not.toHaveBeenCalled()
  })

  it('纯标点/符号句不派发合成（hasSpeakable 守卫）', async () => {
    const tts = new TtsController({ onDegrade: vi.fn() })
    tts.speak('。。。！！')
    await tick()
    expect(ttsSynthesize).not.toHaveBeenCalled()
  })
})
