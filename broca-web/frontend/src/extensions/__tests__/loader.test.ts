/* eslint-disable vue/one-component-per-file -- 受控替身：一个文件里需要多个极简 stub */
/**
 * Task 5.1 — the runtime extension loader.
 *
 * The loader is the only place where an extension can hurt the *host*: it decides what
 * gets injected, and it runs before the user has any chance to react. Every case here is
 * therefore about containment, not about the happy path:
 *
 * - a missing `index.json` / an nginx-style HTML answer / a 404'd bundle must leave the
 *   page exactly as it was, with `console.info` as the only trace (an `error` in the
 *   console makes a shipped install look broken);
 * - a foreign `apiVersion` must be rejected **before** the script is injected, because a
 *   bundle built against another contract can corrupt the shared runtime;
 * - an `activate()` that throws must cost exactly one extension.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import {
  createExtensionHost,
  createNavigation,
  ExtensionOutlet,
  type ExtensionContext,
  type ExtensionHost,
  type ExtensionManifest,
  type ExtensionModule,
} from '@broca/features'
import type { PlatformContext } from '@broca/protocol'
import { bootstrapWebExtensions, loadExternalExtensions, type ScriptInjector } from '../loader'
import { resetWebExtensions } from '../state'

const EXT_A: ExtensionManifest = {
  id: 'ext-a',
  name: 'Ext A',
  version: '1.0.0',
  apiVersion: 1,
  loading: 'external',
  entry: './index.js',
}
const EXT_B: ExtensionManifest = {
  id: 'ext-b',
  name: 'Ext B',
  version: '2.0.0',
  apiVersion: 1,
  loading: 'external',
  entry: './index.js',
}

function platform(capabilities: Partial<PlatformContext['capabilities']> = {}): PlatformContext {
  return {
    platform: 'web',
    apiClient: { call: vi.fn(async () => ({ extensions: [] })) } as unknown as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: false,
      screenCapture: false,
      ...capabilities,
    },
  }
}

function createHost(): ExtensionHost {
  return createExtensionHost({
    platform: platform(),
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    sharedGlobals: () => window.__brocaExtensionGlobals,
    screenHost: false,
  })
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as unknown as Response
}

function text(body: string, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => body } as unknown as Response
}

/** Route table keyed by URL suffix; anything unmatched is a 404. */
function fetchRoutes(routes: Record<string, () => Response>): typeof fetch {
  return ((input: RequestInfo | URL) => {
    const url = String(input)
    const key = Object.keys(routes).find((suffix) => url.endsWith(suffix))
    const route = key === undefined ? undefined : routes[key]
    return Promise.resolve(route ? route() : text('Not Found', 404))
  }) as unknown as typeof fetch
}

/**
 * Mirrors `createDomScriptInjector`'s DOM effect (a `<script>` carrying the extension id)
 * and then performs the handshake the real bundle would perform. Doing both is what makes
 * "no script was injected" a meaningful DOM assertion here.
 */
function injectorFor(modules: Record<string, ExtensionModule>, captured: string[]): ScriptInjector {
  return async ({ src, id }) => {
    captured.push(id)
    const element = document.createElement('script')
    element.src = src
    element.dataset.brocaExtensionScript = id
    document.head.appendChild(element)
    window.__brocaExtensionHost?.register(id, modules[id] ?? { activate: () => {} })
  }
}

function noopModule(): ExtensionModule {
  return { activate: () => {} }
}

let infoSpy: ReturnType<typeof vi.spyOn>
let errorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.__brocaExtensionGlobals = { vue }
  window.__brocaExtensionHost = undefined
  resetWebExtensions()
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.__brocaExtensionGlobals
  delete window.__brocaExtensionHost
  for (const element of document.querySelectorAll('[data-broca-extension-script]')) element.remove()
  for (const element of document.querySelectorAll('[data-broca-extension-style]')) element.remove()
})

