import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ScreenshotOverlay from './ScreenshotOverlay.vue'
import { computeContainFit, toSourceRect } from './geometry.ts'
import type { CapturedFrame } from './capture.ts'

/** jsdom viewport: 1024 × 768. */
const VIEWPORT = { width: 1024, height: 768 }
const FRAME: CapturedFrame = {
  blob: new Blob(['png'], { type: 'image/png' }),
  objectUrl: 'blob:frame',
  width: 1000,
  height: 500,
}
const FIT = computeContainFit({ width: FRAME.width, height: FRAME.height }, VIEWPORT)

function mountOverlay(props: Record<string, unknown> = {}) {
  return mount(ScreenshotOverlay, { props: { frame: FRAME, ...props }, attachTo: document.body })
}

/** Dispatch a raw pointer event with real client coordinates (jsdom has no PointerEvent). */
async function pointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number,
  button = 0,
): Promise<void> {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
    button: { value: button },
    pointerId: { value: 1 },
  })
  target.dispatchEvent(event)
  await nextTick()
}

async function press(key: string): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await nextTick()
}

let wrappers: Array<ReturnType<typeof mountOverlay>> = []

beforeEach(() => {
  wrappers = []
})
afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount()
})

function mountTracked(props: Record<string, unknown> = {}) {
  const wrapper = mountOverlay(props)
  wrappers.push(wrapper)
  return wrapper
}

describe('ScreenshotOverlay', () => {
  it('shows the frozen frame letterboxed and hints the shortcuts', () => {
    const wrapper = mountTracked()
    const frame = wrapper.find('[data-testid="screenshot-frame"]')
    expect(frame.exists()).toBe(true)
    expect(frame.attributes('src')).toBe('blob:frame')
    expect((frame.element as HTMLElement).style.top).toBe(`${FIT.top}px`)
    expect(wrapper.text()).toContain('Esc 取消')
    expect(wrapper.find('[data-testid="screenshot-selection"]').exists()).toBe(false)
  })

  it('drags a region and emits the crop in source pixels', async () => {
    const wrapper = mountTracked()
    const root = wrapper.find('[data-testid="screenshot-overlay"]').element as HTMLElement

    await pointer(root, 'pointerdown', 100, 200)
    await pointer(root, 'pointermove', 300, 400)
    await pointer(root, 'pointerup', 300, 400)

    const selection = wrapper.find('[data-testid="screenshot-selection"]')
    expect(selection.exists()).toBe(true)
    // The badge shows the *source* pixel size, not the CSS size.
    expect(wrapper.find('[data-testid="screenshot-size"]').text()).toBe('195 × 195')

    await wrapper.find('[data-testid="screenshot-confirm"]').trigger('click')
    const expected = toSourceRect({ left: 100, top: 200, width: 200, height: 200 }, FIT, {
      width: FRAME.width,
      height: FRAME.height,
    })
    expect(wrapper.emitted('confirm')?.[0]).toEqual([expected])
  })

  it('treats a click without dragging as "take the whole frame"', async () => {
    const wrapper = mountTracked()
    const root = wrapper.find('[data-testid="screenshot-overlay"]').element as HTMLElement

    await pointer(root, 'pointerdown', 10, 10)
    await pointer(root, 'pointerup', 11, 11)
    expect(wrapper.find('[data-testid="screenshot-selection"]').exists()).toBe(true)

    await press('Enter')
    expect(wrapper.emitted('confirm')?.[0]).toEqual([{ left: 0, top: 0, width: FRAME.width, height: FRAME.height }])
  })

  it('confirms with Enter and cancels with Escape', async () => {
    const wrapper = mountTracked()
    const root = wrapper.find('[data-testid="screenshot-overlay"]').element as HTMLElement

    await pointer(root, 'pointerdown', 0, FIT.top)
    await pointer(root, 'pointermove', 100, FIT.top + 100)
    await pointer(root, 'pointerup', 100, FIT.top + 100)

    await press('Enter')
    expect(wrapper.emitted('confirm')).toHaveLength(1)

    await press('Escape')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('ignores Escape / Enter while an IME composition is active', async () => {
    const wrapper = mountTracked()
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'isComposing', { value: true })
    window.dispatchEvent(event)
    await nextTick()
    expect(wrapper.emitted('cancel')).toBeUndefined()
  })

  it('blocks a second confirm while the crop is being copied', async () => {
    const wrapper = mountTracked({ busy: true })
    const root = wrapper.find('[data-testid="screenshot-overlay"]').element as HTMLElement

    await pointer(root, 'pointerdown', 0, FIT.top)
    await pointer(root, 'pointerup', 100, FIT.top + 100)
    // `busy` blocks the gesture entirely, so no stale selection can be confirmed.
    expect(wrapper.find('[data-testid="screenshot-selection"]').exists()).toBe(false)
  })

  it('removes its global listeners on unmount', async () => {
    const wrapper = mountTracked()
    wrapper.unmount()
    wrappers = []
    const before = wrapper.emitted('cancel')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.emitted('cancel')).toEqual(before)
  })
})
