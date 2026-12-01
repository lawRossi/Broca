/**
 * 共享文件预览弹窗回归。
 *
 * 断点回顾：Web 文件浏览器点文件只做 `window.open(<绝对路径>)`，预览内容永远出不来。
 * 这里锁定修复后的取数契约：
 * - 文本 → `previewFile { path, encoding: 'text' }`，渲染 `preview`
 * - 图片/音视频 → `previewFile { path, encoding: 'base64' }`，渲染 data URL
 * - 后端回 `preview: null + message`（二进制/过大）时展示 message 而不是空白
 * - 编辑（重构中一并丢掉的能力）：`editFile { path, content }`，只有文本可编辑，
 *   未保存修改在「取消 / 关闭」时必须先确认
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { providePlatform, resetPlatformForTests, type PlatformContext } from '@broca/protocol'
// Task 3.4 — 从 `packages/features/src/components/file/` 原样搬入；唯一改动是这个测试平台：
// 原件用 features 内部的 `stores/testPlatform.ts`（内部相对路径，扩展不能反向依赖），这里
// 换成协议包公开的测试子路径 `@broca/protocol/testing#createMockPlatform`（同样是内存
// PlatformContext：无网络 / 无 DOM / 无端口）。
import { createMockPlatform } from '@broca/protocol/testing'
import FilePreviewDialog from './FilePreviewDialog.vue'

let platform: PlatformContext
let call: ReturnType<typeof vi.fn>

function respond(result: unknown): void {
  call.mockResolvedValueOnce(result)
}

beforeEach(() => {
  resetPlatformForTests()
  platform = createMockPlatform()
  call = vi.fn()
  vi.spyOn(platform.apiClient, 'call').mockImplementation(call as never)
  providePlatform(platform)
})

function open(path: string, sessionId?: string): ReturnType<typeof mount> {
  return mount(FilePreviewDialog, { props: { modelValue: true, path, sessionId } })
}

describe('FilePreviewDialog', () => {
  it('requests text encoding and renders file content', async () => {
    respond({ path: '/ws/README.md', size: 11, mime_type: 'text/markdown', preview: 'hello\nworld' })
    const wrapper = open('/ws/README.md')
    await flushPromises()

    expect(call).toHaveBeenCalledWith('previewFile', { path: '/ws/README.md', encoding: 'text' })
    expect(wrapper.get('[data-testid="file-preview-text"]').text()).toContain('hello')
    expect(wrapper.get('[data-testid="file-preview-ext"]').text()).toBe('md')
    expect(wrapper.get('[data-testid="file-preview-size"]').text()).toBe('11 B')
    expect(wrapper.find('[data-testid="file-preview-error"]').exists()).toBe(false)
  })

  it('requests base64 for images and builds a data url', async () => {
    respond({ path: '/ws/logo.png', size: 4, mime_type: 'image/png', content_base64: 'QUJD' })
    const wrapper = open('/ws/logo.png')
    await flushPromises()

    expect(call).toHaveBeenCalledWith('previewFile', { path: '/ws/logo.png', encoding: 'base64' })
    const img = wrapper.get('[data-testid="file-preview-image"] img')
    expect(img.attributes('src')).toBe('data:image/png;base64,QUJD')
  })

  it('falls back to the extension when the backend omits mime_type', async () => {
    respond({ path: '/ws/clip.mp4', size: 4, content_base64: 'QUJD' })
    const wrapper = open('/ws/clip.mp4')
    await flushPromises()

    expect(wrapper.get('[data-testid="file-preview-video"] video').attributes('src')).toBe('data:video/mp4;base64,QUJD')
  })

  it('shows the backend message when the file cannot be previewed as text', async () => {
    respond({
      path: '/ws/blob.bin',
      size: 8,
      mime_type: 'application/octet-stream',
      preview: null,
      message: 'Binary file, cannot preview as text',
    })
    const wrapper = open('/ws/blob.bin')
    await flushPromises()

    expect(wrapper.get('[data-testid="file-preview-notice"]').text()).toBe('Binary file, cannot preview as text')
  })

  it('shows the backend message when a media payload is missing', async () => {
    respond({
      path: '/ws/huge.png',
      size: 99,
      mime_type: 'image/png',
      preview: null,
      message: 'File too large for preview',
    })
    const wrapper = open('/ws/huge.png')
    await flushPromises()

    expect(wrapper.get('[data-testid="file-preview-notice"]').text()).toBe('File too large for preview')
  })

  it('surfaces request failures instead of rendering a blank dialog', async () => {
    call.mockRejectedValueOnce(new Error('File not found: /ws/gone.md'))
    const wrapper = open('/ws/gone.md')
    await flushPromises()

    expect(wrapper.get('[data-testid="file-preview-error"]').text()).toContain('File not found')
  })

  it('does not fetch until it is open, and refetches when the path changes', async () => {
    respond({ path: '/ws/a.md', size: 1, preview: 'A' })
    const wrapper = mount(FilePreviewDialog, { props: { modelValue: false, path: '/ws/a.md' } })
    await flushPromises()
    expect(call).not.toHaveBeenCalled()

    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)

    respond({ path: '/ws/b.md', size: 1, preview: 'B' })
    await wrapper.setProps({ path: '/ws/b.md' })
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="file-preview-text"]').text()).toContain('B')
  })

  it('closes through the footer button and the dialog model', async () => {
    respond({ path: '/ws/a.md', size: 1, preview: 'A' })
    const wrapper = open('/ws/a.md')
    await flushPromises()

    await wrapper.get('[data-testid="file-preview-close"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
})

describe('FilePreviewDialog editing', () => {
  /** 打开一个可编辑的文本文件（每次都补一次 previewFile 响应）。 */
  async function openText(content = 'line1') {
    respond({ path: '/ws/a.md', size: content.length, mime_type: 'text/markdown', preview: content })
    const wrapper = open('/ws/a.md')
    await flushPromises()
    return wrapper
  }

  it('offers editing only for text content', async () => {
    respond({ path: '/ws/logo.png', size: 4, mime_type: 'image/png', content_base64: 'QUJD' })
    const image = open('/ws/logo.png')
    await flushPromises()
    expect(image.find('[data-testid="file-preview-edit"]').exists()).toBe(false)

    respond({ path: '/ws/blob.bin', size: 8, preview: null, message: 'Binary file, cannot preview as text' })
    const binary = open('/ws/blob.bin')
    await flushPromises()
    expect(binary.find('[data-testid="file-preview-edit"]').exists()).toBe(false)

    const text = await openText()
    expect(text.find('[data-testid="file-preview-edit"]').exists()).toBe(true)
  })

  it('opens an editor seeded with the previewed content and saves through editFile', async () => {
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')

    const editor = wrapper.get('[data-testid="file-preview-editor"]')
    expect((editor.element as HTMLTextAreaElement).value).toBe('old')
    // 没有改动时保存按钮不可用
    expect(wrapper.get('[data-testid="file-preview-save"]').attributes('disabled')).toBeDefined()

    await editor.setValue('new content')
    expect(wrapper.find('[data-testid="file-preview-dirty"]').exists()).toBe(true)

    respond({ path: '/ws/a.md', size: 11, modified_time: 1700000000 })
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()

    expect(call).toHaveBeenLastCalledWith('editFile', { path: '/ws/a.md', content: 'new content' })
    expect(wrapper.emitted('saved')?.[0]).toEqual([{ path: '/ws/a.md', size: 11, modified_time: 1700000000 }])
    // 保存后回到预览态并显示新内容
    expect(wrapper.find('[data-testid="file-preview-editor"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-preview-text"]').text()).toContain('new content')
  })

  it('keeps the editor open and surfaces the backend error when saving fails', async () => {
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('changed')

    call.mockRejectedValueOnce(new Error('文件不可写'))
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="file-preview-error"]').text()).toContain('文件不可写')
  })

  it('confirms before discarding unsaved changes on cancel', async () => {
    const confirm = vi.spyOn(platform.feedback, 'confirm')
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('changed')

    confirm.mockResolvedValueOnce(false)
    await wrapper.get('[data-testid="file-preview-cancel"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalled()
    expect(wrapper.find('[data-testid="file-preview-editor"]').exists()).toBe(true)

    confirm.mockResolvedValueOnce(true)
    await wrapper.get('[data-testid="file-preview-cancel"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-preview-editor"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-preview-text"]').text()).toContain('old')
    expect(call).not.toHaveBeenCalledWith('editFile', expect.anything())
  })

  it('confirms before closing with unsaved changes', async () => {
    const confirm = vi.spyOn(platform.feedback, 'confirm')
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('changed')

    // 编辑态下 footer 是「取消 / 保存」，关闭走弹窗右上角的 ×（与遮罩、Esc 同一条路径）
    confirm.mockResolvedValueOnce(false)
    await wrapper.get('.ui-dialog__close').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    confirm.mockResolvedValueOnce(true)
    await wrapper.get('.ui-dialog__close').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })

  it('asks before saving an empty file', async () => {
    const confirm = vi.spyOn(platform.feedback, 'confirm')
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('   ')

    confirm.mockResolvedValueOnce(false)
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalled()
    expect(call).not.toHaveBeenCalledWith('editFile', expect.anything())
  })
})

