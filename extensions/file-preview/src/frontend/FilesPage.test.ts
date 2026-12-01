/**
 * Task 3.4 — `FilesPage` 的 11 条宿主回归，从
 * `broca-web/frontend/src/views/__tests__/files.view.test.ts` 迁入。
 *
 * 三个曾经断掉的点在这里继续锁死：
 * 1. 点文件 → **导航到 `filePreview` ref**（而不是 `window.open(<绝对路径>)` 打开空白页）
 * 2. `path` prop（宿主从 `?path=` 读出）→ 预览弹窗拿到 path，并定位到该文件所在目录
 * 3. `parentPath` 透传 + 共享 `navigate` ref **原样**交给导航端口
 *
 * 与原件相比的四处机械改动（断言语义不变，逐条对齐）：
 * - `useRoute().query.path` → `path` prop；`useRouter().push/replace` → 注入/传入的
 *   `NavigationPort`（`createNavigation()` 的真实实现 + 一个记录调用的包装）。
 *   原件里 `screenRoute(ref)` 那一步映射**不再属于本组件**：路由路径映射归宿主
 *   （`packages/features/src/screens/routes.ts` 有独立用例），本组件只保证「ref 原样上抛」。
 * - `@broca/features` 的 stub 换成真实 `FilesScreen` / `FilePreviewDialog`（同一扩展包内，
 *   没必要再打桩；也顺便验证搬过来的两个文件仍能互相装配）。
 * - 平台上下文用 `providePlatform(createMockPlatform())`，只 spy `apiClient.call`。
 * - 第 11 条读样式源码的路径从 `views/Files.vue` 变成 `src/frontend/FilesPage.vue`。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { providePlatform, type PlatformContext } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import { createNavigation, type NavigationPort, type NavigationRef } from '@broca/features'
import FilesPage from './FilesPage.vue'
import FilesScreen from './FilesScreen.vue'
import FilePreviewDialog from './FilePreviewDialog.vue'
import filesPageSource from './FilesPage.vue?raw'

let platform: PlatformContext
let apiCall: ReturnType<typeof vi.spyOn>

/** 真实 `createNavigation()` + 调用记录（原件用 `router.push/replace` 的 spy）。 */
function fakeNavigation(): { port: NavigationPort; calls: NavigationRef[] } {
  const inner = createNavigation()
  const calls: NavigationRef[] = []
  return {
    calls,
    port: {
      get current() {
        return inner.current
      },
      navigate(ref) {
        calls.push(ref)
        inner.navigate(ref)
      },
      back() {
        inner.back()
      },
    },
  }
}

/** `Array.prototype.at` isn't in the app's TS lib target — index manually. */
function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1]
}

function listing(currentPath: string, entries: { name: string; path: string; is_dir: boolean }[] = []) {
  return { current_path: currentPath, parent_path: currentPath === '/' ? undefined : '/', files: entries }
}

function mockListing(response: unknown): void {
  apiCall.mockImplementation(async (name: string, params: { path?: string }) =>
    name === 'listFiles' ? response : { path: params?.path, preview: 'hello', size: 5 },
  )
}

beforeEach(() => {
  platform = createMockPlatform()
  providePlatform(platform)
  apiCall = vi.spyOn(platform.apiClient, 'call')
  mockListing(
    listing('/ws', [
      { name: 'README.md', path: '/ws/README.md', is_dir: false },
      { name: 'src', path: '/ws/src', is_dir: true },
    ]),
  )
})

