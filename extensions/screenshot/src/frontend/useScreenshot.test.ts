import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, type VNodeChild } from 'vue'
import ScreenshotOverlay from './ScreenshotOverlay.vue'
import { useScreenshot, isUserCancellation, type UseScreenshotOptions } from './useScreenshot.ts'
import type { CapturedFrame } from './capture.ts'
import type { Rect } from './geometry.ts'
import { clearCaptureGlobals, installCanvasStubs, installDisplayMediaStub, type CanvasStubs } from './canvasStubs.ts'

const FRAME: CapturedFrame = {
  blob: new Blob(['png'], { type: 'image/png' }),
  objectUrl: 'blob:frame',
  width: 400,
  height: 300,
}

let canvas: CanvasStubs
let wrapper: VueWrapper | undefined

beforeEach(() => {
  canvas = installCanvasStubs()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  canvas.restore()
  clearCaptureGlobals()
  vi.restoreAllMocks()
})

interface Harness {
  wrapper: VueWrapper
  capture: ReturnType<typeof vi.fn>
  copy: ReturnType<typeof vi.fn>
  notify: ReturnType<typeof vi.fn>
}

/** State exposed by the harness `setup()` (refs are unwrapped by the render `this`). */
interface HarnessState {
  readonly phase: string
  readonly frame: CapturedFrame | null
  readonly busy: boolean
  readonly confirm: (rect: Rect) => Promise<void>
  readonly cancel: () => void
}

function mountHarness(overrides: Partial<UseScreenshotOptions> = {}): Harness {
  const capture = vi.fn(async () => FRAME)
  const copy = vi.fn(async () => undefined)
  const notify = vi.fn()
  const Host = defineComponent({
    setup() {
      // `notify` is required after the move into the extension (the host's
      // feedback port is the only sink); a case may still override it.
      return { ...useScreenshot({ capture, copy, ...overrides, notify: overrides.notify ?? notify }) }
    },
    render() {
      const state = this as unknown as HarnessState
      const children: VNodeChild[] = [h('span', { 'data-testid': 'phase' }, state.phase)]
      if (state.frame) {
        children.push(
          h(ScreenshotOverlay, {
            frame: state.frame,
            busy: state.busy,
            onConfirm: (rect: Rect) => {
              void state.confirm(rect)
            },
            onCancel: () => state.cancel(),
          }),
        )
      }
      return h('div', children)
    },
  })
  wrapper = mount(Host, { attachTo: document.body })
  return { wrapper, capture, copy, notify }
}

async function hotkey(init: KeyboardEventInit = { key: 'x', ctrlKey: true, shiftKey: true }): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', init))
  await flushPromises()
}

/**
 * Drag a region over the overlay and confirm it. jsdom has no `PointerEvent`, so
 * the raw events are dispatched by hand; the settled assertion is "the overlay
 * closed", which is how the host learns the flow finished (copy *or* fallback).
 */
async function dragAndConfirm(host: VueWrapper): Promise<void> {
  const root = host.find('[data-testid="screenshot-overlay"]').element as HTMLElement
  const event = (type: string, x: number, y: number): void => {
    const raw = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(raw, {
      clientX: { value: x },
      clientY: { value: y },
      button: { value: 0 },
      pointerId: { value: 1 },
    })
    root.dispatchEvent(raw)
  }
  event('pointerdown', 10, 10)
  event('pointermove', 110, 110)
  event('pointerup', 110, 110)
  await flushPromises()
  await host.find('[data-testid="screenshot-confirm"]').trigger('click')
}

/** `dragAndConfirm` + wait until the overlay closed (the flow settled). */
async function selectAndConfirm(host: VueWrapper): Promise<void> {
  await dragAndConfirm(host)
  // PNG decoding is a genuinely async step (a timer under the test stubs), so
  // poll for the settled state instead of assuming a single tick is enough.
  await vi.waitFor(() => {
    expect(host.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)
  })
}

