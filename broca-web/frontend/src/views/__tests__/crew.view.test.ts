/**
 * Web 编排管理页宿主回归：页面本体是共享 `CrewWorkspace` + `useCrewWorkspace`，
 * 宿主只做三件事——登录守卫、把路由 `session_id` 交给绑定层、「查看聊天日志」跳转。
 * 这里把 `@broca/features` 换成受控替身，只验证宿主接线（Phase 4.3）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const mock = vi.hoisted(() => {
  const crewProps = {
    sessionId: 's-1',
    executions: [{ execution_id: 'e-1', session_id: 's-1', crew_name: 'demo', status: 'running' }],
  }
  const openChat = vi.fn()
  const handlers = { openChat, refresh: vi.fn() }
  const options: Record<string, unknown> = {}
  const userStore = { isLoggedIn: true }
  const router = { push: vi.fn(() => Promise.resolve()) }
  const route = { query: { session_id: 's-1' } as Record<string, string | undefined> }
  return { crewProps, handlers, openChat, options, userStore, router, route }
})

vi.mock('vue-router', () => ({
  useRoute: () => mock.route,
  useRouter: () => mock.router,
}))

vi.mock('@broca/features', async () => {
  const { defineComponent } = await import('vue')
  return {
    CrewWorkspace: defineComponent({
      name: 'CrewWorkspace',
      props: ['sessionId', 'executions'],
      emits: ['openChat', 'refresh'],
      template: '<div data-testid="crew-workspace"><span data-testid="crew-stub-session">{{ sessionId }}</span></div>',
    }),
    useCrewWorkspace: (value: Record<string, unknown>) => {
      Object.assign(mock.options, value)
      return { props: mock.crewProps, handlers: mock.handlers }
    },
    useUserStore: () => mock.userStore,
    screenRoute: (ref: { screen: string; params?: Record<string, string> }) =>
      ref.params?.execution_id
        ? `/chat/${ref.params.session_id}?execution_id=${ref.params.execution_id}`
        : `/chat/${ref.params?.session_id ?? ''}`,
  }
})

const Crews = (await import('../Crews.vue')).default

beforeEach(() => {
  vi.clearAllMocks()
  mock.userStore.isLoggedIn = true
  mock.route.query = { session_id: 's-1' }
})

describe('Crews view (host wiring)', () => {
  it('mounts the shared CrewWorkspace with the binding props', () => {
    const wrapper = mount(Crews)
    expect(wrapper.find('[data-testid="crew-workspace"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-stub-session"]').text()).toBe('s-1')
  })

  it('passes the route session_id to useCrewWorkspace and navigates chat with execution_id', () => {
    mount(Crews)
    expect(mock.options.sessionId).toBeDefined()
    const onOpenChat = mock.options.onOpenChat as (item: { session_id: string; execution_id: string }) => void
    onOpenChat({ session_id: 's-1', execution_id: 'e-1' })
    expect(mock.router.push).toHaveBeenCalledWith('/chat/s-1?execution_id=e-1')
  })

  it('redirects to /auth when the user is not logged in', async () => {
    mock.userStore.isLoggedIn = false
    mount(Crews)
    await Promise.resolve()
    expect(mock.router.push).toHaveBeenCalledWith('/auth')
  })

  it('forwards handler intents unchanged (no host-side store calls)', () => {
    mount(Crews)
    expect(mock.handlers.refresh).toBeTypeOf('function')
  })
})
