/**
 * Web HostBridge 回归（R3.4 覆盖率补测）。
 *
 * `hostBridge.ts`（26 行 / 27%）是浏览器能力的收口：文件打开、上传、ASR 与主题监听。
 * 上传与 ASR 都打桩（不写真实存储、不连 ASR 服务），主题部分用假的 matchMedia。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const uploadFile = vi.fn(async (file: File, path?: string) => ({
  name: file.name,
  path: path ?? `uploads/${file.name}`,
  url: 'https://example.test/x',
  sha256: 'sha-1',
  local_path: '/tmp/x',
  size: file.size,
  type: file.type,
}))
vi.mock('@/platform/upload', () => ({ uploadFile: (...args: unknown[]) => uploadFile(...(args as [File, string])) }))

const asrConnect = vi.fn<(handler: (event: unknown) => void) => Promise<void>>(async () => {})
const asrDisconnect = vi.fn()
const asrSendAudioFrame = vi.fn()
vi.mock('@/platform/asrClient', () => ({
  asrClient: {
    connect: (handler: (event: unknown) => void) => asrConnect(handler),
    disconnect: () => asrDisconnect(),
    sendAudioFrame: (frame: ArrayBuffer) => asrSendAudioFrame(frame),
  },
}))

// 麦克风采集在 jsdom 里不可用：这里只验证「start 会驱动采集、帧会灌进 ASR 通道」。
const recorderStart = vi.fn<(onFrame: (data: ArrayBuffer) => void) => Promise<void>>(async () => {})
const recorderStop = vi.fn()
vi.mock('@/platform/audioRecorder', () => ({
  audioRecorder: {
    start: (onFrame: (data: ArrayBuffer) => void) => recorderStart(onFrame),
    stop: () => recorderStop(),
  },
}))

const { webHostBridge } = await import('@/platform/hostBridge')
const { THEME_ATTRIBUTE } = await import('@/platform/theme-firstframe')

describe('webHostBridge', () => {
  const open = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('open', open)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.documentElement.removeAttribute(THEME_ATTRIBUTE)
  })

  it('openFile / viewDiff hand the path to the browser in a new tab', async () => {
    await webHostBridge.openFile('/ws/a.md')
    expect(open).toHaveBeenLastCalledWith('/ws/a.md', '_blank', 'noopener,noreferrer')

    await webHostBridge.viewDiff({ filePath: '/ws/b.md' } as never)
    expect(open).toHaveBeenLastCalledWith('/ws/b.md', '_blank', 'noopener,noreferrer')
  })

  it('selectWorkspace is unsupported in a browser sandbox', async () => {
    await expect(webHostBridge.selectWorkspace()).resolves.toBeNull()
  })

  it('uploadFile passes a File through and reshapes the result', async () => {
    const file = new File(['hello'], 'a.txt', { type: 'text/plain' })
    const result = await webHostBridge.uploadFile({ name: 'a.txt', path: 'docs/a.txt', content: file } as never)

    expect(uploadFile).toHaveBeenCalledWith(file, 'docs/a.txt')
    expect(result).toEqual({
      path: 'docs/a.txt',
      sha256: 'sha-1',
      url: 'https://example.test/x',
      size: 5,
      type: 'text/plain',
      storageKey: undefined,
      localPath: '/tmp/x',
    })
  })

  it('uploadFile wraps blobs and plain strings into a File named by the request', async () => {
    const blob = new Blob(['blob-bytes'], { type: 'text/plain' })
    await webHostBridge.uploadFile({ name: 'b.txt', path: undefined, content: blob } as never)
    const blobArg = uploadFile.mock.calls[0]![0] as File
    expect(blobArg).toBeInstanceOf(File)
    expect(blobArg.name).toBe('b.txt')

    await webHostBridge.uploadFile({ name: 'c.txt', content: 'raw text' } as never)
    const stringArg = uploadFile.mock.calls[1]![0] as File
    expect(stringArg.name).toBe('c.txt')
    expect(await stringArg.text()).toBe('raw text')
  })

  it('asr.supported requires both an ASR socket and microphone capture', () => {
    const mediaDevices = { getUserMedia: vi.fn() }
    Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true })
    expect(webHostBridge.asr.supported).toBe(true)

    vi.stubGlobal('WebSocket', undefined)
    expect(webHostBridge.asr.supported).toBe(false)
    vi.unstubAllGlobals()
    vi.stubGlobal('open', open)

    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    expect(webHostBridge.asr.supported).toBe(false)
    Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true })
  })

  it('asr.start opens the socket and maps events to the registered handler', async () => {
    const received: unknown[] = []
    const off = webHostBridge.asr.onEvent((event) => received.push(event))
    // 订阅不建连：ChatInput 挂载即 onEvent，若在这里 connect 就等于每个页面都握手 ASR。
    expect(asrConnect).not.toHaveBeenCalled()

    await webHostBridge.asr.start({ locale: 'zh-CN' })
    expect(asrConnect).toHaveBeenCalledTimes(1)
    const handler = asrConnect.mock.calls[0]![0]
    handler({ type: 'error', message: 'socket closed' })
    handler({ type: 'final', text: '你好' })
    handler({ type: 'status', state: 'ready' })
    expect(received).toEqual([
      { type: 'error', error: 'socket closed' },
      { type: 'final', text: '你好' },
      { type: 'status' },
    ])

    // 重复 start 不重复握手（录音期间多次点击不等价于多次 connect）。
    await webHostBridge.asr.start()
    expect(asrConnect).toHaveBeenCalledTimes(1)

    webHostBridge.asr.stop()
    expect(asrDisconnect).toHaveBeenCalledTimes(1)
    // stop 之后再次 start 才重新建连。
    await webHostBridge.asr.start()
    expect(asrConnect).toHaveBeenCalledTimes(2)

    off()
    expect(asrDisconnect).toHaveBeenCalledTimes(2)
  })

  it('asr.start also starts microphone capture and pipes frames into the ASR socket (regression: silent dead mic)', async () => {
    const off = webHostBridge.asr.onEvent(() => {})

    await webHostBridge.asr.start()

    // 只连 WS 不采音 = 老 bug（点了麦克风没反应）。
    expect(recorderStart).toHaveBeenCalledTimes(1)
    const onFrame = recorderStart.mock.calls[0]![0]
    const frame = new Int16Array([1, 2, 3]).buffer
    onFrame(frame)
    expect(asrSendAudioFrame).toHaveBeenCalledWith(frame)

    await webHostBridge.asr.stop()
    expect(recorderStop).toHaveBeenCalled()
    expect(asrDisconnect).toHaveBeenCalled()

    off()
    expect(recorderStop).toHaveBeenCalledTimes(2)
  })

  it('asr.start maps getUserMedia denials to a readable message and cleans up', async () => {
    const off = webHostBridge.asr.onEvent(() => {})

    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    recorderStart.mockRejectedValueOnce(denied as never)

    await expect(webHostBridge.asr.start()).rejects.toThrow('麦克风权限被拒绝')
    expect(recorderStop).toHaveBeenCalled()
    expect(asrDisconnect).toHaveBeenCalled()

    const missing = Object.assign(new Error('no device'), { name: 'NotFoundError' })
    recorderStart.mockRejectedValueOnce(missing as never)
    await expect(webHostBridge.asr.start()).rejects.toThrow('未找到麦克风设备')

    // 失败后可重试：状态没有卡在「已连接」。
    await webHostBridge.asr.start()
    expect(asrConnect).toHaveBeenCalledTimes(3)
    off()
  })

  it('asr.start surfaces a failed connect and allows a retry', async () => {
    const off = webHostBridge.asr.onEvent(() => {})
    asrConnect.mockRejectedValueOnce(new Error('denied') as never)
    await expect(webHostBridge.asr.start()).rejects.toThrow('denied')
    await webHostBridge.asr.start()
    expect(asrConnect).toHaveBeenCalledTimes(2)
    off()
  })

  it('theme.get reads the document attribute set by the first-frame script', async () => {
    await expect(webHostBridge.theme.get()).resolves.toBeNull()
    document.documentElement.setAttribute(THEME_ATTRIBUTE, 'dark')
    await expect(webHostBridge.theme.get()).resolves.toBe('dark')
  })

  it('theme.subscribe mirrors prefers-color-scheme and unsubscribes cleanly', () => {
    const listeners: Array<(event: { matches: boolean }) => void> = []
    const removeEventListener = vi.fn()
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => listeners.push(listener),
      removeEventListener,
    }))

    const seen: string[] = []
    const off = webHostBridge.theme.subscribe((value) => seen.push(value))
    listeners[0]!({ matches: true })
    listeners[0]!({ matches: false })
    expect(seen).toEqual(['dark', 'light'])

    off()
    expect(removeEventListener).toHaveBeenCalledWith('change', listeners[0])
  })

  it('theme.subscribe is a no-op where matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined)
    const off = webHostBridge.theme.subscribe(() => {})
    expect(() => off()).not.toThrow()
  })
})
