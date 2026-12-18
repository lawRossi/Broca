import { describe, expect, it } from 'vitest'
import { shouldBargeIn } from './bargein'

describe('bargein（播报可打断纯逻辑）', () => {
  it('userSpeechDuringPlaybackCancelsTts', () => {
    // 用户开口 + TTS 正在朗读 → 中止朗读
    expect(shouldBargeIn({ speaking: true, ttsPlaying: true })).toBe(true)
    // 无朗读时开口 → 无需打断
    expect(shouldBargeIn({ speaking: true, ttsPlaying: false })).toBe(false)
    // 没开口（只是朗读中）→ 不触发
    expect(shouldBargeIn({ speaking: false, ttsPlaying: true })).toBe(false)
    expect(shouldBargeIn({ speaking: false, ttsPlaying: false })).toBe(false)
  })
})
