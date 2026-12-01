/**
 * Task 3.4 — Web HostBridge implementation. Native/browser capabilities stay
 * behind this port; REST access goes through the protocol-driven apiClient.
 */
import { uploadFile as uploadToStorage } from './upload'
import { THEME_ATTRIBUTE } from './theme-firstframe'
import type { HostBridge, UploadResult } from '@broca/protocol'

/**
 * 语音输入（Phase 3）：**本宿主不再提供 ASR 桥**。
 *
 * 麦克风采集 + ASR 客户端整体迁进 `extensions/voice-input`（`AudioInput` 组件 token +
 * 扩展自带的 `AsrClient`/`AudioRecorder`）。`HostBridge.asr` 因此是可选字段：
 * Web 不实现它，扩展的 `resolveAdapter()` 看到没有桥就用自己的 Web 实现；VS Code 仍由
 * 扩展宿主提供原生采集，走桥接分支。
 */
const theme = {
  async get(): Promise<string | null> {
    if (typeof document === 'undefined') return null
    return document.documentElement.getAttribute(THEME_ATTRIBUTE) ?? null
  },
  subscribe(handler: (value: string) => void): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = (event: MediaQueryListEvent): void => handler(event.matches ? 'dark' : 'light')
    media.addEventListener?.('change', listener)
    return () => media.removeEventListener?.('change', listener)
  },
}

export const webHostBridge: HostBridge = {
  async openFile(path: string): Promise<void> {
    window.open(path, '_blank', 'noopener,noreferrer')
  },
  async viewDiff(request): Promise<void> {
    // Diff rendering is owned by the host; Web opens the file via the browser.
    window.open(request.filePath, '_blank', 'noopener,noreferrer')
  },
  async selectWorkspace(): Promise<string | null> {
    return null // browser sandbox cannot choose a workspace folder
  },
  async uploadFile(request): Promise<UploadResult> {
    const content = request.content
    const file =
      content instanceof File
        ? content
        : new File([content instanceof Blob ? content : new Blob([String(content)])], request.name)
    // C07: S3 direct upload with sha256 when configured, backend local disk otherwise.
    const result = await uploadToStorage(file, request.path)
    return {
      path: result.path,
      sha256: result.sha256,
      url: result.url,
      size: result.size ?? file.size,
      type: result.type || file.type,
      storageKey: result.storage_key,
      localPath: result.local_path,
    }
  },
  theme,
}

export default webHostBridge