describe('useScreenshot', () => {
  it('captures on Ctrl/Cmd+Shift+X and copies the crop to the clipboard', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)

    await hotkey()
    expect(host.capture).toHaveBeenCalledOnce()
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(true)

    await selectAndConfirm(host.wrapper)
    expect(host.copy).toHaveBeenCalledOnce()
    expect(host.notify).toHaveBeenCalledWith('success', expect.stringContaining('已复制到剪贴板'))
    // The overlay closes and nothing is pushed into the chat input.
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)
    expect(host.wrapper.find('[data-testid="phase"]').text()).toBe('idle')
  })

  it('accepts the macOS Cmd variant', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    await hotkey({ key: 'X', metaKey: true, shiftKey: true })
    expect(host.capture).toHaveBeenCalledOnce()
  })

  it('ignores other combos and key repeat', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    await hotkey({ key: 'x', ctrlKey: true })
    await hotkey({ key: 'x', ctrlKey: true, shiftKey: true, repeat: true })
    expect(host.capture).not.toHaveBeenCalled()
  })

  it('does not bind the hotkey when the host cannot capture', async () => {
    // No `navigator.mediaDevices` (e.g. VS Code webview): Ctrl+Shift+X must stay
    // available to the host instead of being swallowed.
    const host = mountHarness()
    await hotkey()
    expect(host.capture).not.toHaveBeenCalled()
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)
  })

  it('stays silent when the user dismisses the browser picker', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    host.capture.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    await hotkey()
    expect(host.notify).not.toHaveBeenCalled()
    expect(host.wrapper.find('[data-testid="phase"]').text()).toBe('idle')
  })

  it('reports a real capture failure', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    host.capture.mockRejectedValueOnce(new Error('未能读取屏幕画面'))
    await hotkey()
    expect(host.notify).toHaveBeenCalledWith('error', '未能读取屏幕画面')
  })

  it('falls back to a download when the clipboard rejects', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    host.copy.mockRejectedValueOnce(new Error('clipboard blocked'))
    // jsdom's createObjectURL only accepts *its own* Blob instances; the encoder
    // stub hands back a plain one, so pin the URL instead of exercising jsdom's.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download')
    const click = vi.fn()
    const anchor = { href: '', download: '', rel: '', click, remove: vi.fn() } as unknown as HTMLAnchorElement
    // Only intercept the `<a>` the download path builds — every other element
    // (canvas, the overlay Vue renders) must stay a real DOM node.
    const realCreateElement = document.createElement.bind(document)
    const createElement = vi
      .spyOn(document, 'createElement')
      .mockImplementation(((tagName: string, options?: ElementCreationOptions) =>
        tagName.toLowerCase() === 'a' ? anchor : realCreateElement(tagName, options)) as typeof document.createElement)
    const appendChild = vi.spyOn(document.body, 'appendChild').mockImplementation((node) => node)

    await hotkey()
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(true)
    await dragAndConfirm(host.wrapper)
    await vi.waitFor(() => expect(host.notify).toHaveBeenCalled())

    expect(host.notify).toHaveBeenCalledWith('warn', expect.stringContaining('已改为下载'))
    expect(anchor.download).toBe('broca-screenshot.png')
    expect(anchor.href).toBe('blob:download')
    expect(click).toHaveBeenCalledOnce()
    appendChild.mockRestore()
    createElement.mockRestore()
  })

  it('cancels with Escape without copying', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    await hotkey()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(host.wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)
    expect(host.copy).not.toHaveBeenCalled()
  })

  it('never opens two captures at once', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    await hotkey()
    await hotkey()
    expect(host.capture).toHaveBeenCalledOnce()
  })

  it('drops the keydown binding on unmount', async () => {
    installDisplayMediaStub({} as MediaStream)
    const host = mountHarness()
    host.wrapper.unmount()
    wrapper = undefined
    await hotkey()
    expect(host.capture).not.toHaveBeenCalled()
  })
})

describe('isUserCancellation', () => {
  it('recognises the picker-dismissed errors only', () => {
    expect(isUserCancellation(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toBe(true)
    expect(isUserCancellation(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true)
    expect(isUserCancellation(new Error('boom'))).toBe(false)
    expect(isUserCancellation('nope')).toBe(false)
    expect(isUserCancellation(null)).toBe(false)
  })
})
