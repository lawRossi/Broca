/**
 * Web HostBridge 回归（R3.4 覆盖率补测，Phase 3 更新）。
 *
 * `hostBridge.ts` 是浏览器能力的收口：文件打开、上传与主题监听。
 *
 * Phase 3 起 **ASR 不再是 Web 宿主的能力**：麦克风采集与 ASR 客户端整体迁进
 * `extensions/voice-input`，`HostBridge.asr` 变成可选字段且 Web 不实现它。所以这里
 * 从「ASR 行为」改为「ASR 桥不在这里」——那些行为（订阅不建连、重复 start 不重复握手、
 * 麦克风拒绝文案、帧灌进 socket）由扩展自己的测试覆盖
 * （`extensions/voice-input/src/frontend/*.test.ts`）。
 * 上传打桩（不写真实存储），主题部分用假的 matchMedia。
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

  it('exposes no ASR bridge — voice input belongs to the voice-input extension', () => {
    // 关键判据：Web 平台一旦又实现 asr，扩展的 `resolveAdapter()` 会优先选它，
    // 于是麦克风重新变成「平台的」——这正是 Phase 3 要消灭的耦合。
    expect(webHostBridge.asr).toBeUndefined()
    expect('asr' in webHostBridge).toBe(false)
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
