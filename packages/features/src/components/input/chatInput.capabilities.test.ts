import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import ChatInput from './ChatInput.vue'
import type { AsrAdapter, AsrAdapterEvent, AttachmentAdapter } from './attachment.ts'
import type { StoragePort } from '@broca/protocol'

function memoryStorage(initial: Record<string, unknown> = {}): StoragePort & { data: Map<string, unknown> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    get<T>(key: string): T | null {
      return (data.get(key) as T | undefined) ?? null
    },
    set<T>(key: string, value: T) {
      data.set(key, value)
    },
    remove(key: string) {
      data.delete(key)
    },
  }
}

function mountInput(props: Record<string, unknown> = {}, hasAudio = true) {
  return mount(ChatInput, {
    props,
    global: {
      provide: { [BrocaCapabilitiesKey as symbol]: { has: (name: string) => name === 'nativeAudio' && hasAudio } },
    },
  })
}

function file(name: string): File {
  return new File(['x'], name, { type: 'text/plain' })
}

function textareaValue(wrapper: ReturnType<typeof mountInput>): string {
  return (wrapper.find('textarea').element as HTMLTextAreaElement).value
}

async function dropFiles(wrapper: ReturnType<typeof mountInput>, files: File[], expectStatus = 'success') {
  const dt = { files } as unknown as DataTransfer
  await wrapper.find('[data-testid="chat-input"]').trigger('dragover', { dataTransfer: dt })
  await wrapper.find('[data-testid="chat-input"]').trigger('drop', { dataTransfer: dt })
  await vi.waitFor(() => expect(wrapper.find(`[data-testid="attachment-${expectStatus}"]`).exists()).toBe(true))
}

describe('shared ChatInput attachments (C05/C07)', () => {
  it('uploads dropped files via injected adapter and previews them', async () => {
    const upload = vi.fn().mockResolvedValue({ name: 'a.txt', path: '/upload/a.txt', size: 1 })
    const adapter: AttachmentAdapter = { upload }
    const wrapper = mountInput({ attachmentAdapter: adapter })
    await dropFiles(wrapper, [file('a.txt')])
    expect(upload).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-testid="attachment-preview"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('a.txt')
  })

  it('sends uploaded files with the message and clears the queue', async () => {
    const adapter: AttachmentAdapter = { upload: vi.fn().mockResolvedValue({ name: 'a.txt', path: '/upload/a.txt' }) }
    const wrapper = mountInput({ attachmentAdapter: adapter })
    await dropFiles(wrapper, [file('a.txt')])
    await wrapper.find('textarea').setValue('see file')
    await wrapper.find('[data-testid="send-button"]').trigger('click')
    expect(wrapper.emitted('send')?.[0]).toEqual(['see file'])
    expect(wrapper.emitted('sendWithFiles')?.[0]?.[0]).toMatchObject({
      text: 'see file',
      files: [{ name: 'a.txt', path: '/upload/a.txt' }],
    })
    expect(wrapper.find('[data-testid="attachment-preview"]').exists()).toBe(false)
  })

  it('forwards the full media-ref fields returned by the adapter', async () => {
    const uploaded = {
      name: 'shot.png',
      url: 'https://cdn/shot.png',
      path: 'uploads/20260101/shot.png',
      size: 12,
      type: 'image/png',
      sha256: 'sha-x',
      storage_key: 'uploads/20260101/shot.png',
      local_path: '/tmp/shot.png',
    }
    const adapter: AttachmentAdapter = { upload: vi.fn().mockResolvedValue(uploaded) }
    const wrapper = mountInput({ attachmentAdapter: adapter })
    await dropFiles(wrapper, [file('shot.png')])
    await wrapper.find('[data-testid="send-button"]').trigger('click')
    expect(wrapper.emitted('sendWithFiles')?.[0]?.[0]).toMatchObject({ text: '', files: [uploaded] })
  })

  it('surfaces upload failures without sending', async () => {
    const adapter: AttachmentAdapter = { upload: vi.fn().mockRejectedValue(new Error('S3 down')) }
    const wrapper = mountInput({ attachmentAdapter: adapter })
    await dropFiles(wrapper, [file('a.txt')], 'error')
    await wrapper.find('textarea').setValue('x')
    await wrapper.find('[data-testid="send-button"]').trigger('click')
    expect(wrapper.find('[data-testid="attachment-error"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('S3 down')
    expect(wrapper.emitted('sendWithFiles')).toBeUndefined()
  })

  it('sends attachment-only messages (no text) — main parity', async () => {
    const adapter: AttachmentAdapter = { upload: vi.fn().mockResolvedValue({ name: 'a.txt', path: '/upload/a.txt' }) }
    const wrapper = mountInput({ attachmentAdapter: adapter })
    await dropFiles(wrapper, [file('a.txt')])
    await wrapper.find('[data-testid="send-button"]').trigger('click')
    expect(wrapper.emitted('send')?.[0]).toEqual([''])
    expect(wrapper.emitted('sendWithFiles')?.[0]?.[0]).toMatchObject({
      text: '',
      files: [{ name: 'a.txt', path: '/upload/a.txt' }],
    })
  })
})

describe('shared ChatInput clipboard paste (main parity)', () => {
  function pasteEvent(items: Array<{ kind: string; file?: File }>): Event {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: {
        items: items.map((item) => ({
          kind: item.kind,
          getAsFile: () => item.file ?? null,
        })),
      },
    })
    return event
  }

  it('uploads an image pasted from the clipboard and renames the generic "image.png"', async () => {
    const upload = vi.fn().mockResolvedValue({ name: 'pasted.png', path: '/upload/pasted.png', size: 3 })
    const wrapper = mountInput({ attachmentAdapter: { upload } })

    const event = pasteEvent([{ kind: 'file', file: new File(['png'], 'image.png', { type: 'image/png' }) }])
    wrapper.find('[data-testid="chat-input"]').element.dispatchEvent(event)

    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
    const pasted = upload.mock.calls[0]![0] as File
    expect(pasted.name).toMatch(/^pasted-\d+\.png$/)
    // Pure-file clipboard: the default paste must be swallowed (no bogus text inserted).
    expect(event.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="attachment-success"]').exists()).toBe(true))
  })

  it('keeps the default paste when the clipboard also carries text', async () => {
    const upload = vi.fn().mockResolvedValue({ name: 'a.txt', path: '/upload/a.txt' })
    const wrapper = mountInput({ attachmentAdapter: { upload } })
    const event = pasteEvent([{ kind: 'string' }, { kind: 'file', file: file('a.txt') }])

    wrapper.find('[data-testid="chat-input"]').element.dispatchEvent(event)

    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
    expect((upload.mock.calls[0]![0] as File).name).toBe('a.txt')
    expect(event.defaultPrevented).toBe(false)
  })

  it('ignores paste when the host provides no attachment adapter', async () => {
    const wrapper = mountInput()
    const event = pasteEvent([{ kind: 'file', file: file('a.txt') }])
    wrapper.find('[data-testid="chat-input"]').element.dispatchEvent(event)
    expect(wrapper.find('[data-testid="attachment-preview"]').exists()).toBe(false)
  })
})

