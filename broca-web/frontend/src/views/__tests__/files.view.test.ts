/**
 * Web 文件浏览器宿主回归（预览修复）。
 *
 * 三个曾经断掉的点在这里锁死：
 * 1. 点文件 → 写 `?path=`（而不是 `window.open(<绝对路径>)` 打开空白页）
 * 2. `?path=` 深链 → 预览弹窗拿到 path，并定位到该文件所在目录
 * 3. `parentPath` 透传 + 共享 `navigate` ref 走 `screenRoute`（保留 filePreview 的 path）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import filesViewSource from '../Files.vue?raw'

const mock = vi.hoisted(() => {
  const filesScreenEvents: Record<string, unknown[]> = {}
  const previewProps: Record<string, unknown> = {}
  const apiCall = vi.fn()
  const pushed: unknown[] = []
  const replaced: unknown[] = []
  const route = { query: {} as Record<string, string | undefined> }
  const router = {
    push: vi.fn((arg: unknown) => {
      pushed.push(arg)
      return Promise.resolve()
    }),
    replace: vi.fn((arg: unknown) => {
      replaced.push(arg)
      return Promise.resolve()
    }),
  }
  // 与真实 `screenRoute` 保持同形（chat → /chat、filePreview → /files?path=…）
  const screenRoute = vi.fn((ref: { screen: string; params?: Record<string, string> }) => {
    if (ref.screen === 'filePreview') return `/files?path=${encodeURIComponent(ref.params?.path ?? '')}`
    return ref.screen === 'chat' ? '/chat' : '/files'
  })
  const openFile = vi.fn(() => Promise.resolve())
  return { filesScreenEvents, previewProps, apiCall, pushed, replaced, route, router, screenRoute, openFile }
})

vi.mock('vue-router', () => ({
  useRoute: () => mock.route,
  useRouter: () => mock.router,
}))

vi.mock('@broca/features', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    FilesScreen: defineComponent({
      name: 'FilesScreen',
      props: ['files', 'currentPath', 'parentPath', 'loading'],
      emits: ['open', 'navigatePath', 'navigateUp', 'openPicker', 'navigate'],
      setup(props, { emit, expose }) {
        expose({ emit })
        // 暴露 props 供断言（parentPath 曾经忘记传）
        Object.assign(mock.filesScreenEvents, { props })
        return () => h('div', { 'data-testid': 'files-screen-stub' })
      },
    }),
    FilePreviewDialog: defineComponent({
      name: 'FilePreviewDialog',
      props: ['modelValue', 'path'],
      emits: ['update:modelValue', 'saved'],
      setup(props, { emit, expose }) {
        expose({ emit })
        Object.assign(mock.previewProps, { emit })
        return () =>
          h('div', {
            'data-testid': 'file-preview-stub',
            'data-open': String(props.modelValue),
            'data-path': String(props.path ?? ''),
          })
      },
    }),
    screenRoute: mock.screenRoute,
    usePlatform: () => ({
      apiClient: { call: mock.apiCall },
      hostBridge: { selectWorkspace: vi.fn() },
    }),
    useUserStore: () => ({ isLoggedIn: true }),
  }
})

const Files = (await import('../Files.vue')).default

/** `Array.prototype.at` isn't in the web app's TS lib target — index manually. */
function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1]
}

function listing(currentPath: string, entries: { name: string; path: string; is_dir: boolean }[] = []) {
  return { current_path: currentPath, parent_path: currentPath === '/' ? undefined : '/', files: entries }
}

beforeEach(() => {
  vi.clearAllMocks()
  mock.route.query = {}
  mock.pushed.length = 0
  mock.replaced.length = 0
  for (const key of Object.keys(mock.previewProps)) delete mock.previewProps[key]
  mock.apiCall.mockResolvedValue(
    listing('/ws', [
      { name: 'README.md', path: '/ws/README.md', is_dir: false },
      { name: 'src', path: '/ws/src', is_dir: true },
    ]),
  )
})

