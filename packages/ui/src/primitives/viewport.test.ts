import { afterEach, describe, expect, it } from 'vitest'
import { availableSpaceBelow, revealInScrollContainer, visualViewportBox, visualViewportOf } from './viewport.ts'

/** jsdom 没有布局：`getBoundingClientRect()` 恒为 0，这里按需伪造尺寸。 */
function stubBox(element: Element, top: number, bottom: number, width = 400): void {
  element.getBoundingClientRect = () =>
    ({
      top,
      bottom,
      left: 0,
      right: width,
      width,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect
}

function scroller(height = 200): HTMLElement {
  const element = document.createElement('div')
  element.style.overflowY = 'auto'
  stubBox(element, 0, height)
  document.body.append(element)
  return element
}

function stubVisualViewport(next: { height: number; offsetTop?: number; scale?: number }): void {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: { height: next.height, offsetTop: next.offsetTop ?? 0, scale: next.scale ?? 1 },
  })
}

afterEach(() => {
  Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: undefined })
  document.body.innerHTML = ''
})

describe('viewport helpers', () => {
  it('visualViewportOf: 没有 API 或双指缩放（scale ≠ 1）时返回 null，调用方回退布局视口', () => {
    expect(visualViewportOf()).toBeNull()

    stubVisualViewport({ height: 400, scale: 2 })
    expect(visualViewportOf()).toBeNull()
    // 缩放中不要接管高度：`visualViewportBox` 退回布局视口。
    expect(visualViewportBox()).toEqual({ top: 0, height: window.innerHeight })

    stubVisualViewport({ height: 400, offsetTop: 24 })
    expect(visualViewportOf()?.height).toBe(400)
    expect(visualViewportBox()).toEqual({ top: 24, height: 400 })
  })

  it('revealInScrollContainer: 控件被裁掉时只滚最近的滚动容器，不多不少', () => {
    const container = scroller(200)
    const field = document.createElement('input')
    stubBox(field, 180, 220)
    container.append(field)

    // 容器可见下沿 200、留 8px 余量 → 需要再滚 220 - 192 = 28。
    expect(revealInScrollContainer(field)).toBe(true)
    expect(container.scrollTop).toBe(28)
  })

  it('revealInScrollContainer: 已经在可视区就不动（键盘收起时不会莫名回滚）', () => {
    const container = scroller(200)
    const field = document.createElement('input')
    stubBox(field, 20, 60)
    container.append(field)

    expect(revealInScrollContainer(field)).toBe(false)
    expect(container.scrollTop).toBe(0)
  })

  it('revealInScrollContainer: align=start 把控件顶到容器上沿（给下拉层腾空间）', () => {
    const container = scroller(200)
    const field = document.createElement('input')
    stubBox(field, 120, 150)
    container.append(field)

    expect(revealInScrollContainer(field, { align: 'start' })).toBe(true)
    // 上沿留 8px 余量 → 内容往上走 112（控件 120 → 8），即 scrollTop 加 112。
    expect(container.scrollTop).toBe(112)
  })

  it('revealInScrollContainer: 控件在可视区上方时向上滚', () => {
    const container = scroller(200)
    const field = document.createElement('input')
    stubBox(field, -40, 0)
    container.append(field)

    // 控件在容器上沿外 40px，留 8px 余量 → 向上滚 48。
    expect(revealInScrollContainer(field)).toBe(true)
    expect(container.scrollTop).toBe(-48)
  })

  it('availableSpaceBelow: 被裁切祖先夹住（移动端键盘弹起后的正文只剩一截）', () => {
    const container = scroller(200)
    const field = document.createElement('input')
    stubBox(field, 160, 190)
    container.append(field)

    // 190 → 200 之间只剩 10px，减掉 4px 间距 = 6px。
    expect(availableSpaceBelow(field)).toBe(6)
  })

  it('availableSpaceBelow: 空间充足时封顶在最大高度（与 CSS 的 240px 一致）', () => {
    const container = scroller(2000)
    const field = document.createElement('input')
    stubBox(field, 10, 40)
    container.append(field)

    expect(availableSpaceBelow(field)).toBe(240)
    expect(availableSpaceBelow(field, { max: 120 })).toBe(120)
  })

  it('availableSpaceBelow: 也算上可视视口（键盘）与自定义间距', () => {
    stubVisualViewport({ height: 300 })
    const field = document.createElement('input')
    document.body.append(field)
    stubBox(field, 250, 280)

    // 280 → 300 剩 20px，gap 默认 4 → 16；把间距调到 12 就只剩 8。
    expect(availableSpaceBelow(field)).toBe(16)
    expect(availableSpaceBelow(field, { gap: 12 })).toBe(8)
  })
})
