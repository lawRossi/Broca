// 触摸设备的 hover 收口：CSS 走 `@media (hover: hover)`（verify-style-contract R5 守），
// 组件里的 `hovered` 状态走这里。两边漏一边就会「点一次永久高亮」。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isHoverCapable, isRealHover } from './hover.ts'

const stubHover = (matches: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('isHoverCapable', () => {
  it('true on the shared test default (desktop mouse)', () => {
    expect(isHoverCapable()).toBe(true)
  })

  it('follows `(hover: hover)` — a phone answers false', () => {
    stubHover(false)
    expect(isHoverCapable()).toBe(false)
  })
})

describe('isRealHover', () => {
  it('accepts a real mouse hover', () => {
    expect(isRealHover(new MouseEvent('mouseenter'))).toBe(true)
    expect(isRealHover()).toBe(true)
  })

  it('rejects everything when the device has no hover', () => {
    stubHover(false)
    expect(isRealHover(new MouseEvent('mouseenter'))).toBe(false)
  })

  it('rejects synthetic mouse events synthesized from a touch (hybrid devices)', () => {
    const event = Object.assign(new MouseEvent('mouseenter'), { sourceCapabilities: { firesTouchEvents: true } })
    expect(isRealHover(event)).toBe(false)
  })

  it('falls back to "hover capable" where matchMedia is missing (SSR / old webview)', () => {
    vi.stubGlobal('matchMedia', undefined)
    expect(isHoverCapable()).toBe(true)
    expect(isRealHover(new MouseEvent('mouseenter'))).toBe(true)
  })
})