describe('Files view (host wiring)', () => {
  it('loads the backend cwd by default and passes parentPath to the screen', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    expect(mock.apiCall).toHaveBeenCalledWith('listFiles', { path: '.' })
    const props = wrapper.getComponent({ name: 'FilesScreen' }).props() as Record<string, unknown>
    expect(props.parentPath).toBe('/')
    expect(props.currentPath).toBe('/ws')
    expect(wrapper.find('[data-testid="file-preview-stub"]').attributes('data-open')).toBe('false')
  })

  it('opens the preview by pushing ?path= instead of window.open on the absolute path', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    const screen = wrapper.getComponent({ name: 'FilesScreen' })
    screen.vm.$emit('open', '/ws/README.md', false)
    await flushPromises()

    expect(last(mock.pushed)).toEqual({ path: '/files', query: { path: '/ws/README.md' } })
    expect(mock.openFile).not.toHaveBeenCalled()
  })

  it('enters a directory instead of previewing it', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    mock.apiCall.mockResolvedValueOnce(listing('/ws/src'))
    wrapper.getComponent({ name: 'FilesScreen' }).vm.$emit('open', '/ws/src', true)
    await flushPromises()

    expect(mock.pushed).toHaveLength(0)
    expect(mock.apiCall).toHaveBeenLastCalledWith('listFiles', { path: '/ws/src' })
  })

  it('turns ?path= into an open preview and lands the listing on that directory', async () => {
    mock.route.query = { path: '/ws/src/main.ts' }
    const wrapper = mount(Files)
    await flushPromises()

    expect(mock.apiCall).toHaveBeenCalledWith('listFiles', { path: '/ws/src' })
    const preview = wrapper.get('[data-testid="file-preview-stub"]')
    expect(preview.attributes('data-open')).toBe('true')
    expect(preview.attributes('data-path')).toBe('/ws/src/main.ts')
  })

  it('closing the preview drops the query so the URL is shareable again', async () => {
    mock.route.query = { path: '/ws/README.md' }
    const wrapper = mount(Files)
    await flushPromises()

    wrapper.getComponent({ name: 'FilePreviewDialog' }).vm.$emit('update:modelValue', false)
    await flushPromises()

    expect(last(mock.replaced)).toEqual({ path: '/files' })
  })

  it('refreshes the directory after a successful save', async () => {
    mock.route.query = { path: '/ws/README.md' }
    const wrapper = mount(Files)
    await flushPromises()
    mock.apiCall.mockClear()

    wrapper.getComponent({ name: 'FilePreviewDialog' }).vm.$emit('saved', { path: '/ws/README.md', size: 12 })
    await flushPromises()

    // SIZE / MODIFIED 两列要立刻反映新内容，而不是等用户手动再点一次目录
    expect(mock.apiCall).toHaveBeenCalledWith('listFiles', { path: '/ws' })
  })

  it('maps a shared filePreview navigation ref through screenRoute', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    wrapper
      .getComponent({ name: 'FilesScreen' })
      .vm.$emit('navigate', { screen: 'filePreview', params: { path: '/ws/a.md' } })
    await flushPromises()

    expect(mock.screenRoute).toHaveBeenCalledWith({ screen: 'filePreview', params: { path: '/ws/a.md' } })
    expect(last(mock.pushed)).toBe('/files?path=%2Fws%2Fa.md')
  })

  it('routes the Home button through screenRoute too', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    wrapper.getComponent({ name: 'FilesScreen' }).vm.$emit('navigate', { screen: 'chat' })
    await flushPromises()

    expect(last(mock.pushed)).toBe('/chat')
  })

  it('navigates up with the parentPath reported by the backend', async () => {
    const wrapper = mount(Files)
    await flushPromises()

    mock.apiCall.mockResolvedValueOnce(listing('/'))
    wrapper.getComponent({ name: 'FilesScreen' }).vm.$emit('navigateUp')
    await flushPromises()

    expect(mock.apiCall).toHaveBeenLastCalledWith('listFiles', { path: '/' })
  })

  it('keeps the list empty when the backend call fails', async () => {
    mock.apiCall.mockRejectedValueOnce(new Error('boom'))
    const wrapper = mount(Files)
    await flushPromises()

    expect((wrapper.getComponent({ name: 'FilesScreen' }).props() as { files: unknown[] }).files).toEqual([])
  })

  it('reduces the page gutter on narrow screens', () => {
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(filesViewSource)?.[1] ?? ''
    expect(mobile).toMatch(/\.broca-view\s*\{[^}]*padding:\s*8px 4px/)
  })
})
