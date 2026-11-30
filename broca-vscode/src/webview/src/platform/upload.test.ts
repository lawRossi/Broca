/**
 * C07 — VS Code webview 上传适配器回归。
 *
 * `File` 无法跨 `postMessage`，于是 webview 必须自己读 base64，通过 `uploadFile`
 * 信封上行。这条链路此前整体缺失，附件/粘贴在 VS Code 里表现为「点了没反应」。
 */
import { describe, expect, it, vi } from 'vitest'
import { fileToBase64, toUploadFile, uploadFileViaHost } from './upload'

function createFakeMessenger() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>()
  const posted: Array<[string, unknown?]> = []
  return {
    async call(name: string, params?: unknown) {
      posted.push([name, params])
      return { id: 'r', kind: 'call', ok: true, data: null }
    },
    onDownlink(name: string, handler: (payload: unknown) => void) {
      let set = handlers.get(name)
      if (!set) {
        set = new Set()
        handlers.set(name, set)
      }
      set.add(handler)
      return () => {
        set!.delete(handler)
        if (set!.size === 0) handlers.delete(name)
      }
    },
    emitDownlink(name: string, payload?: unknown) {
      for (const handler of [...(handlers.get(name) ?? [])]) handler(payload)
    },
    posted,
    get handlerCount() {
      let count = 0
      for (const set of handlers.values()) count += set.size
      return count
    },
  }
}

describe('webview upload adapter (C07)', () => {
  it('sends the file as base64 through an envelope call and resolves fileUploaded', async () => {
    const messenger = createFakeMessenger()
    const file = new File(['bytes'], 'a.txt', { type: 'text/plain' })

    const pending = uploadFileViaHost(messenger as never, { name: 'a.txt', content: file })
    // base64 转换是异步的：等到上行真的发出后再回执。
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))

    const [, payload] = messenger.posted[0]!
    expect(messenger.posted[0]![0]).toBe('uploadFile')
    expect(payload).toMatchObject({ fileName: 'a.txt', fileType: 'text/plain', fileSize: 5 })
    expect(typeof (payload as { base64Data: string }).base64Data).toBe('string')
    expect((payload as { base64Data: string }).base64Data).not.toContain('data:')

    messenger.emitDownlink('fileUploaded', {
      name: 'a.txt',
      url: 'https://cdn/a.txt',
      path: 'uploads/20260101/a.txt',
      size: 5,
      type: 'text/plain',
    })

    await expect(pending).resolves.toEqual({
      path: 'uploads/20260101/a.txt',
      url: 'https://cdn/a.txt',
      size: 5,
      type: 'text/plain',
    })
    // 结算后监听器必须摘掉，避免长寿命 messenger 上堆积。
    expect(messenger.handlerCount).toBe(0)
  })

  it('forwards the local-disk channel fields (localPath / sha256)', async () => {
    const messenger = createFakeMessenger()
    const file = new File(['bytes'], 'pasted-1.png', { type: 'image/png' })
    const pending = uploadFileViaHost(messenger as never, { name: 'pasted-1.png', content: file })
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))

    // 无云存储时扩展走 `POST /api/files/upload`，回执带 localPath + sha256（media ref 需要）。
    messenger.emitDownlink('fileUploaded', {
      name: 'pasted-1.png',
      url: '/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2Fpasted-1.png',
      path: '/home/u/uploads/pasted-1.png',
      size: 5,
      type: 'image/png',
      localPath: '/home/u/uploads/pasted-1.png',
      sha256: 'abc123',
    })

    await expect(pending).resolves.toMatchObject({
      url: '/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2Fpasted-1.png',
      localPath: '/home/u/uploads/pasted-1.png',
      sha256: 'abc123',
    })
  })

  it('ignores a fileUploaded result belonging to a different file', async () => {
    const messenger = createFakeMessenger()
    const file = new File(['bytes'], 'a.txt', { type: 'text/plain' })
    const pending = uploadFileViaHost(messenger as never, { name: 'a.txt', content: file })
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))

    messenger.emitDownlink('fileUploaded', { name: 'other.txt', url: 'u', path: 'p', size: 5, type: 'text/plain' })
    messenger.emitDownlink('fileUploaded', { name: 'a.txt', url: 'u', path: 'p', size: 999, type: 'text/plain' })

    messenger.emitDownlink('fileUploaded', { name: 'a.txt', url: 'u', path: 'p', size: 5, type: 'text/plain' })
    await expect(pending).resolves.toMatchObject({ path: 'p', url: 'u' })
  })

  it('rejects with the host error message for this file', async () => {
    const messenger = createFakeMessenger()
    const pending = uploadFileViaHost(messenger as never, {
      name: 'a.txt',
      content: new File(['x'], 'a.txt', { type: 'text/plain' }),
    })
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))

    messenger.emitDownlink('error', { message: '存储未配置', fileName: 'a.txt' })
    await expect(pending).rejects.toThrow('存储未配置')
  })

  it('ignores unrelated error payloads', async () => {
    const messenger = createFakeMessenger()
    const pending = uploadFileViaHost(messenger as never, {
      name: 'a.txt',
      content: new File(['x'], 'a.txt', { type: 'text/plain' }),
    })
    await vi.waitFor(() => expect(messenger.posted).toHaveLength(1))

    messenger.emitDownlink('error', { message: '别的请求失败了', fileName: 'b.txt' })
    messenger.emitDownlink('fileUploaded', { name: 'a.txt', url: 'u', path: 'p', size: 1, type: 'text/plain' })
    await expect(pending).resolves.toMatchObject({ path: 'p' })
  })

  it('times out when the host never answers', async () => {
    const messenger = createFakeMessenger()
    const pending = uploadFileViaHost(
      messenger as never,
      { name: 'a.txt', content: new File(['x'], 'a.txt', { type: 'text/plain' }) },
      { timeoutMs: 5 },
    )
    await expect(pending).rejects.toThrow('上传超时')
    expect(messenger.handlerCount).toBe(0)
  })

  it('wraps non-File content and converts to base64', async () => {
    const file = toUploadFile(new Blob(['hi'], { type: 'text/plain' }), 'b.txt')
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('b.txt')
    expect(toUploadFile('raw text', 'c.txt').name).toBe('c.txt')

    await expect(fileToBase64(new File(['hi'], 'd.txt'))).resolves.toBe(btoa('hi'))
  })
})
