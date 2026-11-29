// Backend-relative attachment display URLs must be resolved per host before they
// reach `<img src>`: Web is same-origin (`/api` proxied to the backend) while a
// VS Code webview needs the backend origin. Legacy rows (`/files/raw?path=…`,
// written before the backend added the `/api` prefix) must also work.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createApp, defineComponent, h } from 'vue'
import { DEFAULT_MEDIA_BASE, MEDIA_BASE_KEY, resolveMediaUrl, useMediaBase } from './mediaUrl.ts'
import TurnCard from './TurnCard.vue'
import MessageItem from './MessageItem.vue'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import type { Message } from '@broca/protocol'

const LEGACY = '/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png'
const PREFIXED = '/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png'

function turn(overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
    turnId: 't-1',
    sequenceNumber: 1,
    agentId: 'a-1',
    agentName: 'Main',
    userMessage: 'hi',
    userMessages: ['hi'],
    userMessageFromAgent: [false],
    status: 'completed',
    currentTool: null,
    currentFilePath: null,
    currentTodoList: [],
    totalDuration: 1,
    totalSteps: 2,
    toolCallStats: [],
    finalResponse: 'done',
    reasoningContent: '',
    isActive: false,
    startedAt: 0,
    createdAt: '2025-01-01T00:00:00Z',
    lastMessageId: null,
    changedFiles: null,
    errorMessage: null,
    errorSeverity: null,
    recoveryHint: null,
    userFiles: null,
    ...overrides,
  }
}

function userMessage(url: string): Message {
  return {
    message_id: 'm-1',
    message_type: 'user_message',
    timestamp: '2026-11-28T05:19:39.000Z',
    role: 'user',
    data: {
      content: '看图',
      raw_input: '看图',
      files: [{ name: 'pasted-1.png', url, path: '/uploads/pasted-1.png', size: 42, type: 'image/png' }],
    },
  } as Message
}

/** Same user message, arbitrary attachments. */
function withFiles(files: Message['data']['files']): Message {
  return { ...userMessage(LEGACY), data: { ...userMessage(LEGACY).data, files } } as Message
}

describe('resolveMediaUrl', () => {
  it('returns an empty string for empty input (no `<img src="">` breakage)', () => {
    expect(resolveMediaUrl('')).toBe('')
    expect(resolveMediaUrl(undefined)).toBe('')
    expect(resolveMediaUrl(null)).toBe('')
  })

  it('leaves absolute and protocol-relative URLs untouched', () => {
    for (const url of [
      'https://file.example.com/uploads/a.png',
      'http://backend.test:9000/api/files/raw?path=x',
      'data:image/png;base64,AAA',
      'blob:http://localhost:5177/abc',
      '//cdn.example.com/a.png',
      'ref://abc',
    ]) {
      expect(resolveMediaUrl(url)).toBe(url)
    }
  })

  it('leaves non-rooted relative paths alone', () => {
    expect(resolveMediaUrl('uploads/a.png')).toBe('uploads/a.png')
  })

  it('keeps `/api/...` URLs under the same-origin API base (Web default)', () => {
    expect(DEFAULT_MEDIA_BASE).toBe('/api')
    expect(resolveMediaUrl(PREFIXED)).toBe(PREFIXED)
  })

  it('adds the missing `/api` prefix to legacy `/files/raw` URLs', () => {
    expect(resolveMediaUrl(LEGACY)).toBe(PREFIXED)
  })

  it('resolves against a backend origin for host-frame clients (VS Code webview)', () => {
    expect(resolveMediaUrl(PREFIXED, 'http://backend.test:9000/api')).toBe(
      'http://backend.test:9000/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png',
    )
    expect(resolveMediaUrl(LEGACY, 'http://backend.test:9000/api')).toBe(
      'http://backend.test:9000/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png',
    )
  })

  it('tolerates a trailing slash in the configured base', () => {
    expect(resolveMediaUrl(PREFIXED, 'http://backend.test:9000/api/')).toBe(
      'http://backend.test:9000/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png',
    )
  })
})

