import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureDisplayFrame,
  copyImageToClipboard,
  cropFrame,
  downloadBlob,
  formatSize,
  grabVideoFrame,
  isImageClipboardSupported,
  isScreenshotSupported,
  releaseFrame,
  unsupportedReason,
  type CapturedFrame,
} from './capture.ts'
import {
  clearCaptureGlobals,
  installCanvasStubs,
  installClipboardStub,
  installDisplayMediaStub,
  type CanvasStubs,
} from './canvasStubs.ts'

let canvas: CanvasStubs

beforeEach(() => {
  canvas = installCanvasStubs()
})
afterEach(() => {
  canvas.restore()
  clearCaptureGlobals()
  vi.restoreAllMocks()
})

function frame(overrides: Partial<CapturedFrame> = {}): CapturedFrame {
  return {
    blob: new Blob(['png'], { type: 'image/png' }),
    objectUrl: 'blob:frame',
    width: 800,
    height: 600,
    ...overrides,
  }
}

function fakeStream(): { stream: MediaStream; stop: ReturnType<typeof vi.fn> } {
  const stop = vi.fn()
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream
  return { stream, stop }
}

describe('capability detection', () => {
  it('reports unsupported when getDisplayMedia is missing (jsdom / VS Code webview)', () => {
    expect(isScreenshotSupported()).toBe(false)
    expect(isImageClipboardSupported()).toBe(false)
  })

  it('reports supported once the browser exposes the APIs', () => {
    installDisplayMediaStub({} as MediaStream)
    installClipboardStub()
    expect(isScreenshotSupported()).toBe(true)
    expect(isImageClipboardSupported()).toBe(true)
  })

  it('explains the requirement to the user', () => {
    expect(unsupportedReason()).toContain('HTTPS')
  })
})

describe('grabVideoFrame', () => {
  it('draws the frame at native resolution and encodes PNG', async () => {
    const { stream } = fakeStream()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { value: 1280, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { value: 720, configurable: true })

    const grabbed = await grabVideoFrame(stream)
    expect(grabbed.width).toBe(1280)
    expect(grabbed.height).toBe(720)
    expect(grabbed.blob.type).toBe('image/png')
    expect(canvas.drawImage).toHaveBeenCalledOnce()
  })

  it('fails loudly when the stream yields no frames', async () => {
    const { stream } = fakeStream()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { value: 0, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { value: 0, configurable: true })
    await expect(grabVideoFrame(stream)).rejects.toThrow('未能读取屏幕画面')
  })
})

describe('captureDisplayFrame', () => {
  it('always stops the capture tracks (no lingering "sharing" indicator)', async () => {
    const { stream, stop } = fakeStream()
    const getDisplayMedia = installDisplayMediaStub(stream)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { value: 640, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { value: 480, configurable: true })
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:captured', revokeObjectURL: vi.fn() })

    const captured = await captureDisplayFrame()
    expect(captured).toMatchObject({ objectUrl: 'blob:captured', width: 640, height: 480 })
    expect(stop).toHaveBeenCalledOnce()
    expect(getDisplayMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      }),
    )
  })

  it('stops the tracks even when the frame cannot be read', async () => {
    const { stream, stop } = fakeStream()
    installDisplayMediaStub(stream)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { value: 0, configurable: true })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { value: 0, configurable: true })
    await expect(captureDisplayFrame()).rejects.toThrow('未能读取屏幕画面')
    expect(stop).toHaveBeenCalledOnce()
  })

  it('refuses to call the API when the platform has none', async () => {
    await expect(captureDisplayFrame()).rejects.toThrow(unsupportedReason())
  })
})

describe('cropFrame', () => {
  it('crops at source coordinates with the requested size', async () => {
    const blob = await cropFrame(frame(), { left: 40, top: 20, width: 100, height: 50 })
    expect(blob.type).toBe('image/png')
    expect(canvas.drawImage).toHaveBeenCalledWith(expect.anything(), 40, 20, 100, 50, 0, 0, 100, 50)
  })

  it('rounds fractional rects and never creates a zero-sized canvas', async () => {
    await cropFrame(frame(), { left: 0.4, top: 0.6, width: 0, height: 0 })
    expect(canvas.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 1, 1, 1, 0, 0, 1, 1)
  })
})

describe('clipboard + download fallback', () => {
  it('writes a PNG ClipboardItem', async () => {
    const write = installClipboardStub()
    const blob = new Blob(['png'], { type: 'image/png' })
    await copyImageToClipboard(blob)
    expect(write).toHaveBeenCalledOnce()
    const items = write.mock.calls[0][0] as Array<{ items: Record<string, Blob> }>
    expect(items[0].items['image/png']).toBe(blob)
  })

  it('throws a readable error when the host cannot write images', async () => {
    clearCaptureGlobals()
    await expect(copyImageToClipboard(new Blob(['png']))).rejects.toThrow('不支持写入图片剪贴板')
  })

  it('downloads the blob when the clipboard is unavailable', () => {
    const createObjectURL = vi.fn(() => 'blob:download')
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() })
    const click = vi.fn()
    const anchor = {
      style: {},
      href: '',
      download: '',
      rel: '',
      click,
      remove: vi.fn(),
    } as unknown as HTMLAnchorElement
    vi.spyOn(document, 'createElement').mockReturnValue(anchor)
    vi.spyOn(document.body, 'appendChild').mockImplementation((node) => node)

    downloadBlob(new Blob(['png'], { type: 'image/png' }), 'shot.png')
    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(anchor.download).toBe('shot.png')
    expect(click).toHaveBeenCalledOnce()
  })
})

describe('releaseFrame / formatSize', () => {
  it('revokes the object URL once and tolerates a missing frame', () => {
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL })
    releaseFrame(frame({ objectUrl: 'blob:frame' }))
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:frame')
    expect(() => releaseFrame(null)).not.toThrow()
  })

  it('formats the crop size', () => {
    expect(formatSize({ width: 10, height: 20 })).toBe('10 × 20')
  })
})
