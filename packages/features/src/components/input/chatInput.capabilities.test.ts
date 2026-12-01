import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { BrocaCapabilitiesKey, BrocaRegistryKey, ComponentRegistry } from '@broca/ui'
import ChatInput from './ChatInput.vue'
import type { AttachmentAdapter } from './attachment.ts'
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

function mountInput(props: Record<string, unknown> = {}, hasAudio = true, registry?: ComponentRegistry) {
  return mount(ChatInput, {
    props,
    global: {
      provide: {
        [BrocaCapabilitiesKey as symbol]: { has: (name: string) => name === 'nativeAudio' && hasAudio },
        // Only provided when a case needs a real token; otherwise `ChatInput` falls back
        // to `defaultRegistry` (empty), which is the honest "no implementation" state.
        ...(registry ? { [BrocaRegistryKey as symbol]: registry } : {}),
      },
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

/**
 * I15 was rewritten in Phase 3: the voice *chain* (start/stop, partial/final/error
 * events, unsupported host, host-driven stop) migrated into `extensions/voice-input`
 * together with the implementation, and is covered there by `AudioInput.test.ts`.
 *
 * Core keeps exactly two assertions — it owns the mount point and the text append,
 * nothing else:
 * 1. no registered `AudioInput` → no mic, only the `voice-hidden` marker;
 * 2. a registered one that emits `text` → the composer gets the text.
 */
describe('shared ChatInput voice mount point (I15, Phase 3)', () => {
  const FakeAudioInput = defineComponent({
    name: 'FakeAudioInput',
    emits: ['text', 'recording'],
    setup(_props, { emit }) {
      return () => h('button', { 'data-testid': 'voice-button', onClick: () => emit('text', '语音文本') })
    },
  })

  it('renders the mic only when the AudioInput token is registered', async () => {
    const withoutToken = mountInput()
    expect(withoutToken.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(withoutToken.find('[data-testid="voice-hidden"]').exists()).toBe(true)

    const registry = new ComponentRegistry()
    registry.register('AudioInput', FakeAudioInput)
    const withToken = mountInput({}, true, registry)
    expect(withToken.find('[data-testid="voice-button"]').exists()).toBe(true)
    expect(withToken.find('[data-testid="voice-hidden"]').exists()).toBe(false)
  })

  it('appends text from the registered implementation into the composer', async () => {
    const registry = new ComponentRegistry()
    registry.register('AudioInput', FakeAudioInput)
    const wrapper = mountInput({}, true, registry)

    await wrapper.find('[data-testid="voice-button"]').trigger('click')

    expect(textareaValue(wrapper)).toBe('语音文本')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['语音文本'])
  })
})
