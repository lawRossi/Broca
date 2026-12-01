/**
 * Task 3.4 — `activate()` 的宿主门禁与贡献点。
 *
 * 三条硬约束在这里锁死：
 * 1. **Web 才注册**：`extension.json` 声明 `hosts: ["web"]`，`activate` 里还有一层
 *    `ctx.host !== 'web'` 的运行时兜底 —— VS Code 目前没有文件浏览屏、也没有 📂 入口，
 *    迁进扩展**不能**多出来（`vscode_host_registers_nothing`）。
 * 2. 屏名必须叫 `files`：宿主路由渲染 `<ExtensionScreen name="files" :scope="{ path }" />`。
 * 3. 📂 必须以 `header-actions` 槽贡献，且 `data-testid="open-files"` 不变（e2e / 视觉基线用）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { BrocaNavigationKey, createNavigation } from '@broca/features'
import type { ExtensionContext, ExtensionManifest } from '@broca/features'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import { activate } from './activate'
import FilesPage from './FilesPage.vue'
import FilesEntryButton from './FilesEntryButton.vue'

const manifest: ExtensionManifest = {
  id: 'file-preview',
  name: '文件预览',
  version: '0.1.0',
  apiVersion: 1,
  loading: 'builtin',
  hosts: ['web'],
}

/** 只实现本扩展用到的那部分贡献句柄（其余抛错，防止悄悄多用）。 */
function contextFor(host: 'web' | 'vscode') {
  const screens: { name: string; component: unknown }[] = []
  const slots: { name: string; component: unknown; id?: string }[] = []
  const ctx = {
    manifest,
    extensionId: manifest.id,
    host,
    vue: {},
    ui: {},
    features: {},
    platform: createMockPlatform(),
    navigation: createNavigation(),
    contributions: {
      screen: vi.fn((name: string, component: unknown) => {
        screens.push({ name, component })
        return { dispose: vi.fn() }
      }),
      slot: vi.fn((name: string, component: unknown, options?: { id?: string }) => {
        slots.push({ name, component, id: options?.id })
        return { dispose: vi.fn() }
      }),
    },
    notify: vi.fn(),
    onDispose: vi.fn(),
  }
  return { ctx: ctx as unknown as ExtensionContext, screens, slots, navigation: ctx.navigation }
}

afterEach(() => {
  resetPlatformForTests()
})

describe('file-preview activate', () => {
  it('web_host_registers_files_screen_and_entry_button', () => {
    const { ctx, screens, slots } = contextFor('web')
    activate(ctx)

    expect(screens).toHaveLength(1)
    expect(screens[0]!.name).toBe('files')
    expect(screens[0]!.component).toBe(FilesPage)

    expect(slots).toHaveLength(1)
    expect(slots[0]).toEqual({ name: 'header-actions', component: FilesEntryButton, id: 'files-entry' })
  })

  it('vscode_host_registers_nothing', () => {
    const { ctx, screens, slots } = contextFor('vscode')
    activate(ctx)

    // VS Code 侧现状就是「没有文件屏、没有 📂」，迁移不得改变宿主能力面。
    expect(screens).toEqual([])
    expect(slots).toEqual([])
  })

  it('renders the entry button with the frozen testid/title and navigates to the files screen', async () => {
    const { ctx, slots, navigation } = contextFor('web')
    providePlatform(ctx.platform)
    const navigate = vi.spyOn(navigation, 'navigate')
    activate(ctx)

    // 📂 会读共享 chat store 拿当前会话（`session_id` 决定文件页默认目录），
    // 所以挂载时要有一个 pinia 实例（生产里是宿主那一个）。
    const button = mount(slots[0]!.component as typeof FilesEntryButton, {
      global: { plugins: [createPinia()], provide: { [BrocaNavigationKey as symbol]: navigation } },
    })
    // e2e / 视觉基线都靠这三个属性定位 📂，改名等于静默的视觉回归。
    expect(button.attributes('data-testid')).toBe('open-files')
    expect(button.attributes('title')).toBe('文件预览')
    expect(button.attributes('aria-label')).toBe('文件预览')
    expect(button.text()).toContain('📂')

    await button.trigger('click')
    expect(navigate).toHaveBeenCalledWith({ screen: 'files' })
  })
})