/**
 * 布局契约（jsdom 没有排版，量不出滚动条与真实高度，只能锁样式源码）：
 * - 两个 bug 都是 CSS 层的：`容器 overflow:auto + <pre> overflow:auto` → 双滚动条；
 *   预览跟内容高度走、编辑固定 `min-height` → 切「编辑」弹窗抽高。
 */
describe('FilePreviewDialog layout contract', () => {
  /**
   * 本包项目的 cwd 可能是仓库根或**扩展包根**（`pnpm --filter` / 根 vitest 的 project root
   * 都指向包根），两种都兼容；路径随迁移从 `src/components/file/` 变成 `src/frontend/`。
   */
  const BASE = process.cwd().endsWith('extensions/file-preview')
    ? process.cwd()
    : resolve(process.cwd(), 'extensions/file-preview')
  const source = readFileSync(resolve(BASE, 'src/frontend/FilePreviewDialog.vue'), 'utf8')
  const style = source.slice(source.indexOf('<style scoped>'))

  /** 取出某条选择器声明的属性块（要求独占一行 + 紧跟 `{`，避免命中共前缀的规则）。 */
  function rule(selector: string): string {
    const match = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(style)
    if (!match) throw new Error(`样式规则未找到: ${selector}`)
    return match[1] ?? ''
  }

  it('shares one content height between preview and editor (no jump when toggling)', () => {
    expect(style).toContain('--broca-file-preview-body-height')
    expect(rule('.broca-file-preview__code')).toContain('height: var(--broca-file-preview-body-height)')
    expect(rule('.broca-file-preview__editor')).toContain('height: var(--broca-file-preview-body-height)')
    // 编辑框不允许手动 resize：拖动后高度又和预览不一致了
    expect(rule('.broca-file-preview__editor')).toContain('resize: none')
  })

  /**
   * 回归：带会话时 `session_id` 必须跟着 `previewFile` / `editFile` 走。
   *
   * 后端用它把读写收敛在会话 workspace 内（文件浏览页不许爬出项目目录）。少了这个参数，
   * 文件页能打开工作区外的任意文件 —— 边界只在服务端，前端唯一能做的是把它带上。
   * 不带 `sessionId` 的调用（聊天页附件预览）必须保持**不带**该参数。
   */
  it('forwards session_id to previewFile and editFile when a session is present', async () => {
    respond({ path: '/ws/a.md', size: 3, mime_type: 'text/markdown', preview: 'old' })
    const wrapper = open('/ws/a.md', 's-1')
    await flushPromises()

    expect(call).toHaveBeenCalledWith('previewFile', { path: '/ws/a.md', encoding: 'text', session_id: 's-1' })

    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('new')
    respond({ path: '/ws/a.md', size: 3, modified_time: 1700000000 })
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()

    expect(call).toHaveBeenLastCalledWith('editFile', { path: '/ws/a.md', content: 'new', session_id: 's-1' })
  })

  it('omits session_id when there is no session (attachment preview stays unbounded)', async () => {
    respond({ path: '/ws/a.md', size: 3, mime_type: 'text/markdown', preview: 'old' })
    open('/ws/a.md')
    await flushPromises()

    // 逐字相等：请求体里不能多出一个 `session_id: undefined`
    expect(call).toHaveBeenCalledWith('previewFile', { path: '/ws/a.md', encoding: 'text' })
  })

  it('keeps a single scroll container (double-scrollbar regression)', () => {
    expect(rule('.broca-file-preview__pre')).not.toContain('overflow')
    expect(rule('.broca-file-preview__code')).toContain('overflow: auto')
    // 媒体区同高，且不产生自己的滚动条
    expect(rule('.broca-file-preview__media')).toContain('height: var(--broca-file-preview-body-height)')
    expect(rule('.broca-file-preview__media')).not.toContain('overflow: auto')
  })

  it('mobile: path wraps, long code lines wrap, and the editor stays at 16px', () => {
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(style)?.[1] ?? ''
    expect(mobile).toMatch(/\.broca-file-preview__meta\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(mobile).toMatch(/\.broca-file-preview__meta code\s*\{[^}]*min-width:\s*0/)
    expect(mobile).toMatch(/\.broca-file-preview__gutter\s*\{[^}]*display:\s*none/)
    expect(mobile).toMatch(/\.broca-file-preview__pre\s*\{[^}]*white-space:\s*pre-wrap/)
    expect(mobile).toMatch(/\.broca-file-preview__editor\s*\{[^}]*font-size:\s*16px/)
    // 桌面端高度契约不变，窄屏只是覆盖变量
    expect(mobile).toMatch(/--broca-file-preview-body-height:\s*clamp\(180px/)
  })
})
