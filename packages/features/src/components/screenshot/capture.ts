/**
 * Screen-capture plumbing for the chat screenshot component.
 *
 * Flow (all browser-native, no third-party dependency):
 *   getDisplayMedia() → grab one frame into a PNG blob → user crops it in the
 *   overlay → crop again + write to the image clipboard.
 *
 * Everything here is defensive: capture is only *offered* when the API exists
 * (Chromium/Firefox/Safari on a secure context), the stream is always stopped
 * (otherwise the browser keeps showing "sharing your screen"), and a failing
 * clipboard write degrades to a PNG download instead of losing the shot.
 */
import type { Rect, Size } from './geometry.ts'

/** A frozen frame the user can crop. `objectUrl` must be revoked via `releaseFrame`. */
export interface CapturedFrame {
  readonly blob: Blob
  readonly objectUrl: string
  readonly width: number
  readonly height: number
}

/** Chromium-only picker hints; other engines ignore unknown dictionary members. */
interface CaptureHints extends DisplayMediaStreamOptions {
  /** Pre-select the current tab in the picker (the usual screenshot intent). */
  readonly preferCurrentTab?: boolean
  /** Allow the current tab to be picked at all (default is `exclude`). */
  readonly selfBrowserSurface?: 'include' | 'exclude'
}

/**
 * True when this platform can capture the screen at all.
 *
 * `getDisplayMedia` requires a secure context (https or localhost) *and* the
 * browser's picker, so VS Code webviews / restricted hosts correctly report
 * false and the component stays invisible instead of throwing on hotkey.
 */
export function isScreenshotSupported(): boolean {
  if (typeof navigator === 'undefined') return false
  const media = navigator.mediaDevices as MediaDevices | undefined
  return typeof media?.getDisplayMedia === 'function'
}

/** True when the runtime can write images to the clipboard (Chromium, Safari 13.1+). */
export function isImageClipboardSupported(): boolean {
  if (typeof navigator === 'undefined' || typeof ClipboardItem === 'undefined') return false
  return typeof navigator.clipboard?.write === 'function'
}

/** Human-readable reason for the user, shared by the overlay and the composable. */
export function unsupportedReason(): string {
  return '当前环境不支持截图（需要 HTTPS 或 localhost，且浏览器允许屏幕捕获）'
}

/** Wait until the `srcObject` video has a decodable frame. */
async function waitForFirstFrame(video: HTMLVideoElement): Promise<void> {
  if (video.readyState < 2 /* HAVE_CURRENT_DATA */) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        video.removeEventListener('loadeddata', done)
        video.removeEventListener('error', done)
        resolve()
      }
      video.addEventListener('loadeddata', done)
      video.addEventListener('error', done)
    })
  }
  try {
    await video.play()
  } catch {
    // Muted autoplay is allowed everywhere; a rejection still leaves the first
    // frame available from `loadeddata`, so this is not fatal.
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('截图编码失败'))
    }, 'image/png')
  })
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持 canvas 截图')
  return context
}

/** Grab a single frame out of a live capture stream and encode it as PNG. */
export async function grabVideoFrame(stream: MediaStream): Promise<{ blob: Blob; width: number; height: number }> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  try {
    await waitForFirstFrame(video)
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height) throw new Error('未能读取屏幕画面')
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    context2d(canvas).drawImage(video, 0, 0, width, height)
    return { blob: await canvasToBlob(canvas), width, height }
  } finally {
    try {
      video.pause()
    } catch {
      // jsdom / detached elements: nothing to pause.
    }
    video.srcObject = null
  }
}

/** Ask the user for a screen/window/tab and freeze one frame of it. */
export async function captureDisplayFrame(): Promise<CapturedFrame> {
  if (!isScreenshotSupported()) throw new Error(unsupportedReason())
  const options: CaptureHints = {
    video: { frameRate: 30 },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
  }
  const stream = await navigator.mediaDevices.getDisplayMedia(options)
  try {
    const { blob, width, height } = await grabVideoFrame(stream)
    return { blob, objectUrl: URL.createObjectURL(blob), width, height }
  } finally {
    // Always release the capture: a live track keeps the OS "sharing" banner up
    // and would leave the mic/camera indicator running after the shot.
    for (const track of stream.getTracks()) track.stop()
  }
}

/** Drop the object URL backing a frame (idempotent, safe to call twice). */
export function releaseFrame(frame: CapturedFrame | null | undefined): void {
  if (!frame?.objectUrl) return
  try {
    URL.revokeObjectURL(frame.objectUrl)
  } catch {
    // Some hosts (jsdom) do not implement revokeObjectURL.
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('截图数据无法解码'))
    image.src = url
  })
}

/** Crop `rect` (source pixels) out of the frame and re-encode it as PNG. */
export async function cropFrame(frame: CapturedFrame, rect: Rect): Promise<Blob> {
  const width = Math.max(Math.round(rect.width), 1)
  const height = Math.max(Math.round(rect.height), 1)
  const image = await loadImage(frame.objectUrl)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  context2d(canvas).drawImage(image, Math.round(rect.left), Math.round(rect.top), width, height, 0, 0, width, height)
  return await canvasToBlob(canvas)
}

/** Write a PNG blob to the system clipboard. Throws when the host cannot. */
export async function copyImageToClipboard(blob: Blob): Promise<void> {
  if (!isImageClipboardSupported()) throw new Error('当前浏览器不支持写入图片剪贴板')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

/** Last-resort fallback: hand the PNG to the browser's download flow. */
export function downloadBlob(blob: Blob, filename = 'broca-screenshot.png'): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  // The download has already been handed off; revoke on the next tick so Safari
  // does not read a dead URL.
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // ignore
    }
  }, 0)
}

/** `1234 × 567`, used by the overlay's size badge and the toast. */
export function formatSize(size: Size): string {
  return `${Math.round(size.width)} × ${Math.round(size.height)}`
}
