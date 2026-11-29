/**
 * R3.4 覆盖率补测 —— webview `hostBridge` + `theme` + `index`（平台装配）。
 *
 * 之前只有 `bridge.test.ts` 覆盖扩展侧的宿主桥，webview 侧这三块（58+28+62 行）
 * 零覆盖：文件动作、diff、上传、ASR、主题订阅与 PlatformContext 装配都没有用例。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResponseEnvelope } from '@broca/protocol'

// `index.ts` pulls `createBrocaPlugin` from @broca/features, whose barrel imports
// SFCs; the `vscode` vitest project has no Vue plugin, so stub it (the plugin
// wiring itself is covered by packages/features' own wiring tests).
vi.mock('@broca/features', () => ({
  createBrocaPlugin: () => ({ install: () => {} }),
}))

const { createHostBridge } = await import('./hostBridge')
const theme = await import('./theme')
const { createWebviewPlatform, createWebviewApp } = await import('./index')
const vscodeApi = await import('./vscodeApi')

type Legacy = { type: string; payload?: unknown }

function createFakeMessenger() {
  const legacyHandlers = new Set<(message: Legacy) => void>()
  const posted: Array<[string, unknown?]> = []
  const calls: Array<{ name: string; params: unknown }> = []
  let respond: (name: string, params: unknown) => ResponseEnvelope = () =>
    ({
      id: 'r',
      kind: 'call',
      ok: true,
      data: {},
    }) as ResponseEnvelope

  return {
    async call(name: string, params: unknown) {
      calls.push({ name, params })
      return respond(name, params)
    },
    postLegacy(type: string, payload?: unknown) {
      posted.push(payload === undefined ? [type] : [type, payload])
    },
    onPush() {
      return () => {}
    },
    onLegacy(handler: (message: Legacy) => void) {
      legacyHandlers.add(handler)
      return () => {
        legacyHandlers.delete(handler)
      }
    },
    emitLegacy(message: Legacy) {
      for (const handler of [...legacyHandlers]) handler(message)
    },
    setResponder(next: typeof respond) {
      respond = next
    },
    calls,
    posted,
  }
}

describe('webview hostBridge', () => {
  it('posts the file actions to the extension host', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)

    await bridge.openFile('/ws/a.md')
    await bridge.viewDiff({ filePath: '/ws/b.md', before: 'a', after: 'b' } as never)
    await expect(bridge.selectWorkspace()).resolves.toBeNull()

    expect(messenger.posted).toEqual([
      ['openFile', { path: '/ws/a.md' }],
      ['viewDiff', { filePath: '/ws/b.md', before: 'a', after: 'b' }],
      ['browseWorkspace', {}],
    ])
  })

  it('uploadFile reads the file as base64 and resolves the fileUploaded receipt', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)

    const pending = bridge.uploadFile({
      name: 'a.txt',
      content: new File(['x'], 'a.txt', { type: 'text/plain' }),
    } as never)
    // `File` 不能跨 postMessage：上行必须是 base64 legacy 载荷，而不是 envelope。
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))
    expect(messenger.calls).toHaveLength(0)
    const [type, payload] = messenger.posted[0]!
    expect(type).toBe('uploadFile')
    expect(payload).toMatchObject({ fileName: 'a.txt', fileType: 'text/plain', fileSize: 1 })

    messenger.emitLegacy({
      type: 'fileUploaded',
      payload: { name: 'a.txt', url: 'https://cdn/a.txt', path: 'uploads/a.txt', size: 1, type: 'text/plain' },
    })
    await expect(pending).resolves.toEqual({
      path: 'uploads/a.txt',
      url: 'https://cdn/a.txt',
      size: 1,
      type: 'text/plain',
    })
  })

  it('uploadFile rethrows the host error message', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)

    const pending = bridge.uploadFile({
      name: 'a.txt',
      content: new File(['x'], 'a.txt', { type: 'text/plain' }),
    } as never)
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))
    messenger.emitLegacy({ type: 'error', payload: { message: '磁盘已满', fileName: 'a.txt' } })

    await expect(pending).rejects.toThrow('磁盘已满')
  })

  it('ASR start/stop go out as legacy uplinks and events come back', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)

    expect(bridge.asr.supported).toBe(true)
    await bridge.asr.start({ locale: 'zh-CN' })
    await bridge.asr.stop()
    expect(messenger.posted).toEqual([
      // 先问一次宿主采集能力（sox/ffmpeg 是否可用），再启动采集。
      ['checkVoiceInput', {}],
      ['startVoiceInput', { locale: 'zh-CN' }],
      ['stopVoiceInput', {}],
    ])

    const received: unknown[] = []
    const off = bridge.asr.onEvent((event) => received.push(event))
    // 协议 payload 的 `message` 要映射成端口事件的 `error`。
    messenger.emitLegacy({ type: 'asrEvent', payload: { type: 'error', message: 'sox 未安装' } })
    messenger.emitLegacy({ type: 'asrEvent', payload: { type: 'final', text: '你好' } })
    // a payload-less asrEvent degrades to an error event instead of throwing
    messenger.emitLegacy({ type: 'asrEvent' })
    // 生命周期消息也要进同一个事件流，否则输入框停在「录音中」。
    messenger.emitLegacy({ type: 'voiceInputStopped' })
    messenger.emitLegacy({ type: 'voiceInputSupported', payload: { supported: false } })
    expect(received).toEqual([
      { type: 'error', text: undefined, error: 'sox 未安装' },
      { type: 'final', text: '你好', error: undefined },
      { type: 'error', text: undefined, error: undefined },
      { type: 'voiceInputStopped' },
      { type: 'voiceInputSupported', supported: false },
    ])
    expect(bridge.asr.supported).toBe(false)

    off()
    messenger.emitLegacy({ type: 'asrEvent', payload: { type: 'final', text: 'x' } })
    expect(received).toHaveLength(5)
  })

  it('theme.get reads the first-frame attribute and subscribe mirrors changes', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)
    document.documentElement.removeAttribute('data-broca-theme')

    await expect(bridge.theme.get()).resolves.toBeNull()
    document.documentElement.setAttribute('data-broca-theme', 'vscode-dark')
    await expect(bridge.theme.get()).resolves.toBe('vscode-dark')

    const seen: string[] = []
    const off = bridge.theme.subscribe((value) => seen.push(value))
    messenger.emitLegacy({ type: 'themeChanged', payload: 'vscode-light' })
    expect(seen).toEqual(['vscode-light'])

    off()
    messenger.emitLegacy({ type: 'themeChanged', payload: 'vscode-dark' })
    expect(seen).toHaveLength(1)
    document.documentElement.removeAttribute('data-broca-theme')
  })

  it('theme.subscribe accepts the object payload shape used by the host broadcast', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)
    const seen: string[] = []
    bridge.theme.subscribe((value) => seen.push(value))

    // The extension host broadcasts `{ theme }` (preference), not a bare string.
    messenger.emitLegacy({ type: 'themeChanged', payload: { theme: 'dark' } })
    // Malformed payloads must not reach the theme API (would throw on applyTheme).
    messenger.emitLegacy({ type: 'themeChanged', payload: {} })
    messenger.emitLegacy({ type: 'themeChanged', payload: '' })
    expect(seen).toEqual(['dark'])
  })

  it('theme.set persists the preference through the setTheme channel', async () => {
    const messenger = createFakeMessenger()
    const bridge = createHostBridge(messenger as never)

    await bridge.theme.set?.('dark')
    expect(messenger.calls).toEqual([{ name: 'setTheme', params: { theme: 'dark' } }])

    // A host-side rejection surfaces as an error so the settings page can toast it.
    messenger.setResponder(
      () =>
        ({
          id: 'r',
          kind: 'call',
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'theme rejected' },
        }) as ResponseEnvelope,
    )
    await expect(bridge.theme.set?.('light')).rejects.toThrow('theme rejected')
  })
})

describe('webview theme bootstrap', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-broca-theme')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('getFirstFrameTheme falls back to vscode-follow', () => {
    expect(theme.getFirstFrameTheme()).toBe(theme.VSCODE_FOLLOW_THEME)
    document.documentElement.setAttribute('data-broca-theme', 'dark')
    expect(theme.getFirstFrameTheme()).toBe('dark')
  })

  it('applyVSCodeTheme subscribes once and keeps the attribute in sync', async () => {
    // the returned unsubscribe is intentionally never called (page-lifetime listener)
    const off = vi.fn()
    const subscribe = vi.fn(async (handler: (value: string) => void) => {
      handler('vscode-dark')
      return off
    })
    vi.spyOn(await import('./hostBridge'), 'createHostBridge').mockReturnValue({
      theme: { subscribe },
    } as never)

    theme.applyVSCodeTheme()
    theme.applyVSCodeTheme() // second call is a no-op (module-level guard)
    await Promise.resolve()

    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('vscode-dark')
  })
})

describe('webview platform assembly', () => {
  beforeEach(() => {
    vscodeApi.resetVSCodeApiForTests()
    vi.stubGlobal('acquireVsCodeApi', () => ({
      postMessage: () => {},
      getState: () => null,
      setState: () => {},
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vscodeApi.resetVSCodeApiForTests()
  })

  it('declares the vscode platform with every port wired', () => {
    const platform = createWebviewPlatform()
    expect(platform.platform).toBe('vscode')
    expect(platform.apiClient).toBeDefined()
    expect(platform.realtime).toBeDefined()
    expect(platform.hostBridge).toBeDefined()
    expect(platform.storage).toBeDefined()
    expect(platform.feedback).toBeDefined()
    expect(platform.capabilities.clipboard).toBe(true)
  })

  it('createWebviewApp returns an app instance plus the same platform context', () => {
    const { app, platform } = createWebviewApp({ render: () => null })
    expect(app).toBeDefined()
    expect(platform.platform).toBe('vscode')
  })
})
