import { afterEach, describe, expect, it } from 'vitest'
import { createMockPlatform } from '../testing/index.ts'
import { createPlatformScope, providePlatform, resetPlatformForTests, usePlatform } from './platform.ts'

describe('platform scope', () => {
  afterEach(() => resetPlatformForTests())

  it('keeps independent scopes isolated', () => {
    const first = createPlatformScope()
    const second = createPlatformScope()
    const web = createMockPlatform({ platform: 'web' })
    const vscode = createMockPlatform({ platform: 'vscode' })
    first.provide(web)
    second.provide(vscode)
    expect(first.use().platform).toBe('web')
    expect(second.use().platform).toBe('vscode')
    second.reset()
    expect(() => second.use()).toThrow('PlatformContext has not been provided')
    expect(first.use().platform).toBe('web')
  })

  it('default provider/use share one scope with an explicit reset', () => {
    expect(() => usePlatform()).toThrow()
    providePlatform(createMockPlatform())
    expect(usePlatform().platform).toBe('web')
    resetPlatformForTests()
    expect(() => usePlatform()).toThrow()
  })
})
