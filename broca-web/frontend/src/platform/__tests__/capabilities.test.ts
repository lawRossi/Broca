/**
 * `screenCapture` — the only *browser* capability flag, and the one the screenshot
 * extension's `requires` depends on.
 *
 * Regression it guards: the screenshot extension used to probe `getDisplayMedia` itself
 * inside `activate()` and fire `ctx.notify('warn', …)` when it was missing. That toast
 * appeared on **every reload** of an install served over `http://<LAN-IP>` (no secure
 * context ⇒ no `getDisplayMedia`), including for users who had already disabled the
 * extension, because built-ins activate before the backend's enable flags are synced.
 * The capability is now declared here and enforced by `ExtensionHost`, which marks the
 * extension `unsupported` and never calls `activate()`.
 *
 * The probe must be evaluated when the platform is created: `navigator.mediaDevices` is
 * simply absent in a non-secure context, it never shows up later on the same page.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'

// Same seam as `webPlatform.test.ts`: the context pulls in the HTTP adapter at creation.
vi.mock('@/platform/http', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  http: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))

/** jsdom ships no `mediaDevices`; a test that adds one must remove it again. */
function stubMediaDevices(value: unknown): void {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value })
}

afterAll(() => {
  Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'mediaDevices')
})

describe('web platform capabilities — screenCapture', () => {
  it('is false when the browser exposes no mediaDevices at all (insecure context)', async () => {
    Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'mediaDevices')
    const { createWebPlatform } = await import('@/platform')

    expect(createWebPlatform().capabilities.screenCapture).toBe(false)
  })

  it('is false when mediaDevices exists but has no getDisplayMedia', async () => {
    stubMediaDevices({
      getUserMedia: async () => {
        throw new Error('not used')
      },
    })
    const { createWebPlatform } = await import('@/platform')

    expect(createWebPlatform().capabilities.screenCapture).toBe(false)
  })

  it('is true on a secure context that implements getDisplayMedia', async () => {
    stubMediaDevices({
      getDisplayMedia: async () => {
        throw new Error('not used')
      },
    })
    const { createWebPlatform } = await import('@/platform')

    expect(createWebPlatform().capabilities.screenCapture).toBe(true)
  })

  it('keeps the five previous flags untouched', async () => {
    const { createWebPlatform } = await import('@/platform')

    expect(createWebPlatform().capabilities).toMatchObject({
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
    })
  })
})
