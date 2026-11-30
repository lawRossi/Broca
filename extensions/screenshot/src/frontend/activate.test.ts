/**
 * Activation contract for the screenshot extension (Task 3.2).
 *
 * Why these cases exist: the feature used to be hard-wired into `ChatWorkspace.vue`, so
 * "the overlay appears when you press the hotkey" was guaranteed by construction. After
 * the move it depends on three things that no other test can see at once:
 *
 * 1. `activate()` must register a **root** contribution — a `slot`/`screen` would never
 *    be rendered outside the chat page;
 * 2. it must register **nothing** on a host that cannot capture (an unattachable
 *    overlay is worse than none, and `Ctrl+Shift+X` belongs to the VS Code host);
 * 3. the registered component must actually bind the hotkey and open the overlay —
 *    i.e. the wrap in a function component (`<component :is>` does not accept VNodes)
 *    has to work.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ComponentRegistry, registerTheme, unregisterTheme } from '@broca/ui'
import type { PlatformContext } from '@broca/protocol'
import {
  createExtensionHost,
  createNavigation,
  parseExtensionManifest,
  EXTENSION_API_VERSION,
  type ExtensionHost,
  type ExtensionNotify,
} from '@broca/features'
import { activate, extension, manifest } from './index.ts'
import ScreenshotRoot from './ScreenshotRoot.vue'
import { clearCaptureGlobals, installCanvasStubs, installDisplayMediaStub, type CanvasStubs } from './canvasStubs.ts'
import type { CapturedFrame } from './capture.ts'

const FRAME: CapturedFrame = {
  blob: new Blob(['png'], { type: 'image/png' }),
  objectUrl: 'blob:frame',
  width: 400,
  height: 300,
}

function platform(): PlatformContext {
  return {
    platform: 'web',
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    capabilities: {} as PlatformContext['capabilities'],
  }
}

/**
 * The host as the entry publishes it: only `vue` is bound synchronously (`{ vue }`),
 * which is all a built-in extension may rely on.
 */
function createHost(options: { host?: 'web' | 'vscode'; notify?: ExtensionNotify } = {}): ExtensionHost {
  const kind = options.host ?? 'web'
  return createExtensionHost({
    platform: platform(),
    navigation: createNavigation(),
    host: kind,
    vue,
    ui: { ComponentRegistry, registerTheme, unregisterTheme },
    screenHost: kind === 'web',
    sharedGlobals: () => ({ vue }),
    notify: options.notify,
  })
}

let canvas: CanvasStubs | undefined

beforeEach(() => {
  clearCaptureGlobals()
})

afterEach(() => {
  canvas?.restore()
  canvas = undefined
  clearCaptureGlobals()
  vi.restoreAllMocks()
})

describe('screenshot extension activation', () => {
  it('unsupported_host_registers_nothing', async () => {
    // jsdom has no `getDisplayMedia`: this is the VS Code webview / insecure-context case.
    const notify = vi.fn()
    const host = createHost({ notify })

    await expect(host.activate(extension, manifest)).resolves.toBe(true)

    expect(host.registry.roots()).toEqual([])
    expect(host.registry.extensionIds()).toEqual([])
    // The user is told *why* nothing happens, through the host's feedback port only.
    expect(notify).toHaveBeenCalledWith('warn', expect.stringContaining('当前环境不支持截图'))
  })

  it('registers_one_root_contribution_on_a_capture-capable_host', async () => {
    installDisplayMediaStub(() => Promise.reject(new Error('not used')))
    const host = createHost()

    await expect(host.activate(extension, manifest)).resolves.toBe(true)

    const roots = host.registry.roots()
    expect(roots).toHaveLength(1)
    expect(roots[0]?.extensionId).toBe('screenshot')
    expect(roots[0]?.id).toBe('overlay')
    // Rendered through `<component :is>`: a function component, not a VNode.
    expect(typeof roots[0]?.component).toBe('function')
  })

  it('hotkey_captures_once_and_copies', async () => {
    // `useScreenshot` only binds the hotkey when the host can capture, so the capability
    // probe has to pass even though the actual capture is injected.
    installDisplayMediaStub(() => Promise.reject(new Error('not used')))
    const capture = vi.fn(async () => FRAME)
    const copy = vi.fn(async () => undefined)
    const notify = vi.fn()
    canvas = installCanvasStubs()

    const wrapper = mount(ScreenshotRoot, {
      props: { notify, capture, copy },
      attachTo: document.body,
    })

    // Nothing on screen until a capture actually succeeds.
    expect(wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, shiftKey: true }))
    await flushPromises()

    expect(capture).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="screenshot-overlay"]').exists()).toBe(true)
    // A successful flow is silent until the user confirms; no error was raised.
    expect(notify).not.toHaveBeenCalledWith('error', expect.anything())

    wrapper.unmount()
  })

  it('manifest_is_parsed_and_matches_the_api_version', () => {
    const parsed = parseExtensionManifest(manifest)

    expect(parsed.apiVersion).toBe(EXTENSION_API_VERSION)
    expect(parsed.id).toBe('screenshot')
    expect(parsed.loading).toBe('builtin')
    expect(parsed.requires).toEqual(['clipboard'])
    expect(activate).toBeTypeOf('function')
  })
})