describe('FilesPage (extension wiring)', () => {
  it('loads the backend cwd by default and passes parentPath to the screen', async () => {
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    expect(apiCall).toHaveBeenCalledWith('listFiles', { path: '.' })
    const props = wrapper.getComponent(FilesScreen).props()
    expect(props.parentPath).toBe('/')
    expect(props.currentPath).toBe('/ws')
    expect(wrapper.getComponent(FilePreviewDialog).props().modelValue).toBe(false)
  })

  it('opens the preview by navigating to the filePreview ref instead of window.open on the absolute path', async () => {
    const openFile = vi.spyOn(platform.hostBridge, 'openFile')
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    wrapper.getComponent(FilesScreen).vm.$emit('open', '/ws/README.md', false)
    await flushPromises()

    expect(last(calls)).toEqual({ screen: 'filePreview', params: { path: '/ws/README.md' } })
    // 宿主打开文件只走导航端口，绝不直接调 `hostBridge.openFile`：Web 端那个实现是
    // `window.open(<绝对文件路径>)`，浏览器当站点内 URL 处理，于是新标签页空白。
    expect(openFile).not.toHaveBeenCalled()
  })

  it('enters a directory instead of previewing it', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    apiCall.mockImplementationOnce(async () => listing('/ws/src'))
    wrapper.getComponent(FilesScreen).vm.$emit('open', '/ws/src', true)
    await flushPromises()

    expect(calls).toHaveLength(0)
    expect(apiCall).toHaveBeenLastCalledWith('listFiles', { path: '/ws/src' })
  })

  it('turns the path prop into an open preview and lands the listing on that directory', async () => {
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { path: '/ws/src/main.ts', navigation: port } })
    await flushPromises()

    expect(apiCall).toHaveBeenCalledWith('listFiles', { path: '/ws/src' })
    const preview = wrapper.getComponent(FilePreviewDialog)
    expect(preview.props().modelValue).toBe(true)
    expect(preview.props().path).toBe('/ws/src/main.ts')
  })

  it('closing the preview navigates back to the plain files screen so the URL is shareable again', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { path: '/ws/README.md', navigation: port } })
    await flushPromises()

    wrapper.getComponent(FilePreviewDialog).vm.$emit('update:modelValue', false)
    await flushPromises()

    expect(last(calls)).toEqual({ screen: 'files' })
  })

  it('refreshes the directory after a successful save', async () => {
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { path: '/ws/README.md', navigation: port } })
    await flushPromises()
    apiCall.mockClear()
    mockListing(listing('/ws'))

    wrapper.getComponent(FilePreviewDialog).vm.$emit('saved', { path: '/ws/README.md', size: 12 })
    await flushPromises()

    // SIZE / MODIFIED 两列要立刻反映新内容，而不是等用户手动再点一次目录
    expect(apiCall).toHaveBeenCalledWith('listFiles', { path: '/ws' })
  })

  it('forwards a shared filePreview navigation ref to the port untouched', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    const ref = { screen: 'filePreview', params: { path: '/ws/a.md' } } as const
    wrapper.getComponent(FilesScreen).vm.$emit('navigate', ref)
    await flushPromises()

    // 旧实现在这里把 ref 压成 `/files`，于是 `?path=` 被吃掉（预览打不开）。
    expect(last(calls)).toEqual(ref)
  })

  it('routes the Home button ref to the port too', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    wrapper.getComponent(FilesScreen).vm.$emit('navigate', { screen: 'chat' })
    await flushPromises()

    expect(last(calls)).toEqual({ screen: 'chat' })
  })

  it('navigates up with the parentPath reported by the backend', async () => {
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    apiCall.mockImplementationOnce(async () => listing('/'))
    wrapper.getComponent(FilesScreen).vm.$emit('navigateUp')
    await flushPromises()

    expect(apiCall).toHaveBeenLastCalledWith('listFiles', { path: '/' })
  })

  it('keeps the list empty when the backend call fails', async () => {
    apiCall.mockRejectedValueOnce(new Error('boom'))
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    expect(wrapper.getComponent(FilesScreen).props().files).toEqual([])
  })

  /**
   * 回归：`sessionId`（宿主从 `?session_id=` 读出）必须一路传到 `listFiles`。
   *
   * 断言的是「默认目录由后端换算」这件事本身：前端仍然发 `path: '.'`，只是多带一个
   * `session_id` —— 后端据此把默认目录定成该会话的 workspace。少了这个参数，
   * 从聊天页 📂 进来看到的就是 uvicorn 进程 cwd，而不是用户正在改的项目。
   */
  it('forwards sessionId to listFiles so the default dir is the session workspace', async () => {
    const { port } = fakeNavigation()
    mount(FilesPage, { props: { sessionId: 's-1', navigation: port } })
    await flushPromises()

    expect(apiCall).toHaveBeenCalledWith('listFiles', { path: '.', session_id: 's-1' })
  })

  it('keeps the request byte-identical when there is no session', async () => {
    const { port } = fakeNavigation()
    mount(FilesPage, { props: { navigation: port } })
    await flushPromises()

    // 无会话时**不能**多出 `session_id: undefined`：请求体要可断言、可对比（老行为）
    expect(apiCall).toHaveBeenCalledWith('listFiles', { path: '.' })
  })

  it('carries sessionId in the preview ref and keeps it when the dialog closes', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { sessionId: 's-1', navigation: port } })
    await flushPromises()

    wrapper.getComponent(FilesScreen).vm.$emit('open', '/ws/README.md', false)
    await flushPromises()
    expect(last(calls)).toEqual({ screen: 'filePreview', params: { path: '/ws/README.md', session_id: 's-1' } })

    wrapper.getComponent(FilePreviewDialog).vm.$emit('update:modelValue', false)
    await flushPromises()
    // 关掉弹窗回 `/files` 仍带着会话，否则同一次浏览里默认目录会跳回服务器 cwd
    expect(last(calls)).toEqual({ screen: 'files', params: { session_id: 's-1' } })
  })

  it('passes the backend root_path to the screen so breadcrumbs stop at the workspace', async () => {
    // 后端带 session_id 时会回 `root_path`（= 会话 workspace）：面包屑据此裁掉边界以上的
    // 祖先目录，否则点一下 `ws` / `proj` 就是一次越界 403。
    apiCall.mockImplementation(async (name: string) =>
      name === 'listFiles'
        ? { current_path: '/ws/proj/src', parent_path: '/ws/proj', root_path: '/ws/proj', files: [] }
        : {},
    )
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { sessionId: 's-1', navigation: port } })
    await flushPromises()

    expect(wrapper.getComponent(FilesScreen).props().basePath).toBe('/ws/proj')
  })

  it('hands sessionId to the preview dialog so reads/writes stay inside the workspace', async () => {
    const { port } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { sessionId: 's-1', path: '/ws/a.md', navigation: port } })
    await flushPromises()

    // 边界只在服务端（扩展的 `/files/{preview,edit}` 按 `session_id` 判定），
    // 弹窗不拿到它会读/写工作区外的任意文件。
    expect(wrapper.getComponent(FilePreviewDialog).props().sessionId).toBe('s-1')

    const anonymous = mount(FilesPage, { props: { navigation: port } })
    await flushPromises()
    expect(anonymous.getComponent(FilePreviewDialog).props().sessionId).toBe('')
  })

  it('adds sessionId to a filePreview ref echoed back by the shared screen', async () => {
    const { port, calls } = fakeNavigation()
    const wrapper = mount(FilesPage, { props: { sessionId: 's-1', navigation: port } })
    await flushPromises()

    // 共享 `FilesScreen` 点文件时会自己再发一次 ref（不含会话）：同 tick 的第二次导航
    // 若原样下发会把 `?session_id=` 冲掉。
    wrapper.getComponent(FilesScreen).vm.$emit('navigate', { screen: 'filePreview', params: { path: '/ws/a.md' } })
    await flushPromises()

    expect(last(calls)).toEqual({ screen: 'filePreview', params: { path: '/ws/a.md', session_id: 's-1' } })
  })

  it('reduces the page gutter on narrow screens', () => {
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(filesPageSource)?.[1] ?? ''
    expect(mobile).toMatch(/\.broca-view\s*\{[^}]*padding:\s*8px 4px/)
  })
})
