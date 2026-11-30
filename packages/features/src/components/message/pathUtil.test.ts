import { describe, expect, it } from 'vitest'
import { fileBaseName } from './pathUtil.ts'

describe('fileBaseName', () => {
  it('returns the last segment for POSIX and Windows paths', () => {
    expect(fileBaseName('/a/b/README.md')).toBe('README.md')
    expect(fileBaseName('C:\\ws\\x.ts')).toBe('x.ts')
  })

  it('returns an empty path unchanged so callers can fall back to the full path', () => {
    expect(fileBaseName('')).toBe('')
  })

  it('handles a trailing separator by keeping the empty tail last', () => {
    // `'/a/b/'.split(…)` → ['', 'a', 'b', ''] → `''` is falsy, so the documented
    // fallback returns the input rather than an empty title.
    expect(fileBaseName('/a/b/')).toBe('/a/b/')
  })
})
