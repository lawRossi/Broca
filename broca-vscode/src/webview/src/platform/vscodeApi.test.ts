/**
 * R3.4 覆盖率补测 —— webview 宿主通道（`vscodeApi` + `storage`）。
 *
 * `vscodeApi.ts`（82 行）是 webview 里唯一允许触碰 `acquireVsCodeApi()` 的文件，
 * `storage.ts`（27 行）在其上实现 C14 双写。两者此前零覆盖：这里用假宿主替换
 * 注入的 API（不启动扩展宿主），并验证重复 acquire / 降级 / 双写契约。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Posted = unknown

interface FakeHost {
  posted: Posted[]
  state: Record<string, unknown> | null
}

function installHost(state: Record<string, unknown> | null = null): FakeHost {
  const host: FakeHost = { posted: [], state }
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (message: unknown) => {
      host.posted.push(message)
    },
    getState: () => host.state,
    setState: (next: Record<string, unknown>) => {
      host.state = next
    },
  }))
  return host
}

const vscodeApi = await import('./vscodeApi')
const { createStorage, displayModeSeed } = await import('./storage')
const { displayModeLegacyKey } = await import('@broca/features')

describe('webview vscodeApi', () => {
  beforeEach(() => {
    vscodeApi.resetVSCodeApiForTests()
    document.body.innerHTML = ''
    delete (window as unknown as { __INITIAL_DATA__?: unknown }).__INITIAL_DATA__
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vscodeApi.resetVSCodeApiForTests()
  })

  it('acquires the host API once and caches the handle', () => {
    const acquire = vi.fn(() => ({
      postMessage: vi.fn(),
      getState: () => null,
      setState: vi.fn(),
    }))
    vi.stubGlobal('acquireVsCodeApi', acquire)

    const first = vscodeApi.getVSCodeAPI()
    const second = vscodeApi.getVSCodeAPI()
    expect(second).toBe(first)
    expect(acquire).toHaveBeenCalledTimes(1)
  })

  it('falls back to a logging stub outside VS Code', () => {
    vi.stubGlobal('acquireVsCodeApi', () => {
      throw new Error('not in webview')
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const api = vscodeApi.getVSCodeAPI()
    api.postMessage({ hello: 1 })
    expect(log).toHaveBeenCalledWith('[VSCode API] postMessage:', { hello: 1 })
    expect(api.getState()).toBeNull()
    expect(() => api.setState({ a: 1 })).not.toThrow()
  })

  it('postMessage forwards to the host transport', () => {
    const host = installHost()
    vscodeApi.postMessage({ type: 'ready' })
    expect(host.posted).toEqual([{ type: 'ready' }])
  })

  it('onMessage subscribes and unsubscribes window message events', () => {
    const seen: unknown[] = []
    const off = vscodeApi.onMessage((data) => seen.push(data))
    window.dispatchEvent(new MessageEvent('message', { data: { kind: 'event' } }))
    expect(seen).toEqual([{ kind: 'event' }])

    off()
    window.dispatchEvent(new MessageEvent('message', { data: { kind: 'event' } }))
    expect(seen).toHaveLength(1)
  })

  it('getInitialData parses the CSP-safe JSON script tag', () => {
    const script = document.createElement('script')
    script.id = 'init-data'
    script.type = 'application/json'
    script.textContent = JSON.stringify({ sessionId: 's-1', token: 't', serverUrl: 'x', wsUrl: 'y' })
    document.body.append(script)

    expect(vscodeApi.getInitialData()).toEqual({
      sessionId: 's-1',
      token: 't',
      serverUrl: 'x',
      wsUrl: 'y',
    })
  })

  it('getInitialData falls back to window.__INITIAL_DATA__ and then null', () => {
    expect(vscodeApi.getInitialData()).toBeNull()

    ;(window as unknown as { __INITIAL_DATA__?: unknown }).__INITIAL_DATA__ = { sessionId: 's-2' }
    expect(vscodeApi.getInitialData()).toEqual({ sessionId: 's-2' })
  })

  it('getInitialData swallows malformed JSON', () => {
    const script = document.createElement('script')
    script.id = 'init-data'
    script.type = 'application/json' // never executed by jsdom
    script.textContent = '{not json'
    document.body.append(script)
    expect(vscodeApi.getInitialData()).toBeNull()
  })

  it('an empty init-data tag yields an empty object rather than throwing', () => {
    const script = document.createElement('script')
    script.id = 'init-data'
    script.type = 'application/json'
    document.body.append(script)
    expect(vscodeApi.getInitialData()).toEqual({})
  })
})

describe('webview storage (C14 double-write)', () => {
  let host: FakeHost

  beforeEach(() => {
    vscodeApi.resetVSCodeApiForTests()
    host = installHost({ existing: 'kept' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vscodeApi.resetVSCodeApiForTests()
  })

  it('reads and writes through getState/setState without dropping other keys', () => {
    const storage = createStorage()
    expect(storage.get('missing')).toBeNull()
    expect(storage.get('existing')).toBe('kept')

    storage.set('theme', 'dark')
    expect(host.state).toEqual({ existing: 'kept', theme: 'dark' })
    expect(storage.get<string>('theme')).toBe('dark')
  })

  it('set with legacyKeys writes both the canonical and legacy keys', () => {
    const storage = createStorage()
    storage.set('broca_theme_mode', 'light', { legacyKeys: ['theme', 'broca_theme_id'] })
    expect(host.state).toEqual({
      existing: 'kept',
      broca_theme_mode: 'light',
      theme: 'light',
      broca_theme_id: 'light',
    })
  })

  it('set works when the host has no state yet', () => {
    vscodeApi.resetVSCodeApiForTests()
    const emptyHost = installHost(null)
    const storage = createStorage()
    storage.set('first', 1)
    expect(emptyHost.state).toEqual({ first: 1 })
  })

  it('remove deletes only the requested key', () => {
    vscodeApi.resetVSCodeApiForTests()
    const freshHost = installHost({ a: 1, b: 2 })
    const storage = createStorage()
    storage.remove('a')
    expect(freshHost.state).toEqual({ b: 2 })
  })

  it('remove on an empty state is a no-op', () => {
    vscodeApi.resetVSCodeApiForTests()
    const emptyHost = installHost(null)
    createStorage().remove('nope')
    expect(emptyHost.state).toEqual({})
  })

  /**
   * 回归：详细模式点 🔄 后变「简洁」。
   *
   * 面板重建 ⇒ `getState()` 快照为空 ⇒ 显示模式读不到。宿主把当前模式随
   * `init-data.displayMode` 带回来，这里用它给 **per-session 键**做读取兜底
   * （`readDisplayMode` 的读取顺序是「规范键 → per-session 旧键」）。
   */
  describe('显示模式的面板重建兜底', () => {
    it('快照为空时读到宿主带回的模式', () => {
      const storage = createStorage({ [displayModeLegacyKey('s-1')]: 'detail' })
      expect(storage.get(displayModeLegacyKey('s-1'))).toBe('detail')
      // 只兜底那一个键：别的键还是「没有」
      expect(storage.get('broca_display_mode')).toBeNull()
      expect(storage.get(displayModeLegacyKey('s-2'))).toBeNull()
    })

    it('快照里的值优先于兜底值', () => {
      const storage = createStorage({ [displayModeLegacyKey('s-1')]: 'detail' })
      storage.set(displayModeLegacyKey('s-1'), 'concise')
      expect(storage.get(displayModeLegacyKey('s-1'))).toBe('concise')
    })

    it('不种规范键 broca_display_mode：那个键还在主题的 legacy 回退链里', () => {
      // `useTheme.readStored()` 会把 `broca_display_mode` 当旧主题值解释（light/dark），
      // 种进 'detail' 会让设置页的主题选择器误判成「手动 + 不存在的主题」。
      const storage = createStorage(displayModeSeed({ sessionId: 's-1', displayMode: 'detail' }))
      expect(storage.get('broca_display_mode')).toBeNull()
      expect(storage.get(displayModeLegacyKey('s-1'))).toBe('detail')
    })

    it('init-data 没有 displayMode / 没有 sessionId 时不兜底', () => {
      expect(displayModeSeed(null)).toEqual({})
      expect(displayModeSeed({ sessionId: 's-1' })).toEqual({})
      expect(displayModeSeed({ sessionId: 's-1', displayMode: 'light' })).toEqual({})
      expect(displayModeSeed({ displayMode: 'detail' })).toEqual({})
    })
  })
})
