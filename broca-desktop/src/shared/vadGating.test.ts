import { describe, expect, it } from 'vitest'
import {
  msToSamples,
  passesMinSpeech,
  samplesToMs,
  thresholdsFromConfig,
  vadFrameOptions,
  VAD_SAMPLE_RATE,
} from './vadGating'

describe('vadGating（VAD 门控纯逻辑）', () => {
  it('passesMinSpeech filters noise shorter than minSpeechMs', () => {
    // 250ms 语音 @16k = 4000 samples
    expect(passesMinSpeech(4000, 250)).toBe(true)
    // 200ms = 3200 samples < 250ms → 过滤
    expect(passesMinSpeech(3200, 250)).toBe(false)
    // 恰好等于阈值 → 通过
    expect(passesMinSpeech(msToSamples(250), 250)).toBe(true)
    // 空段 → 过滤
    expect(passesMinSpeech(0, 250)).toBe(false)
  })

  it('samplesToMs / msToSamples round-trip at 16k', () => {
    expect(VAD_SAMPLE_RATE).toBe(16000)
    expect(samplesToMs(8000)).toBe(500)
    expect(msToSamples(500)).toBe(8000)
    expect(samplesToMs(16000)).toBe(1000)
  })

  it('thresholdsFromConfig derives negative = positive - 0.15 (clamped >= 0)', () => {
    expect(thresholdsFromConfig(0.5)).toEqual({
      positiveSpeechThreshold: 0.5,
      negativeSpeechThreshold: 0.35,
    })
    expect(thresholdsFromConfig(0.1).negativeSpeechThreshold).toBe(0)
    expect(thresholdsFromConfig(2).positiveSpeechThreshold).toBe(1)
  })

  it('vadFrameOptions maps config.vad.* to FrameProcessorOptions fields', () => {
    const opts = vadFrameOptions({ threshold: 0.6, minSilenceMs: 400, minSpeechMs: 250 })
    expect(opts.redemptionMs).toBe(400) // vad.minSilenceMs → redemptionMs（400ms 切断）
    expect(opts.minSpeechMs).toBe(250)
    expect(opts.positiveSpeechThreshold).toBe(0.6)
    expect(opts.negativeSpeechThreshold).toBeCloseTo(0.45)

    // 配置改成 800ms → redemptionMs 跟随（G3/F1 可配）
    expect(vadFrameOptions({ threshold: 0.5, minSilenceMs: 800, minSpeechMs: 250 }).redemptionMs).toBe(800)
  })
})
