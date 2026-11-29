// 共享图片放大预览（lightbox）：两端同一份实现，所以交互（开关、翻页、缩放、
// 键盘、滚动锁、焦点归还）需要在这里锁死，避免宿主各自再写一套。
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ImageLightbox from './ImageLightbox.vue'
import { imageGallery, isImageAttachment } from './imageGallery.ts'
import type { MessageFileRef } from '@broca/protocol'

const IMAGES = [
  { name: 'a.png', url: '/api/files/raw?path=a.png' },
  { name: 'b.png', url: '/api/files/raw?path=b.png' },
]

type LightboxWrapper = VueWrapper<InstanceType<typeof ImageLightbox>>

let mounted: LightboxWrapper | null = null

function open(index: number | null, images = IMAGES): LightboxWrapper {
  mounted = mount(ImageLightbox, {
    props: { index, images, 'onUpdate:index': (value: number | null) => mounted?.setProps({ index: value }) },
    attachTo: document.body,
  })
  return mounted
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
  document.querySelector<T>(`[data-testid="${testId}"]`)

function file(overrides: Partial<MessageFileRef> = {}): MessageFileRef {
  return { name: 'a.png', url: '/files/raw?path=a.png', path: '/u/a.png', size: 1, type: 'image/png', ...overrides }
}

describe('isImageAttachment', () => {
  it('detects images by MIME', () => {
    expect(isImageAttachment(file())).toBe(true)
    expect(isImageAttachment(file({ name: 'x', type: 'application/pdf' }))).toBe(false)
  })

  it('falls back to the extension when the row has no MIME (legacy data)', () => {
    expect(isImageAttachment({ name: 'pasted-1.PNG', type: '' })).toBe(true)
    expect(isImageAttachment({ name: 'notes.txt', type: '' })).toBe(false)
    // 有 MIME 但非图片：即便扩展名像图片也不当图片（避免 XSS 式的伪图片）
    expect(isImageAttachment({ name: 'evil.png', type: 'text/html' })).toBe(false)
  })
})

describe('imageGallery', () => {
  it('keeps only images, preserves the source index and resolves the display url', () => {
    const gallery = imageGallery(
      [
        file({ name: 'spec.pdf', type: 'application/pdf' }),
        file({ name: 'a.png' }),
        file({ name: 'b.png', url: '/api/files/raw?path=b.png' }),
      ],
      '/api',
    )
    expect(gallery).toEqual([
      { name: 'a.png', url: '/api/files/raw?path=a.png', fileIndex: 1 },
      { name: 'b.png', url: '/api/files/raw?path=b.png', fileIndex: 2 },
    ])
  })

  it('tolerates null/undefined attachment lists', () => {
    expect(imageGallery(null, '/api')).toEqual([])
    expect(imageGallery(undefined, '/api')).toEqual([])
  })

  it('resolves against the host base (VS Code webview backend origin)', () => {
    expect(imageGallery([file()], 'http://backend.test:9000/api')[0]?.url).toBe(
      'http://backend.test:9000/api/files/raw?path=a.png',
    )
  })
})

describe('ImageLightbox', () => {
  it('renders nothing while closed', () => {
    open(null)
    expect(q('image-lightbox')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('shows the image, name and counter, and locks page scroll while open', async () => {
    open(0)
    await nextTick()
    expect(q<HTMLImageElement>('image-lightbox-image')?.getAttribute('src')).toBe(IMAGES[0]!.url)
    expect(q('image-lightbox-name')?.textContent).toBe('a.png')
    expect(q('image-lightbox-counter')?.textContent).toBe('1 / 2')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('closes on Escape / close button / backdrop and restores scroll', async () => {
    const wrapper = open(0)
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.props('index')).toBeNull()
    expect(document.body.style.overflow).toBe('')

    await wrapper.setProps({ index: 0 })
    await nextTick()
    q('image-lightbox-close')?.click()
    await nextTick()
    expect(wrapper.props('index')).toBeNull()

    await wrapper.setProps({ index: 0 })
    await nextTick()
    q('image-lightbox')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(wrapper.props('index')).toBeNull()
  })

  it('navigates with the arrows and wraps around', async () => {
    const wrapper = open(0)
    await nextTick()
    q('image-lightbox-next')?.click()
    await nextTick()
    expect(wrapper.props('index')).toBe(1)
    q('image-lightbox-next')?.click()
    await nextTick()
    expect(wrapper.props('index')).toBe(0)
    q('image-lightbox-prev')?.click()
    await nextTick()
    expect(wrapper.props('index')).toBe(1)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    await nextTick()
    expect(wrapper.props('index')).toBe(0)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    await nextTick()
    expect(wrapper.props('index')).toBe(1)
  })

  it('hides navigation for a single image', async () => {
    open(0, [IMAGES[0]!])
    await nextTick()
    expect(q('image-lightbox-prev')).toBeNull()
    expect(q('image-lightbox-next')).toBeNull()
    expect(q('image-lightbox-counter')).toBeNull()
  })

  it('toggles between fit and natural size when the image is clicked', async () => {
    open(0)
    await nextTick()
    const stage = q('image-lightbox-stage')
    const image = q('image-lightbox-image')
    expect(image?.classList.contains('is-zoomed')).toBe(false)
    image?.click()
    await nextTick()
    expect(image?.classList.contains('is-zoomed')).toBe(true)
    expect(stage?.classList.contains('is-zoomed')).toBe(true)
    image?.click()
    await nextTick()
    expect(image?.classList.contains('is-zoomed')).toBe(false)
  })

  it('focuses the close button on open and returns focus on close', async () => {
    const trigger = document.createElement('button')
    trigger.textContent = 'thumb'
    document.body.append(trigger)
    trigger.focus()
    const wrapper = open(0)
    await nextTick()
    await nextTick()
    expect(document.activeElement?.getAttribute('data-testid')).toBe('image-lightbox-close')
    await wrapper.setProps({ index: null })
    await nextTick()
    expect(document.activeElement).toBe(trigger)
  })

  it('stays closed when the index points past the gallery', () => {
    open(5)
    expect(q('image-lightbox')).toBeNull()
  })
})
