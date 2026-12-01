/**
 * Task 3.4 — `FilesScreen` 的 3 条用例，从
 * `packages/features/src/screens/screens.test.ts` **逐条搬入**（用例名与断言未改）。
 *
 * 与原件相比只有三处机械改动：
 * 1. 组件 import 从 `./FilesScreen.vue`（features 内）变成扩展里的同名文件；
 * 2. 第 4 条（原混合用例的 Files 部分）改名并自带 `createNavigation()` 端口；
 * 3. 读样式源码的路径从 `src/screens/FilesScreen.vue` 变成
 *    `src/frontend/FilesScreen.vue`（本包 project root 下）。
 *
 * 原件里那条混合用例 `Task/Job/Files screens navigate without a router` 的 Files 部分单独
 * 迁成第 4 条（Task/Job 部分留在 features 自己的用例），断言未改：`navigate` 事件 →
 * `{ screen: 'filePreview', params: { path } }`，并且真实导航端口的 `current` 也跟着变。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import { BrocaNavigationKey, createNavigation } from '@broca/features'
import FilesScreen from './FilesScreen.vue'

function globalProvides(
  options: { capabilities?: readonly string[]; navigation?: ReturnType<typeof createNavigation> } = {},
) {
  const allowed = options.capabilities ?? ['nativeFilePicker', 'nativeAudio']
  return {
    [BrocaCapabilitiesKey as symbol]: { has: (name: string) => allowed.includes(name) },
    ...(options.navigation ? { [BrocaNavigationKey as symbol]: options.navigation } : {}),
  }
}

describe('FilesScreen (migrated)', () => {
  it('FilesScreen opens files/dirs from the whole row without per-row action buttons', async () => {
    const wrapper = mount(FilesScreen, {
      props: {
        files: [
          { name: 'a.txt', path: '/tmp/a.txt', is_dir: false },
          { name: 'src', path: '/tmp/src', is_dir: true },
        ],
      },
      global: { provide: globalProvides() },
    })
    // No more 查看/进入 buttons: clicking anywhere on the row is the action.
    expect(wrapper.find('[data-testid="file-preview"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-enter"]').exists()).toBe(false)
    expect(wrapper.find('.col-actions').exists()).toBe(false)

    await wrapper.findAll('[data-testid="file-row"]')[0]!.trigger('click')
    expect(wrapper.emitted('open')).toEqual([['/tmp/a.txt', false]])
    expect(wrapper.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'filePreview', params: { path: '/tmp/a.txt' } })

    await wrapper.findAll('[data-testid="file-row"]')[1]!.trigger('click')
    expect(wrapper.emitted('open')).toEqual([
      ['/tmp/a.txt', false],
      ['/tmp/src', true],
    ])
    // Directories navigate to the listing, never to a preview dialog.
    expect(wrapper.emitted('navigate')).toHaveLength(1)
  })

  it('FilesScreen navigates without a router through the injected port', async () => {
    // 原件里这条混在 `Task/Job/Files screens navigate without a router` 里（Task/Job 部分
    // 留在 features 自己的用例）。搬迁后它更关键：宿主真的 provide 了
    // `BrocaNavigationKey`（`createBrocaPlugin` 用它 provide `ctx.navigation`），
    // 所以共享屏会**直接**驱动导航端口，而不是只 emit 给 `FilesPage` 转手。
    const navigation = createNavigation()
    const wrapper = mount(FilesScreen, {
      props: { files: [{ name: 'a.txt', path: '/tmp/a.txt', is_dir: false }] },
      global: { provide: globalProvides({ navigation }) },
    })
    await wrapper.find('[data-testid="file-open"]').trigger('click')
    expect(wrapper.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'filePreview', params: { path: '/tmp/a.txt' } })
    expect(navigation.current.screen).toBe('filePreview')
  })

  /**
   * 回归：带边界（`basePath` = 会话 workspace）时，面包屑只显示 workspace **以下**的部分。
   *
   * `/ws/proj/src` 若照旧渲染 `ws` / `proj`，点一下就是一次越界请求 —— 后端现在会 403，
   * 用户看到的是「点了面包屑，文件列表空掉 + 报错」。根按钮代表 workspace 本身，用目录名。
   */
  it('FilesScreen trims breadcrumbs to the workspace boundary', async () => {
    const wrapper = mount(FilesScreen, {
      props: { files: [], currentPath: '/ws/proj/src/lib', basePath: '/ws/proj' },
      global: { provide: globalProvides() },
    })

    const crumbs = wrapper.findAll('.broca-files__crumb').map((crumb) => crumb.text())
    // 根按钮（workspace 名）+ src + lib；祖先 `ws` / `proj` 不再出现
    expect(crumbs).toEqual(['proj', 'src', 'lib'])
    expect(wrapper.get('[data-testid="files-crumb-root"]').attributes('title')).toBe('/ws/proj')

    await wrapper.findAll('.broca-files__crumb')[1]!.trigger('click')
    expect(wrapper.emitted('navigatePath')?.[0]).toEqual(['/ws/proj/src'])
  })

  it('FilesScreen keeps the full path breadcrumb when there is no boundary', async () => {
    const wrapper = mount(FilesScreen, {
      props: { files: [], currentPath: '/ws/proj/src' },
      global: { provide: globalProvides() },
    })

    expect(wrapper.findAll('.broca-files__crumb').map((crumb) => crumb.text())).toEqual(['Root', 'ws', 'proj', 'src'])
  })

  it('FilesScreen hides the native picker entry when the capability is missing', () => {
    const wrapper = mount(FilesScreen, {
      props: { files: [] },
      global: { provide: globalProvides({ capabilities: [] }) },
    })
    expect(wrapper.find('[data-testid="file-picker"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-picker-hidden"]').exists()).toBe(true)
  })

  it('FilesScreen keeps only the name column on narrow screens', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/frontend/FilesScreen.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    // 多列 + nowrap 在 375px 下会把文件名挤成单字竖排；操作已由整行点击承载。
    expect(mobile).toMatch(/\.col-size,\s*\.col-time,\s*\.col-perm\s*\{[^}]*display:\s*none/)
    expect(mobile).toMatch(/\.broca-files__table-wrap\s*\{[^}]*overflow-x:\s*auto/)
    expect(mobile).toMatch(/\.broca-files__search\s*\{[^}]*flex:\s*1 1 100%/)
  })
})
