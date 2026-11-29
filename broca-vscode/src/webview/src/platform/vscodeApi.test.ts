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
const { createStorage } = await import('./storage')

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
})