describe('attachment thumbnails resolve the display URL', () => {
  it('TurnCard renders legacy `/files/raw` thumbnails through the API base', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userFiles: [
            { name: 'pasted-1.png', url: LEGACY, path: '/uploads/pasted-1.png', size: 42, type: 'image/png' },
          ],
        }),
      },
    })
    expect(wrapper.find('.broca-turn-card__file-thumb').attributes('src')).toBe(PREFIXED)
  })

  it('TurnCard uses the injected media base (VS Code: backend origin)', () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userFiles: [
            { name: 'pasted-1.png', url: PREFIXED, path: '/uploads/pasted-1.png', size: 42, type: 'image/png' },
          ],
        }),
      },
      global: { provide: { [MEDIA_BASE_KEY as symbol]: 'http://backend.test:9000/api' } },
    })
    expect(wrapper.find('.broca-turn-card__file-thumb').attributes('src')).toBe(
      'http://backend.test:9000/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fa.png',
    )
  })

  it('TurnCard thumbnail click opens the shared lightbox at the matching image', async () => {
    const wrapper = mount(TurnCard, {
      props: {
        turn: turn({
          userFiles: [
            { name: 'spec.pdf', url: LEGACY, path: '/uploads/spec.pdf', size: 10, type: 'application/pdf' },
            { name: 'a.png', url: LEGACY, path: '/uploads/a.png', size: 42, type: 'image/png' },
            { name: 'b.png', url: PREFIXED, path: '/uploads/b.png', size: 42, type: 'image/png' },
          ],
        }),
      },
      attachTo: document.body,
    })
    // 非图片不是可点缩略图
    expect(wrapper.find('[data-testid="turn-file-thumb-0"]').exists()).toBe(false)
    expect(document.querySelector('[data-testid="image-lightbox"]')).toBeNull()

    await wrapper.find('[data-testid="turn-file-thumb-1"]').trigger('click')
    const image = document.querySelector('[data-testid="image-lightbox-image"]') as HTMLImageElement | null
    expect(image?.getAttribute('src')).toBe(PREFIXED)
    // 计数器是「画廊内」序号（2 张图片，pdf 不计）：第 1 张
    expect(document.querySelector('[data-testid="image-lightbox-counter"]')?.textContent).toBe('1 / 2')
    expect(document.querySelector('[data-testid="image-lightbox-name"]')?.textContent).toBe('a.png')
    wrapper.unmount()
  })

  it('MessageItem emits a resolved URL for non-image attachments (host preview)', async () => {
    const wrapper = mount(MessageItem, {
      props: {
        message: withFiles([
          { name: 'report.pdf', url: LEGACY, path: '/uploads/report.pdf', size: 42, type: 'application/pdf' },
        ]),
      },
      attachTo: document.body,
    })
    await wrapper.find('[data-testid="user-file-0"]').trigger('click')
    const emitted = wrapper.emitted('previewFile') as unknown[][]
    expect(emitted).toHaveLength(1)
    expect((emitted[0]![0] as { url: string }).url).toBe(PREFIXED)
    wrapper.unmount()
  })

  it('MessageItem opens the shared lightbox for image attachments (no host needed)', async () => {
    const wrapper = mount(MessageItem, {
      props: { message: userMessage(LEGACY) },
      attachTo: document.body,
    })
    expect(document.querySelector('[data-testid="image-lightbox"]')).toBeNull()
    await wrapper.find('[data-testid="user-file-0"]').trigger('click')
    expect(wrapper.emitted('previewFile')).toBeUndefined()
    const image = document.querySelector('[data-testid="image-lightbox-image"]') as HTMLImageElement | null
    expect(image?.getAttribute('src')).toBe(PREFIXED)
    wrapper.unmount()
  })

  it('useMediaBase falls back to the same-origin API base when nothing is provided', () => {
    let seen = ''
    const probe = defineComponent({
      setup() {
        seen = useMediaBase()
        return () => h('div')
      },
    })
    const app = createApp(probe)
    app.mount(document.createElement('div'))
    expect(seen).toBe(DEFAULT_MEDIA_BASE)
    app.unmount()
  })
})