describe('shared ChatInput draft recovery', () => {
  it('restores a draft on mount and persists edits under the key', async () => {
    const storage = memoryStorage({ 'broca.draft.input.chat': 'restored text' })
    const wrapper = mountInput({ draftStorage: storage, draftKey: 'chat' })
    await vi.waitFor(() => expect(textareaValue(wrapper)).toBe('restored text'))
    await wrapper.find('textarea').setValue('edited')
    expect(storage.data.get('broca.draft.input.chat')).toBe('edited')
    await wrapper.find('[data-testid="send-button"]').trigger('click')
    expect(storage.data.has('broca.draft.input.chat')).toBe(false)
  })
})

describe('shared ChatInput voice chain (I15)', () => {
  function asr(overrides: Partial<AsrAdapter> = {}) {
    const handlers = new Set<(e: AsrAdapterEvent) => void>()
    return {
      supported: true,
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      onEvent(handler: (e: AsrAdapterEvent) => void) {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      emit(event: AsrAdapterEvent) {
        for (const handler of [...handlers]) handler(event)
      },
      ...overrides,
    }
  }

  it('starts/stops via injected ASR and shows partial transcript', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    expect(bridge.start).toHaveBeenCalledOnce()

    // Hosts forward the AsrEventPayload discriminant (`partial`), never `asrEvent`.
    bridge.emit({ type: 'partial', text: 'hello voice' })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="voice-status"]').text()).toContain('hello voice'))
    expect(wrapper.emitted('voice-text')?.[0]).toEqual(['hello voice'])
    // partial is a preview only — it must not pollute the composer yet.
    expect(textareaValue(wrapper)).toBe('')

    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    expect(bridge.stop).toHaveBeenCalledOnce()
    // Stopping commits the residual partial (main's stopVoiceRecording(true)).
    expect(textareaValue(wrapper)).toBe('hello voice')
  })

  it('appends final transcripts to the composer and clears the preview', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    await wrapper.find('[data-testid="voice-button"]').trigger('click')

    bridge.emit({ type: 'partial', text: '你好' })
    bridge.emit({ type: 'final', text: '你好' })
    await vi.waitFor(() => expect(textareaValue(wrapper)).toBe('你好'))
    expect(wrapper.find('[data-testid="voice-status"]').exists()).toBe(true) // still recording, empty partial

    bridge.emit({ type: 'final', text: '世界' })
    await vi.waitFor(() => expect(textareaValue(wrapper)).toBe('你好世界'))

    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    expect(textareaValue(wrapper)).toBe('你好世界')
  })

  it('surfaces ASR errors and leaves the recording state', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    bridge.emit({ type: 'error', error: 'ASR 连接已断开' })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="voice-status"]').text()).toContain('ASR 连接已断开'))
    // Recording stopped: the button is back to its idle title.
    expect(wrapper.find('[data-testid="voice-button"]').attributes('title')).toBe('点击开始语音输入')
  })

  it('disables voice when ASR reports unsupported', () => {
    const wrapper = mountInput({ asr: asr({ supported: false }) })
    expect(wrapper.find('[data-testid="voice-button"]').attributes('disabled')).toBeDefined()
  })

  it('disables voice when the host reports no capture capability', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    bridge.emit({ type: 'voiceInputSupported', supported: false })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="voice-button"]').attributes('disabled')).toBeDefined())
    expect(wrapper.find('[data-testid="voice-button"]').attributes('title')).toContain('不支持语音输入')
  })

  it('resets recording state when the host stops capturing', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    bridge.emit({ type: 'partial', text: '残句' })
    bridge.emit({ type: 'voiceInputStopped' })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="voice-status"]').exists()).toBe(false))
    expect(textareaValue(wrapper)).toBe('残句')
  })

  it('stops capture when unmounted mid-recording', async () => {
    const bridge = asr()
    const wrapper = mountInput({ asr: bridge })
    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    wrapper.unmount()
    expect(bridge.stop).toHaveBeenCalled()
  })
})
