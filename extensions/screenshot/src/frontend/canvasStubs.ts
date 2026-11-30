/**
 * Shared DOM stubs for the screenshot tests.
 *
 * jsdom has no canvas, no `Image` decoder, no `getDisplayMedia` and no image
 * clipboard, so the real capture code paths are exercised against these
 * minimal stand-ins instead of being mocked away.
 */
import { vi } from 'vitest'

export interface CanvasStubs {
  /** `ctx.drawImage` spy — asserts the crop coordinates handed to the canvas. */
  readonly drawImage: ReturnType<typeof vi.fn>
  restore(): void
}

/** Patch canvas 2d context + `toBlob` + `Image` decoding. */
export function installCanvasStubs(): CanvasStubs {
  const drawImage = vi.fn()
  const contextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation((() => ({ drawImage })) as unknown as HTMLCanvasElement['getContext'])
  const toBlobSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((callback: BlobCallback) => callback(new Blob(['png'], { type: 'image/png' })))

  class StubImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_value: string) {
      // Frames are already captured; resolve on the next tick like a real decode.
      setTimeout(() => this.onload?.(), 0)
    }
  }
  vi.stubGlobal('Image', StubImage)

  return {
    drawImage,
    restore() {
      contextSpy.mockRestore()
      toBlobSpy.mockRestore()
      vi.unstubAllGlobals()
    },
  }
}

/** Install a fake image clipboard; returns the `write` spy. */
export function installClipboardStub(): ReturnType<typeof vi.fn> {
  const write = vi.fn(async () => undefined)
  class StubClipboardItem {
    constructor(readonly items: Record<string, Blob>) {}
  }
  vi.stubGlobal('ClipboardItem', StubClipboardItem)
  Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
  return write
}

/** Install a fake `getDisplayMedia`; returns the spy (callers drive the stream). */
export function installDisplayMediaStub(stream: MediaStream | (() => Promise<MediaStream>)): ReturnType<typeof vi.fn> {
  const getDisplayMedia = vi.fn(async () => (typeof stream === 'function' ? await stream() : stream))
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getDisplayMedia } as unknown as MediaDevices,
    configurable: true,
  })
  return getDisplayMedia
}

/** Remove every capture/clipboard global so the next test starts from "unsupported". */
export function clearCaptureGlobals(): void {
  for (const key of ['clipboard', 'mediaDevices'] as const) {
    Object.defineProperty(navigator, key, { value: undefined, configurable: true })
  }
  vi.unstubAllGlobals()
}