describe('runtime extension loader', () => {
  it('missing_index_json_is_not_an_error', async () => {
    const host = createHost()
    const errorToast = vi.fn()
    const brokenPlatform: PlatformContext = {
      ...platform(),
      feedback: { success() {}, info() {}, warn() {}, error: errorToast, confirm: async () => true },
    }
    const app = createApp(
      defineComponent({
        setup: () => () => h('div', [h(ExtensionOutlet), h('div', { 'data-testid': 'chat-workspace' }, 'chat')]),
      }),
    )
    const container = document.createElement('div')

    // `bootstrapWebExtensions` is what the host entry calls before mount; it must resolve.
    await expect(
      bootstrapWebExtensions({
        extensionHost: host,
        platform: brokenPlatform,
        baseUrl: '/extensions/',
        fetchImpl: fetchRoutes({ '/extensions/index.json': () => text('Not Found', 404) }),
      }),
    ).resolves.toBeUndefined()

    app.mount(container)

    expect(container.querySelector('[data-testid="chat-workspace"]')?.textContent).toBe('chat')
    // Nothing injected, nothing rendered by the outlet.
    expect(container.querySelector('[data-testid="extension-outlet"]')).toBeNull()
    expect(document.querySelectorAll('[data-broca-extension-script]')).toHaveLength(0)
    // One info line, and no error: an install without extensions is the normal case.
    expect(infoSpy).toHaveBeenCalledTimes(1)
    expect(String(infoSpy.mock.calls[0]?.[0])).toContain('no external extensions')
    expect(errorSpy).not.toHaveBeenCalled()
    // …and no error toast either: a failed *discovery* is not a user-facing error.
    expect(errorToast).not.toHaveBeenCalled()
    app.unmount()
  })

  it('html_instead_of_json_is_not_an_error', async () => {
    const host = createHost()
    const warnSpy = console.warn as unknown as ReturnType<typeof vi.spyOn>
    // nginx SPA fallback: 200 + index.html for a path that does not exist.
    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      fetchImpl: fetchRoutes({ '/extensions/index.json': () => text('<!doctype html><html><body>app</body></html>') }),
    })

    expect(entries).toEqual([])
    expect(infoSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('host_api_mismatch_skips_injection', async () => {
    const host = createHost()
    window.__brocaExtensionGlobals = { vue }
    const captured: string[] = []
    const injectScript = injectorFor({ 'ext-a': noopModule(), 'ext-b': noopModule() }, captured)

    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      injectScript,
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a', 'ext-b'] }),
        '/ext-a/extension.json': () => json({ ...EXT_A, apiVersion: 999 }),
        '/ext-b/extension.json': () => json(EXT_B),
      }),
    })

    const [first, second] = entries
    expect(first).toMatchObject({ id: 'ext-a', status: 'failed' })
    expect(first?.error).toBe('host api mismatch (plugin 999, host 1)')
    // The bundle was never injected — a foreign contract must not reach the runtime.
    expect(captured).toEqual(['ext-b'])
    expect(document.querySelectorAll('[data-broca-extension-script="ext-a"]')).toHaveLength(0)
    // …and the other extension is unaffected.
    expect(second).toMatchObject({ id: 'ext-b', status: 'active' })
    expect(host.states.value.map((entry) => entry.id)).toEqual(['ext-b'])
  })

  it('activate_throw_is_isolated', async () => {
    const host = createHost()
    window.__brocaExtensionGlobals = { vue }
    const captured: string[] = []
    const injectScript = injectorFor(
      {
        'ext-a': {
          activate(): void {
            throw new Error('boom from ext-a')
          },
        },
        'ext-b': {
          activate(context: ExtensionContext): void {
            context.contributions.slot('header-actions', defineComponent({ setup: () => () => h('i') }))
          },
        },
      },
      captured,
    )

    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      injectScript,
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a', 'ext-b'] }),
        '/ext-a/extension.json': () => json(EXT_A),
        '/ext-b/extension.json': () => json(EXT_B),
      }),
    })

    expect(entries[0]).toMatchObject({ id: 'ext-a', status: 'failed', error: 'boom from ext-a' })
    expect(entries[1]).toMatchObject({ id: 'ext-b', status: 'active' })
    // ext-a left nothing behind, ext-b's contribution is live.
    expect(host.registry.contributionsFor('header-actions')).toHaveLength(1)
    expect(captured).toEqual(['ext-a', 'ext-b'])
  })

  it('unsupported_capability_skips_injection', async () => {
    const host = createHost()
    const captured: string[] = []
    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      injectScript: injectorFor({ 'ext-a': noopModule() }, captured),
      capabilities: { treeView: false },
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a'] }),
        '/ext-a/extension.json': () => json({ ...EXT_A, requires: ['treeView'] }),
      }),
    })

    expect(entries[0]).toMatchObject({ id: 'ext-a', status: 'unsupported' })
    expect(captured).toEqual([])
  })

  it('handshake_id_mismatch_marks_failed', async () => {
    const host = createHost()
    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      // A bundle that registers under a foreign id must never be activated.
      injectScript: async ({ id }) => {
        window.__brocaExtensionHost?.register('somebody-else', noopModule())
        expect(id).toBe('ext-a')
      },
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a'] }),
        '/ext-a/extension.json': () => json(EXT_A),
      }),
    })

    expect(entries[0]).toMatchObject({ id: 'ext-a', status: 'failed' })
    expect(entries[0]?.error).toBe('id mismatch (bundle registered as somebody-else)')
    expect(host.states.value).toEqual([])
  })

  it('script_404_marks_failed', async () => {
    const host = createHost()
    const entries = await loadExternalExtensions({
      extensionHost: host,
      baseUrl: '/extensions/',
      timeoutMs: 20,
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a', 'ext-b'] }),
        '/ext-a/extension.json': () => json(EXT_A),
        '/ext-b/extension.json': () => json(EXT_B),
        '/ext-a/index.js': () => text('Not Found', 404),
      }),
      // Mirrors the real injector: a failed/absent bundle rejects.
      injectScript: async ({ id }) => {
        if (id === 'ext-a') throw new Error('script load failed')
        window.__brocaExtensionHost?.register(id, noopModule())
      },
    })

    expect(entries[0]).toMatchObject({ id: 'ext-a', status: 'failed', error: 'script load failed' })
    // The 404 is an extension problem, not a host problem.
    expect(entries[1]).toMatchObject({ id: 'ext-b', status: 'active' })
    expect(errorSpy).not.toHaveBeenCalled()
  })

  /**
   * 回归（Phase 5 评审）：`bootstrapWebExtensions()` 在 `mount()` 之后调用，它的第一个
   * `await` 落在「第一个内置扩展已经注册完 root」之后 —— 旧实现里的 `registry.clear()`
   * 因此会把这个 root 删掉，扩展状态仍是 `active` 却什么都没注册：**整块截图遮罩与热键
   * 静默消失**（真实页面 smoke 抓到的就是这条）。重扫只能释放「它自己加载过的」扩展。
   */
  it('bootstrap_and_reload_only_release_what_the_loader_loaded', async () => {
    const host = createHost()
    // 宿主自己静态激活的内置扩展（截图就是这样注册 root 的）。
    let builtinAlive = 0
    await host.activate(
      {
        activate: (ctx: ExtensionContext) => {
          ctx.contributions.root(() => null, { id: 'overlay' })
          ctx.onDispose(() => {
            builtinAlive += 1
          })
        },
      },
      { id: 'builtin-x', name: 'Builtin X', version: '1.0.0', apiVersion: 1, loading: 'builtin' },
    )
    expect(host.registry.roots()).toHaveLength(1)

    const injected: string[] = []
    await bootstrapWebExtensions({
      extensionHost: host,
      platform: platform(),
      baseUrl: '/extensions/',
      fetchImpl: fetchRoutes({
        '/extensions/index.json': () => json({ extensions: ['ext-a'] }),
        '/ext-a/extension.json': () => json(EXT_A),
      }),
      injectScript: injectorFor({ 'ext-a': noopModule() }, injected),
    })

    // 首次 bootstrap 之后：内置 root 还在，外部扩展也进去了。
    expect(host.registry.roots()).toHaveLength(1)
    expect(host.registry.extensionIds()).toContain('builtin-x')
    expect(injected).toEqual(['ext-a'])

    // 重扫（设置页的「重新扫描」按钮 → `reload()`）：只释放 ext-a，内置扩展不受影响。
    const { useWebExtensions } = await import('../state')
    await useWebExtensions().reload()

    expect(host.registry.roots()).toHaveLength(1)
    expect(host.registry.extensionIds()).toContain('builtin-x')
    // 内置扩展的 disposer 从未被执行过。
    expect(builtinAlive).toBe(0)
    expect(injected).toEqual(['ext-a', 'ext-a'])
  })
})
