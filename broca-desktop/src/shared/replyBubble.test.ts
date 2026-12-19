import { describe, expect, it } from 'vitest'
import { estimateReadingMs, replyAutoDismissMs } from './replyBubble'

describe('estimateReadingMs', () => {
  it('空文本 / 纯空白 → 0（不设定时器）', () => {
    expect(estimateReadingMs('')).toBe(0)
    expect(estimateReadingMs('   \n\t ')).toBe(0)
    expect(estimateReadingMs(undefined as unknown as string)).toBe(0)
  })

  it('短文本走 4s 下限', () => {
    expect(estimateReadingMs('你好')).toBe(4000)
  })

  it('中等文本按约 5 字/秒估算', () => {
    // 50 个非空白字符 → 10s
    expect(estimateReadingMs('字'.repeat(50))).toBe(10000)
  })

  it('长文本封顶 30s', () => {
    expect(estimateReadingMs('字'.repeat(10000))).toBe(30000)
  })

  it('空白不计入字数', () => {
    expect(estimateReadingMs('字 字 字 字 字')).toBe(estimateReadingMs('字字字字字'))
  })
})

describe('replyAutoDismissMs', () => {
  it('TTS 正在播报 → 不设定时器（跟随 TTS 生命周期）', () => {
    expect(replyAutoDismissMs('任意回复文本', true)).toBeNull()
  })

  it('TTS 未播报 → 用阅读时长兜底', () => {
    expect(replyAutoDismissMs('字'.repeat(50), false)).toBe(10000)
  })

  it('TTS 未播报且空文本 → 不设定时器', () => {
    expect(replyAutoDismissMs('', false)).toBeNull()
  })
})
