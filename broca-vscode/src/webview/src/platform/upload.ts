/**
 * Task 4.3b / C07 — VS Code webview 侧文件上传适配器。
 *
 * Webview 沙箱里既没有 S3 凭证也没有文件系统权限，`File`/`Blob` 又无法原样跨
 * `postMessage`（结构化克隆会丢成 `{}`）。因此这里把文件读成 base64，走扩展侧的
 * `uploadFile` 信封上行（`chatWebView.handleUploadFile`：S3 兼容直传），再由扩展
 * 回 `fileUploaded` / `error` 下联。这条链路在 main 分支就存在，重构后只剩它没有接回来，
 * 导致 `📎` 与粘贴上传在 VS Code 里整体不可用。
 *
 * 对齐 main 的 `utils/upload.ts`：按 `name + size` 认领结果，5 分钟超时。
 */
import type { UploadRequest, UploadResult } from '@broca/protocol'
import type { Messenger } from './messenger'

/** 扩展侧 `handleUploadFile` 期望的载荷（base64，非二进制）。 */
export interface HostUploadPayload {
  readonly fileName: string
  readonly fileType: string
  readonly base64Data: string
  readonly fileSize: number
}

/** 扩展 `fileUploaded` 下行载荷（S3 直传带 storageKey，本地落盘带 localPath）。 */
export interface HostUploadedFile {
  readonly name: string
  readonly url: string
  readonly path: string
  readonly size: number
  readonly type: string
  readonly storageKey?: string
  readonly localPath?: string
  readonly sha256?: string
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000

/** `File`/`Blob`/字符串 → `File`（与 Web 的 `webHostBridge.uploadFile` 同语义）。 */
export function toUploadFile(content: unknown, name: string): File {
  if (typeof File !== 'undefined' && content instanceof File) return content
  if (typeof Blob !== 'undefined' && content instanceof Blob) return new File([content], name)
  return new File([String(content ?? '')], name)
}

/** 读取为纯 base64（去掉 data URL 前缀）。 */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result)
    }
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export interface UploadOptions {
  /** 超时保护（默认 5 分钟，对齐 main）。 */
  readonly timeoutMs?: number
}

/**
 * 通过扩展进程上传一个文件，等待 `fileUploaded` 回执。
 *
 * `params.path` 被忽略：扩展侧按 `uploads/<yyyyMMdd>/<name>` 自行生成 key（main 行为一致）。
 */
export async function uploadFileViaHost(
  messenger: Messenger,
  request: UploadRequest,
  options: UploadOptions = {},
): Promise<UploadResult> {
  const file = toUploadFile(request.content, request.name)
  const base64Data = await fileToBase64(file)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return await new Promise<UploadResult>((resolve, reject) => {
    let settled = false
    let timerId: ReturnType<typeof setTimeout> | undefined
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      if (timerId) clearTimeout(timerId)
      detach()
      fn()
    }

    const detachUploaded = messenger.onDownlink('fileUploaded', (data) => {
      const payload = data as HostUploadedFile | undefined
      if (!payload || payload.name !== file.name || payload.size !== file.size) return
      finish(() =>
        resolve({
          path: payload.path,
          url: payload.url,
          size: payload.size,
          type: payload.type,
          storageKey: payload.storageKey,
          localPath: payload.localPath,
          sha256: payload.sha256,
        }),
      )
    })
    const detachError = messenger.onDownlink('error', (data) => {
      const payload = data as { message?: string; fileName?: string } | undefined
      // 只认领与本文件相关的错误，避免别的请求的错误串台。
      if (payload?.fileName && payload.fileName !== file.name) return
      finish(() => reject(new Error(payload?.message || '上传失败')))
    })
    const detach = () => {
      detachUploaded()
      detachError()
    }

    timerId = setTimeout(() => {
      finish(() => reject(new Error('上传超时')))
    }, timeoutMs)

    const payload: HostUploadPayload = {
      fileName: file.name,
      fileType: file.type,
      base64Data,
      fileSize: file.size,
    }
    void messenger.call('uploadFile', payload).then((response) => {
      if (!response.ok) {
        finish(() => reject(new Error(response.error.message)))
      }
    })
  })
}
