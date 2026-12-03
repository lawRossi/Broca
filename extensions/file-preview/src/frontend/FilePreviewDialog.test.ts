/**
 * 共享文件预览弹窗回归。
 *
 * 断点回顾：Web 文件浏览器点文件只做 `window.open(<绝对路径>)`，预览内容永远出不来。
 * 这里锁定修复后的取数契约：
 * - 文本 → `previewFile { path, encoding: 'text' }`，渲染 `preview`
 * - 图片/音视频 → `previewFile { path, encoding: 'base64' }`，渲染 data URL
 * - 后端回 `preview: null + message`（二进制/过大）时展示 message 而不是空白
 * - 编辑（重构中一并丢掉的能力）：`platform.http.put('/files/edit', { content }, { query: { path } })`，
 *   只有文本可编辑，未保存修改在「取消 / 关闭」时必须先确认
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
// Task 3.4 — 从 `packages/features/src/components/file/` 原样搬入；唯一改动是这个测试平台：
// 原件用 features 内部的 `stores/testPlatform.ts`（内部相对路径，扩展不能反向依赖），这里
// 换成协议包公开的测试子路径 `@broca/protocol/testing#createMockPlatform`（同样是内存
// PlatformContext：无网络 / 无 DOM / 无端口）。
import { createMockPlatform, type MockHttpCall, type MockPlatformContext } from '@broca/protocol/testing'
import FilePreviewDialog from './FilePreviewDialog.vue'

let platform: MockPlatformContext
let call: ReturnType<typeof vi.fn>
/**
 * `platform.http.put` 的 spy：默认**透传** mock 实现（请求仍会记进 `platform.http.calls`，
 * 单测因此能看到真正发出的 method / path / query / body）；只有需要自定义响应体
 * （`size` / `modified_time`）的用例才 `putRespondsWith(...)`。
 */
let put: MockInstance
/** spy 之前的原始 `put`（mock 实现）：调它才会把请求记进 `platform.http.calls`。 */
let realPut: MockPlatformContext['http']['put']
/** 下一次保存的响应体覆盖（默认透传 mock 自己的返回值）。 */
let nextPutResult: unknown

function respond(result: unknown): void {
  call.mockResolvedValueOnce(result)
}

/**
 * 让下一次保存返回自定义响应体（`size` / `modified_time`）。
 *
 * 用「覆盖返回值」而不是 `put.mockResolvedValueOnce(...)`：后者会短路掉 mock 实现，
 * 请求就**不会**再记进 `platform.http.calls`，出网契约（method / path / query / body）
 * 也就断言不到了。
 */
function putRespondsWith(payload: unknown): void {
  nextPutResult = payload
}

beforeEach(() => {
  resetPlatformForTests()
  platform = createMockPlatform()
  call = vi.fn()
  nextPutResult = undefined
  realPut = platform.http.put
  // 透传：先跑真实 mock（记录请求），再按需替换响应体
  put = vi.spyOn(platform.http, 'put').mockImplementation((async (path: string, body?: unknown, options?: unknown) => {
    const result = await realPut(path, body, options as never)
    return nextPutResult === undefined ? result : nextPutResult
  }) as never)
  vi.spyOn(platform.apiClient, 'call').mockImplementation(call as never)
  providePlatform(platform)
})

/**
 * 记录下来的请求 → Web 适配器实际会拼出的 URL。
 *
 * `query` 两端都由 `URLSearchParams` 序列化（端口契约），这里做同一件事再反向解码：
 * **能还原成原路径**才说明扩展没有自己 `encodeURIComponent`（那会双重编码，服务端
 * `searchParams.get('path')` 解出来是字面量 `%20`）。
 * 空格序列化成 `+` 还是 `%20` 由序列化器决定（Phase 1 / D3 裁定等价，不改宿主 axios 行为），
 * 所以断言只看「可还原」，不看字节串。
 */
