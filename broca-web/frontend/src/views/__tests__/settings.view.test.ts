/* eslint-disable vue/one-component-per-file -- 受控替身：一个文件里需要多个极简 stub */
/**
 * Web 设置页宿主回归。
 *
 * 页面本体是共享的 `SettingsWorkspace` + `useSettingsWorkspace`，宿主只做三件事：
 * 登录守卫、把 `chat` 的显示模式/sessionId 交给绑定层、把 `navigate` 翻译成路由。
 *
 * 回归背景：设置页的接线原先是三处宿主各写一份（Web `Settings.vue`、VS Code
 * `App.vue` 面板内设置屏、VS Code `ConfigApp.vue`），「客户端」保存与配置拉取
 * 三处各不相同。这里把「参数来源」「事件转发」「平台差异只经回调注入」钉住，
 * 防止绑定层被绕过。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const mock = vi.hoisted(() => {
  const workspaceProps = {
    general: { language: 'zh-CN' },
    llm: { provider: 'openai' },
    toolPermission: { mode: 'auto' },
    mcp: { servers: [] },
    displayMode: 'concise',
    serverUrl: '',
    wsUrl: '',
    saving: true,
  }
  const workspaceHandlers = { save: vi.fn(), navigate: vi.fn() }
  const binding = {
    store: {},
    workspaceProps,
    workspaceHandlers,
    refresh: vi.fn(() => Promise.resolve()),
    savePanel: vi.fn(),
    setDisplayMode: vi.fn(() => Promise.resolve()),
  }
  const options: Record<string, unknown> = {}
  const chatStore = {
    displayMode: 'detail',
    sessionId: 's-1',
    setDisplayMode: vi.fn(() => Promise.resolve()),
  }
  const userStore = { isLoggedIn: true }
  const router = { push: vi.fn(() => Promise.resolve()), replace: vi.fn(() => Promise.resolve()) }
  const route = { query: {} as Record<string, string | undefined> }
  return { workspaceProps, workspaceHandlers, binding, options, chatStore, userStore, router, route }
})

vi.mock('vue-router', () => ({
  useRoute: () => mock.route,
  useRouter: () => mock.router,
}))

vi.mock('@broca/features', async () => {
  const { defineComponent, h } = await import('vue')
  const SettingsWorkspace = defineComponent({
    name: 'SettingsWorkspace',
    props: {
      general: { type: Object, default: () => ({}) },
      llm: { type: Object, default: () => ({}) },
      toolPermission: { type: Object, default: () => ({}) },
      mcp: { type: Object, default: () => ({}) },
      displayMode: { type: String, default: '' },
      serverUrl: { type: String, default: '' },
      wsUrl: { type: String, default: '' },
      saving: { type: Boolean, default: false },
    },
    emits: ['save', 'navigate'],
    setup(props, { emit }) {
      return () =>
        h('div', { 'data-testid': 'settings-workspace' }, [
          h('span', { 'data-testid': 'settings-mode' }, String(props.displayMode)),
          h('span', { 'data-testid': 'settings-saving' }, String(props.saving)),
          h('button', { 'data-testid': 'settings-save-llm', onClick: () => emit('save', 'llm', { provider: 'x' }) }),
          h('button', { 'data-testid': 'settings-back', onClick: () => emit('navigate', { screen: 'chat' }) }),
        ])
    },
  })
  return {
    SettingsWorkspace,
    useSettingsWorkspace: (options: Record<string, unknown>) => {
      Object.assign(mock.options, options)
      return mock.binding
    },
    useChatStore: () => mock.chatStore,
    useUserStore: () => mock.userStore,
  }
})

const Settings = (await import('../Settings.vue')).default

type Options = {
  displayMode: () => string
  sessionId: () => string
  canEnter: () => boolean
  onDisplayModeChange: (mode: string) => Promise<void> | void
  onNavigate: (ref: { screen: string }) => void
}

const options = () => mock.options as unknown as Options

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of Object.keys(mock.options)) delete mock.options[key]
  mock.userStore.isLoggedIn = true
  mock.chatStore.sessionId = 's-1'
  mock.chatStore.displayMode = 'detail'
})

describe('Settings view (host wiring)', () => {
  it('把 chat 的显示模式与会话 id 交给绑定层（显示模式的权威状态在 chat store）', () => {
    mount(Settings)
    expect(options().displayMode()).toBe('detail')
    expect(options().sessionId()).toBe('s-1')

    mock.chatStore.sessionId = ''
    mock.chatStore.displayMode = 'concise'
    expect(options().sessionId()).toBe('')
    expect(options().displayMode()).toBe('concise')
  })

  it('虚拟屏幕的 props/handlers 全部来自绑定层', async () => {
    const wrapper = mount(Settings)
    expect(wrapper.find('[data-testid="settings-mode"]').text()).toBe('concise')
    expect(wrapper.find('[data-testid="settings-saving"]').text()).toBe('true')

    await wrapper.find('[data-testid="settings-save-llm"]').trigger('click')
    expect(mock.workspaceHandlers.save).toHaveBeenCalledWith('llm', { provider: 'x' })

    await wrapper.find('[data-testid="settings-back"]').trigger('click')
    expect(mock.workspaceHandlers.navigate).toHaveBeenCalledWith({ screen: 'chat' })
  })

  it('未登录时 canEnter 返回 false 并跳 /auth（不去拉需要鉴权的配置）', () => {
    mock.userStore.isLoggedIn = false
    mount(Settings)

    expect(options().canEnter()).toBe(false)
    expect(mock.router.push).toHaveBeenCalledWith('/auth')
  })

  it('已登录时直接放行且不跳转', () => {
    mount(Settings)
    expect(options().canEnter()).toBe(true)
    expect(mock.router.push).not.toHaveBeenCalled()
  })

  it('显示模式保存走 chat store（设置页不再直接写 settings store）', async () => {
    mount(Settings)
    await options().onDisplayModeChange('concise')
    expect(mock.chatStore.setDisplayMode).toHaveBeenCalledWith('concise')
  })

  it('navigate 意图翻译成路由：回聊天 / 其它屏留在设置', () => {
    mount(Settings)
    options().onNavigate({ screen: 'chat' })
    expect(mock.router.push).toHaveBeenCalledWith('/chat')

    options().onNavigate({ screen: 'settings' })
    expect(mock.router.push).toHaveBeenLastCalledWith('/settings')
  })
})
