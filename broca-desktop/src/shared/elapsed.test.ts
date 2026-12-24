import { describe, expect, it } from 'vitest'
import { formatElapsed } from './elapsed'

describe('formatElapsed（运行计时格式化）', () => {
  it('不足 1 分钟 → 0:SS', () => {
    expect(formatElapsed(0)).toBe('0:00')
    expect(formatElapsed(5_000)).toBe('0:05')
    expect(formatElapsed(59_999)).toBe('0:59')
  })

  it('分钟级 → M:SS（秒补零）', () => {
    expect(formatElapsed(60_000)).toBe('1:00')
    expect(formatElapsed(83_000)).toBe('1:23')
    expect(formatElapsed(600_000)).toBe('10:00')
  })

  it('小时级 → H:MM:SS', () => {
    expect(formatElapsed(3_600_000)).toBe('1:00:00')
    expect(formatElapsed(3_661_000)).toBe('1:01:01')
  })

  it('非法/负值按 0 处理', () => {
    expect(formatElapsed(-5_000)).toBe('0:00')
    expect(formatElapsed(Number.NaN)).toBe('0:00')
  })
})