function sentUrl(request: MockHttpCall): URL {
  const url = new URL(`http://broca.local/api${request.path}`)
  for (const [key, value] of Object.entries(request.query)) url.searchParams.set(key, value)
  return url
}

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
  async function openText(content = 'line1', path = '/ws/a.md', sessionId?: string) {
    respond({ path, size: content.length, mime_type: 'text/markdown', preview: content })
    const wrapper = open(path, sessionId)
    await flushPromises()
    return wrapper
  }

  /** 进入编辑态并写入新内容（保证 dirty，保存按钮可用）。 */
  async function startEditing(value = 'new content', path = '/ws/a.md', sessionId?: string) {
    const wrapper = await openText('old', path, sessionId)
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue(value)
    return wrapper
  }

  /** 点保存并等异步收尾。 */
  async function saveIt(wrapper: ReturnType<typeof mount>): Promise<void> {
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()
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

  it('opens an editor seeded with the previewed content and saves through platform.http', async () => {
    const wrapper = await openText('old')
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')

    const editor = wrapper.get('[data-testid="file-preview-editor"]')
    expect((editor.element as HTMLTextAreaElement).value).toBe('old')
    // 没有改动时保存按钮不可用
    expect(wrapper.get('[data-testid="file-preview-save"]').attributes('disabled')).toBeDefined()

    await editor.setValue('new content')
    expect(wrapper.find('[data-testid="file-preview-dirty"]').exists()).toBe(true)

    putRespondsWith({ path: '/ws/a.md', size: 11, modified_time: 1700000000 })
    await saveIt(wrapper)

    // 保存不再占用共享 op 表的 `editFile`：请求走端口，URL / body / query 见下一个用例
    expect(call).not.toHaveBeenCalledWith('editFile', expect.anything())
    expect(platform.http.calls).toHaveLength(1)
    expect(platform.http.calls[0]).toMatchObject({ method: 'PUT', path: '/files/edit' })
    // `res?.size` / `res?.modified_time` 的消费形状不变
    expect(wrapper.emitted('saved')?.[0]).toEqual([{ path: '/ws/a.md', size: 11, modified_time: 1700000000 }])
    // 保存后回到预览态并显示新内容
    expect(wrapper.find('[data-testid="file-preview-editor"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-preview-text"]').text()).toContain('new content')
  })

  it('keeps the editor open and surfaces the backend error when saving fails', async () => {
    const wrapper = await startEditing('changed')

    put.mockRejectedValueOnce(new Error('文件不可写'))
    await saveIt(wrapper)

    expect(wrapper.get('[data-testid="file-preview-error"]').text()).toContain('文件不可写')
  })

  it('confirms before discarding unsaved changes on cancel', async () => {
    const confirm = vi.spyOn(platform.feedback, 'confirm')
    const wrapper = await startEditing('changed')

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
    expect(platform.http.calls).toHaveLength(0)
  })

  it('confirms before closing with unsaved changes', async () => {
    const confirm = vi.spyOn(platform.feedback, 'confirm')
    const wrapper = await startEditing('changed')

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
    const wrapper = await startEditing('   ')

    confirm.mockResolvedValueOnce(false)
    await saveIt(wrapper)
    expect(confirm).toHaveBeenCalled()
    expect(platform.http.calls).toHaveLength(0)
  })
})

/**
 * 保存的**出网契约**（Task 3.3）：保存从共享 op `editFile` 迁到 `platform.http`。
 *
 * 三条断言各对应一个真实失败模式：
 * - 路径编码：自己再 `encodeURIComponent` 一次 → 双重编码（服务端拿到字面量 `%20`）；
 * - 特殊字符：`#` / `?` / 中文若拼进 URL 字符串会被解析成 fragment / query 分隔符；
 * - `session_id`：漏掉它**不会让任何老用例变红**，但后端 `_guard_session_workspace`
 *   只在带了会话时才生效 —— 等于静默关掉「不许爬出工作区」的 403 边界。
 */
