import { describe, expect, it } from 'vitest'
import { formatContextSize } from './contextSize'

describe('contextSize 格式化', () => {
  it('returns empty string for missing / invalid values', () => {
    expect(formatContextSize(undefined)).toBe('')
    expect(formatContextSize(null)).toBe('')
    expect(formatContextSize(-1)).toBe('')
    expect(formatContextSize(Number.NaN)).toBe('')
    expect(formatContextSize(Number.POSITIVE_INFINITY)).toBe('')
  })

  it('keeps values under 1000 as-is', () => {
    expect(formatContextSize(0)).toBe('0')
    expect(formatContextSize(42)).toBe('42')
    expect(formatContextSize(999)).toBe('999')
  })

  it('compacts thousands with one decimal + k', () => {
    expect(formatContextSize(1000)).toBe('1.0k')
    expect(formatContextSize(145855)).toBe('145.9k')
  })

  it('compacts millions with one decimal + m', () => {
    expect(formatContextSize(1_000_000)).toBe('1.0m')
    expect(formatContextSize(2_340_000)).toBe('2.3m')
  })
})
