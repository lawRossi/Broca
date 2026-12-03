import { describe, it, expect, beforeEach } from 'vitest'
import { createApp, h } from 'vue'
import { providePlatform, resetPlatformForTests, type PlatformContext } from '@broca/protocol'
import { useTheme, THEME_STORAGE_KEY, LEGACY_THEME_KEYS, VSCODE_FOLLOW } from './useTheme'
import { ThemeProvider, useThemeApi } from './ThemeProvider'
import { firstFrameThemeAttribute, resolveInitialTheme } from './firstFrame'

function makeContext(storage: Map<string, unknown>, platform: 'web' | 'vscode' = 'web'): PlatformContext {
  return {
    platform,
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {
      openFile: async () => {},
      viewDiff: async () => {},
      selectWorkspace: async () => null,
      uploadFile: async () => ({ path: '' }),
      asr: { start: async () => {}, stop: async () => {}, onEvent: () => () => {}, supported: false },
      theme: { get: async () => null, subscribe: () => () => {} },
    },
    storage: {
      get: <T>(k: string) => (storage.has(k) ? (storage.get(k) as T) : null),
      set: <T>(k: string, v: T, o?: { legacyKeys?: readonly string[] }) => {
        storage.set(k, v)
        for (const lk of o?.legacyKeys ?? []) storage.set(lk, v)
      },
      remove: (k: string) => storage.delete(k),
    },
    http: {} as PlatformContext['http'],
    feedback: {} as PlatformContext['feedback'],
    capabilities: {} as PlatformContext['capabilities'],
  }
}

describe('Task 3.6 ThemeProvider / useTheme', () => {
  beforeEach(() => {
    resetPlatformForTests()
    document.documentElement.removeAttribute('data-broca-theme')
  })

  it('C14: double-write keeps legacy keys readable', () => {
    const storage = new Map<string, unknown>()
    providePlatform(makeContext(storage))
    const api = useTheme()
    api.setTheme('dark')
    expect(storage.get(THEME_STORAGE_KEY)).toBe('dark')
    for (const key of LEGACY_THEME_KEYS) expect(storage.get(key)).toBe('dark')
  })

  it('legacy preference is read when new key missing (rollback)', () => {
    const storage = new Map<string, unknown>([['displayMode', 'light']])
    providePlatform(makeContext(storage))
    const api = useTheme()
    expect(api.current.value).toBe('light')
    api.setTheme('dark')
    expect(storage.get('displayMode')).toBe('dark')
  })

  /**
   * Regression: the settings page used to persist only into the webview's
   * `setState` snapshot, which VS Code throws away on Reload Window (no
   * `WebviewPanelSerializer`), so a chosen theme reverted. The durable copy is the
   * host's `broca.theme`, injected as the first-frame attribute on every reload —
   * `useTheme` must therefore pick it up when its own storage is empty.
   */
  it('reload: an empty webview storage falls back to the injected broca.theme value', () => {
    document.documentElement.setAttribute('data-broca-theme', 'dark')
    providePlatform(makeContext(new Map<string, unknown>(), 'vscode'))
    const api = useTheme()
    expect(api.current.value).toBe('dark')
    expect(api.mode()).toBe('manual')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('dark')
  })

  it('reload: vscode-follow restores the follow (IDE) mode, not a manual light/dark', () => {
    document.documentElement.setAttribute('data-broca-theme', VSCODE_FOLLOW)
    providePlatform(makeContext(new Map<string, unknown>(), 'vscode'))
    const api = useTheme()
    expect(api.current.value).toBe(VSCODE_FOLLOW)
    expect(api.mode()).toBe('ide')
  })

  it('follow-IDE subscribes to host theme changes', () => {
    const storage = new Map<string, unknown>()
    providePlatform(makeContext(storage))
    const api = useTheme()
    api.followIDE()
    expect(api.current.value).toBe(VSCODE_FOLLOW)
  })

  it('ThemeProvider installs via app.use() and exposes the API', () => {
    const storage = new Map<string, unknown>()
    providePlatform(makeContext(storage))
    let injected: ReturnType<typeof useThemeApi> | undefined
    const app = createApp({ render: () => h('div') })
    app.use(ThemeProvider)
    app.runWithContext(() => {
      injected = useThemeApi()
    })
    expect(injected?.current.value).toBeTruthy()
  })

  it('first-frame attribute is CSP-safe and resolves initial theme', () => {
    expect(firstFrameThemeAttribute('dark')).toBe('data-broca-theme="dark"')
    expect(firstFrameThemeAttribute('a"b')).toBe('data-broca-theme="a&quot;b"')
    expect(resolveInitialTheme(null, 'light', true)).toBe('light')
    expect(resolveInitialTheme(null, null, true)).toBe('dark')
    expect(resolveInitialTheme('dark', 'light', false)).toBe('dark')
  })
})