describe('FilePreviewDialog save transport', () => {
  async function editAndSave(
    path: string,
    value = 'new content',
    sessionId?: string,
  ): Promise<ReturnType<typeof mount>> {
    respond({ path, size: 3, mime_type: 'text/plain', preview: 'old' })
    const wrapper = open(path, sessionId)
    await flushPromises()
    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue(value)
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()
    return wrapper
  }

  it('save_puts_content_with_encoded_path', async () => {
    await editAndSave('/tmp/a b.txt')

    expect(platform.http.calls).toHaveLength(1)
    const [request] = platform.http.calls
    expect(request.method).toBe('PUT')
    expect(request.path).toBe('/files/edit')
    expect(request.body).toEqual({ content: 'new content' })

    const url = sentUrl(request)
    // 字段被分隔符吃掉 → query 里就没有 path 了
    expect(url.searchParams.get('path')).toBe('/tmp/a b.txt')
    // 双重编码的具体指纹：`%` 被再编码一次（`%2520`），服务端解出来是字面量 `%20`
    expect(url.toString()).not.toContain('%25')
  })

  it('encodes_special_paths', async () => {
    // `#` 会被当成 fragment、`?` 会被当成 query 分隔符、`%` 是编码前缀、中文必须 UTF-8 编码
    const paths = ['/ws/中文 目录/说明 文档.md', '/tmp/a#b?.txt', '/ws/100% done.txt']

    for (const path of paths) {
      const before = platform.http.calls.length
      await editAndSave(path)

      expect(platform.http.calls, `${path} 没有发出保存请求`).toHaveLength(before + 1)
      const request = platform.http.calls[before]!
      const url = sentUrl(request)
      // 端口 path 只有路由；路径原值全部在 query 里，且能原样还原
      expect(url.pathname, path).toBe('/api/files/edit')
      expect(url.searchParams.get('path'), path).toBe(path)
      // 序列化 / 反序列化互为逆运算：双重编码（`%` → `%25`）在这一步就还原不回来
      expect(Object.fromEntries(url.searchParams), path).toEqual(request.query)
    }
  })

  it('forwards_session_id_so_the_workspace_guard_still_applies', async () => {
    await editAndSave('/ws/a.md', 'new', 's-1')

    const [withSession] = platform.http.calls
    expect(withSession?.query).toEqual({ path: '/ws/a.md', session_id: 's-1' })
    // 没有会话（聊天页附件预览）：逐字不带，不能多出一个 `session_id: undefined`
    await editAndSave('/ws/b.md')
    expect(platform.http.calls[1]?.query).toEqual({ path: '/ws/b.md' })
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
    expect(style).toContain('--broca-local-file-preview-body-height')
    expect(rule('.broca-file-preview__code')).toContain('height: var(--broca-local-file-preview-body-height)')
    expect(rule('.broca-file-preview__editor')).toContain('height: var(--broca-local-file-preview-body-height)')
    // 编辑框不允许手动 resize：拖动后高度又和预览不一致了
    expect(rule('.broca-file-preview__editor')).toContain('resize: none')
  })

  /**
   * 回归：带会话时 `session_id` 必须跟着 `previewFile` / 保存请求走。
   *
   * 后端用它把读写收敛在会话 workspace 内（文件浏览页不许爬出项目目录）。少了这个参数，
   * 文件页能打开工作区外的任意文件 —— 边界只在服务端，前端唯一能做的是把它带上。
   * 不带 `sessionId` 的调用（聊天页附件预览）必须保持**不带**该参数。
   */
  it('forwards session_id to previewFile and the save request when a session is present', async () => {
    respond({ path: '/ws/a.md', size: 3, mime_type: 'text/markdown', preview: 'old' })
    const wrapper = open('/ws/a.md', 's-1')
    await flushPromises()

    expect(call).toHaveBeenCalledWith('previewFile', { path: '/ws/a.md', encoding: 'text', session_id: 's-1' })

    await wrapper.get('[data-testid="file-preview-edit"]').trigger('click')
    await wrapper.get('[data-testid="file-preview-editor"]').setValue('new')
    await wrapper.get('[data-testid="file-preview-save"]').trigger('click')
    await flushPromises()

    expect(platform.http.calls.at(-1)?.query).toEqual({ path: '/ws/a.md', session_id: 's-1' })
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
    expect(rule('.broca-file-preview__media')).toContain('height: var(--broca-local-file-preview-body-height)')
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
    expect(mobile).toMatch(/--broca-local-file-preview-body-height:\s*clamp\(180px/)
  })
})
