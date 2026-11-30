/**
 * Home 导航入口回归（Review R3.1 — Phase 4 Medium #5）。
 *
 * 旧实现：`/tasks`、`/jobs`、`/files`、`/crews` 路由存在但没有任何入口，
 * 用户只能手输 URL（I11 可用性断链）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const mock = vi.hoisted(() => {
  const userStore = {
    username: 'reviewer',
    userId: 'local',
    isLoggedIn: true,
    userInfo: { id: 'local', name: 'reviewer', avatar: '' } as { id: string; name: string; avatar: string } | null,
    fetchUserInfo: vi.fn(() => Promise.resolve(undefined)),
    logout: vi.fn(),
  }
  const platform = {
    feedback: { success: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    apiClient: { call: vi.fn(() => Promise.resolve({})) },
    hostBridge: { uploadFile: vi.fn(() => Promise.resolve({ path: '', url: '' })) },
  }
  const router = { push: vi.fn(() => Promise.resolve()) }
  return { userStore, platform, router }
})

vi.mock('vue-router', () => ({ useRouter: () => mock.router }))
vi.mock('@broca/features', () => ({
  useUserStore: () => mock.userStore,
  usePlatform: () => mock.platform,
}))

const HomeView = (await import('@/views/Home.vue')).default

beforeEach(() => {
  mock.userStore.isLoggedIn = true
  mock.router.push.mockClear()
  mock.userStore.logout.mockClear()
})

describe('Web Home 导航入口（R3.1）', () => {
  it('AC4 提供 chat/tasks/jobs/files/crews/settings 六个入口', () => {
    const wrapper = mount(HomeView)
    for (const key of ['chat', 'tasks', 'jobs', 'files', 'crews', 'settings']) {
      expect(wrapper.find(`[data-testid="home-nav-${key}"]`).exists(), `${key} 入口缺失`).toBe(true)
    }
    wrapper.unmount()
  })

  it('AC4 点击入口跳转到对应路由', async () => {
    const wrapper = mount(HomeView)
    const targets = [
      ['tasks', '/tasks'],
      ['jobs', '/jobs'],
      ['files', '/files'],
      ['crews', '/crews'],
      ['settings', '/settings'],
      ['chat', '/chat'],
    ] as const
    for (const [key, path] of targets) {
      await wrapper.find(`[data-testid="home-nav-${key}"]`).trigger('click')
      expect(mock.router.push).toHaveBeenCalledWith(path)
    }
    wrapper.unmount()
  })

  it('未登录时被重定向到 /auth，且退出登录清理后跳转', async () => {
    mock.userStore.isLoggedIn = false
    const anonymous = mount(HomeView)
    expect(mock.router.push).toHaveBeenCalledWith('/auth')
    anonymous.unmount()

    mock.userStore.isLoggedIn = true
    const wrapper = mount(HomeView)
    await wrapper.find('[data-testid="home-logout"]').trigger('click')
    expect(mock.userStore.logout).toHaveBeenCalled()
    expect(mock.router.push).toHaveBeenCalledWith('/auth')
    wrapper.unmount()
  })
})
