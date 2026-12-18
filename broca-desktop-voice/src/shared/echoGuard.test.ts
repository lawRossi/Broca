import { describe, expect, it } from 'vitest'
import { shouldSuppressVad } from './echoGuard'

describe('echoGuard（回音消除保护纯逻辑）', () => {
  it('播放未在进行 → 永不静默 VAD', () => {
    expect(shouldSuppressVad({ ttsPlaying: false, aecEffective: false })).toBe(false)
    expect(shouldSuppressVad({ ttsPlaying: false, aecEffective: true })).toBe(false)
  })

  it('AEC 不生效 → 朗读期间静默 VAD（半双工退化）', () => {
    expect(shouldSuppressVad({ ttsPlaying: true, aecEffective: false })).toBe(true)
    expect(shouldSuppressVad({ ttsPlaying: true, aecEffective: false, ttsEchoCancelable: true })).toBe(
      true,
    )
  })

  it('原生 TTS 不在 AEC 远端参考路径内 → 即使 aecEffective=true 也要静默', () => {
    // 关键回归：系统原生 TTS（Web Speech / say）回采无法被 Chromium AEC 消掉
    expect(shouldSuppressVad({ ttsPlaying: true, aecEffective: true, ttsEchoCancelable: false })).toBe(
      true,
    )
    // 缺省（未声明可消）按保守处理 → 静默
    expect(shouldSuppressVad({ ttsPlaying: true, aecEffective: true })).toBe(true)
  })

  it('仅当 AEC 生效且 TTS 可被 AEC 消掉 → 朗读期间不禁用 VAD（保留 barge-in）', () => {
    expect(shouldSuppressVad({ ttsPlaying: true, aecEffective: true, ttsEchoCancelable: true })).toBe(
      false,
    )
  })
})
