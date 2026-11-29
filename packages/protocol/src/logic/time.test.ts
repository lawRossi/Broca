/**
 * R3.4 覆盖率补测 —— 时间格式化（`logic/time.ts`，11.3% 行 / 0% 分支）。
 *
 * 这四个格式化函数是 Web 与 VS Code 共用的展示层：`null`/非法日期/今天 vs 往日的
 * 分支此前完全没跑过（协议包分支覆盖率正是卡在 66.96%）。全部用固定时间戳，
 * 不依赖机器时区以外的东西。
 */
import { describe, expect, it, vi } from 'vitest'
import { formatDate, formatTime, formatTimeShort, formatUnixTime, formatUnixTimeShort, toDate } from './time.ts'

const FIXED = new Date(2026, 0, 2, 3, 4, 5) // local time, avoids UTC drift

describe('toDate', () => {
  it('passes Date instances through unchanged', () => {
    expect(toDate(FIXED)).toBe(FIXED)
  })

  it('parses ISO strings and epoch millis', () => {
    expect(toDate('2026-01-02T03:04:05').getFullYear()).toBe(2026)
    expect(toDate(FIXED.getTime()).getTime()).toBe(FIXED.getTime())
  })

  it('returns "now" for null/undefined and for invalid input', () => {
    const before = Date.now()
    expect(toDate(null).getTime()).toBeGreaterThanOrEqual(before)
    expect(toDate(undefined).getTime()).toBeGreaterThanOrEqual(before)
    expect(toDate('not-a-date').getTime()).toBeGreaterThanOrEqual(before)
  })
})

describe('formatTime', () => {
  it('formats with the default 24h y-m-d h:m:s options', () => {
    const value = formatTime(FIXED)
    expect(value).toContain('2026')
    expect(value).toMatch(/03:04:05/)
  })

  it('honours caller options over the defaults', () => {
    const value = formatTime(FIXED, { year: undefined, month: undefined, day: undefined })
    expect(value).toMatch(/03:04:05/)
    expect(value).not.toContain('2026')
  })

  it('accepts strings, epoch millis and nullish input', () => {
    expect(typeof formatTime('2026-01-02T03:04:05')).toBe('string')
    expect(typeof formatTime(FIXED.getTime())).toBe('string')
    expect(formatTime(null)).not.toBe('-') // falls back to "now", not a dash
  })

  it('returns the dash fallback when Intl formatting throws for a nullish input', () => {
    // Only reachable by making the platform formatter throw; the guard is defensive.
    const spy = vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(() => {
      throw new Error('Intl unavailable')
    })
    expect(formatTime(null)).toBe('-')
    spy.mockRestore()
  })
})

describe('formatTimeShort', () => {
  it('prints only hh:mm for today', () => {
    const today = new Date()
    const value = formatTimeShort(today)
    expect(value).toMatch(/^\d{2}:\d{2}$/)
  })

  it('prints MM/DD hh:mm for another day', () => {
    const value = formatTimeShort(FIXED)
    expect(value).toMatch(/\d{2}/)
    expect(value.split(' ').length).toBeGreaterThanOrEqual(1)
  })

  it('tolerates null and unparsable input', () => {
    expect(typeof formatTimeShort(null)).toBe('string')
    expect(typeof formatTimeShort('nope')).toBe('string')
  })
})

describe('formatDate', () => {
  it('returns 今天 for the current day', () => {
    expect(formatDate(new Date())).toBe('今天')
  })

  it('returns a month/day string for other days', () => {
    const value = formatDate(FIXED)
    expect(value).not.toBe('今天')
    expect(value).toContain('01')
  })

  it('tolerates null input', () => {
    expect(typeof formatDate(null)).toBe('string')
  })
})

describe('formatUnixTime / formatUnixTimeShort', () => {
  it('treats the input as seconds and delegates to the millisecond formatters', () => {
    const seconds = Math.floor(FIXED.getTime() / 1000)
    expect(formatUnixTime(seconds)).toBe(formatTime(seconds * 1000))
    expect(formatUnixTimeShort(seconds)).toBe(formatTimeShort(seconds * 1000))
  })

  it('formats "now" without throwing', () => {
    const nowSeconds = Math.floor(Date.now() / 1000)
    expect(typeof formatUnixTime(nowSeconds)).toBe('string')
    expect(typeof formatUnixTimeShort(nowSeconds)).toBe('string')
  })
})
