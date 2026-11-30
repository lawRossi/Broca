/**
 * 路由守卫回归（R3.4 覆盖率补测）。
 *
 * `router/index.ts` 的 `beforeEach` 之前只有静态路由断言覆盖（18.8%）：
 * 未登录跳 /auth、已登录放行、以及每次导航前 `userStore.init()` 的调用都没有用例。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const init = vi.fn(async () => {})
const state = { isLoggedIn: false }
vi.mock('@broca/features', () => ({
  useUserStore: () => ({
    init,
    get isLoggedIn() {
      return state.isLoggedIn
    },
  }),
}))
vi.mock('@/views/Chat.vue', () => ({ default: { name: 'Chat', render: () => null } }))
vi.mock('@/views/Home.vue', () => ({ default: { name: 'Home', render: () => null } }))
vi.mock('@/views/Crews.vue', () => ({ default: { name: 'Crews', render: () => null } }))
vi.mock('@/views/Jobs.vue', () => ({ default: { name: 'Jobs', render: () => null } }))
vi.mock('@/views/Tasks.vue', () => ({ default: { name: 'Tasks', render: () => null } }))
// `/files` 现在由扩展提供内容（`ExtensionScreenRoute.vue` 是宿主侧的路由壳）。
vi.mock('@/views/ExtensionScreenRoute.vue', () => ({
  default: { name: 'ExtensionScreenRoute', render: () => null },
}))
vi.mock('@/views/Settings.vue', () => ({ default: { name: 'Settings', render: () => null } }))
vi.mock('@/views/Auth.vue', () => ({ default: { name: 'Auth', render: () => null } }))

const { default: router } = await import('@/router')

describe('router auth guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.isLoggedIn = false
  })

  it('sends an anonymous visitor on a guarded route to /auth', async () => {
    await router.push('/settings')
    expect(init).toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/auth')
  })

  it('lets a logged-in user through to the requested route', async () => {
    state.isLoggedIn = true
    await router.push('/tasks')
    expect(router.currentRoute.value.path).toBe('/tasks')
    expect(router.currentRoute.value.meta.requiresAuth).toBe(true)
  })

  it('always calls userStore.init() before deciding', async () => {
    state.isLoggedIn = true
    await router.push('/files')
    expect(init).toHaveBeenCalledTimes(1)
    await router.push('/jobs')
    expect(init).toHaveBeenCalledTimes(2)
  })

  it('an anonymous visitor may still reach /auth', async () => {
    await router.push('/auth')
    expect(router.currentRoute.value.path).toBe('/auth')
  })

  it('legacy /sessions lands on /chat instead of a blank page', async () => {
    state.isLoggedIn = true
    await router.push('/sessions')
    expect(router.currentRoute.value.path).toBe('/chat')
    // 落点（上次会话 / 第一个会话 / 提示创建）由 Chat 视图决定，重定向本身不再带抽屉参数
    expect(router.currentRoute.value.query.drawer).toBeUndefined()
  })
})
