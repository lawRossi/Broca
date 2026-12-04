/**
 * Web 视图层回归（Review R3.1 — 关闭 Phase 4 Critical #1/#2/#6 与 Phase 5 Medium #1）。
 *
 * 这些用例挂在真实的 `views/Chat.vue` 上，只把 `@broca/features` 的 store / 屏幕组件
 * 换成受控替身。此前 Web 端 259 个用例全在 `platform/__tests__`，视图层 0 覆盖，
 * 因此「抽屉恒空 / 创建回落伪 ID / 搜索不可达 / 未传 mobile」四类缺陷全部逃逸。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const mock = vi.hoisted(() => {
  const chatStore = {
    sessionId: 's-1',
    urlSessionId: 's-1',
    isMobile: false,
    input: '',
    connecting: false,
    displayMode: 'detail',
    turnSummaries: [] as Array<{ isActive: boolean }>,
    isAgentOrchestration: false,
    runnerAlive: true,
    executionId: '',
    filteredMessages: [] as Array<Record<string, unknown>>,
    permissionDialog: {
      visible: false,
      requestId: undefined,
      senderId: undefined,
      message: '',
      requestType: 'general',
      turnId: undefined,
    },
    agentQueryDialog: {
      visible: false,
      requestId: undefined,
      senderId: undefined,
      question: '',
      options: [] as Array<{ name: string; description: string }>,
      turnId: undefined,
    },
    init: vi.fn(),
    cleanup: vi.fn(),
    // 删除当前会话且没有可用落点时，宿主会清掉旧会话的订阅/消息。
    cleanupSession: vi.fn(() => Promise.resolve()),
    autoConnectAndSubscribe: vi.fn(),
    loadHistory: vi.fn(),
    loadTurnHistory: vi.fn(),
    sendUserMessage: vi.fn(),
    sendAbort: vi.fn(),
    toggleDisplayMode: vi.fn(),
    respondPermission: vi.fn(() => Promise.resolve()),
    respondUserAnswer: vi.fn(() => Promise.resolve()),
    // Chat.vue 的 shell.handlers 会把这些动作转给 store；替身必须声明同名成员，
    // 否则 `chatStore.undoTurn?.()` 在类型层就是「不存在的属性」。
    undoMessage: vi.fn(),
    undoTurn: vi.fn(),
    loadMore: vi.fn(),
    redo: vi.fn(),
  }
  const selected: string[] = []
  const sessionStore = {
    sessions: [] as Array<Record<string, unknown>>,
    searchKeyword: '',
    selectedSessions: selected,
    createForm: { description: '', workspace: '', category: 'normal' },
    fetchSessions: vi.fn(() => Promise.resolve()),
    /** 用户动作触发的重拉（启停/删除后）；生产实现内部走 fetchSessions。 */
    refresh: vi.fn(() => Promise.resolve()),
    /** 抽屉轮询：静默重拉 runner 状态。 */
    pollRunnerStatuses: vi.fn(() => Promise.resolve()),
    createSession: vi.fn(() => Promise.resolve({ session_id: 'new-1' })),
    deleteSession: vi.fn(async (id: string) => {
      void id
      return true
    }),
    setSearchKeyword: vi.fn((value: string) => {
      sessionStore.searchKeyword = value
    }),
  }
  const agentStore = { agents: [] as Array<Record<string, unknown>> }
  const platform: {
    apiClient: { call: ReturnType<typeof vi.fn> }
    hostBridge?: Record<string, unknown>
    storage?: Record<string, unknown>
  } = {
    apiClient: {
      call: vi.fn((op: string, params?: Record<string, unknown>) => {
        // 默认响应：会话存在且是普通会话（个别用例覆盖为 404 模拟已删除会话）
        void op
        void params
        return Promise.resolve({ session_id: 's-1', category: 'normal' })
      }),
    },
  }
  const router = {
    push: vi.fn(() => Promise.resolve()),
    replace: vi.fn(() => Promise.resolve()),
    // 「双击会话 → 新标签页」用 `router.resolve(path).href` 拼绝对地址
    resolve: vi.fn((path: string) => ({ href: path })),
  }
  const route = { path: '/chat', query: {} as Record<string, string | undefined> }
  // 「上次会话」存取的受控替身（纯函数规则由 stores/sessionLanding.test.ts 覆盖）。
  const landing = { lastSessionId: '' }
  /** 经宿主 action 通道转发出去的 message action（替身记录）。 */
  const forwarded: string[] = []
  return { chatStore, sessionStore, agentStore, platform, router, route, landing, forwarded }
})

vi.mock('vue-router', () => ({
  useRoute: () => mock.route,
  useRouter: () => mock.router,
}))

vi.mock('@broca/features', async () => {
  const { defineComponent, ref } = await import('vue')
  // 删除会话的落点流程是全端共享实现，视图用例直接用真实 composable，
  // 否则「视图接没接上」的回归会变成替身自说自话。
  const actual = await vi.importActual<typeof import('@broca/features')>('@broca/features')
  const shell = (name: string, testid: string) =>
    defineComponent({
      name,
      template: `<div data-testid="${testid}"><slot /><slot name="banner" /><slot name="left" /><slot name="right" /><slot name="dialogs" /></div>`,
    })
  return {
    ChatWorkspace: defineComponent({
      name: 'ChatWorkspace',
      // 与共享屏幕的 props 契约一致（`v-bind="shell.props"` 传的就是这些键）。
      props: [
        'messages',
        'turns',
        'agents',
        'session',
        'displayMode',
        'mobile',
        'busy',
        'connected',
        'connecting',
        'input',
        'loading',
        'runnerAlive',
        'targetAgent',
        'hasMore',
        'loadingMore',
        'showRedo',
        'autoScroll',
        'sessionId',
        'currentAgentId',
        'isOrchestration',
        'showLeftSidebar',
        'showRightSidebar',
        'flush',
        'createSession',
        'navigation',
        'attachmentAdapter',
        'asr',
        'completionSources',
        'draftStorage',
        'draftKey',
      ],
      emits: ['navigate', 'send', 'sendWithFiles', 'stop', 'update:input', 'toggleDisplayMode', 'action', 'openDiff'],
      template: `<div data-testid="chat-workspace"><button data-testid="open-search" @click="$emit('action', {}, 'search')">🔍</button><slot name="banner" /><slot name="left" /><slot name="right" /><slot name="dialogs" /></div>`,
    }),
    AgentSidebar: shell('AgentSidebar', 'agent-sidebar'),
    ChatInfoSidebar: defineComponent({
      name: 'ChatInfoSidebar',
      props: ['session', 'mobile'],
      template: `<div data-testid="chat-info"><slot name="actions" /><slot /></div>`,
    }),
    AgentConfigDialog: shell('AgentConfigDialog', 'agent-config'),
    DiffDialog: defineComponent({
      name: 'DiffDialog',
      props: ['modelValue', 'sessionId', 'turnId', 'filePath'],
      template: `<div data-testid="diff-dialog" :data-visible="String(modelValue)" :data-file="filePath" />`,
    }),
    SessionDrawerScreen: defineComponent({
      name: 'SessionDrawerScreen',
      props: ['visible', 'sessions', 'selectedIds', 'keyword', 'mobile', 'creating', 'autoCreate'],
      emits: ['close', 'update:keyword', 'create', 'select', 'openInNew', 'remove', 'navigate', 'refresh', 'poll'],
      template: `<div data-testid="session-drawer-screen" :data-visible="String(visible)" />`,
    }),
    PermissionDialog: defineComponent({
      name: 'PermissionDialog',
      props: ['visible', 'message', 'requestId', 'senderId', 'requestType'],
      template: `<div data-testid="permission-dialog" :data-visible="String(visible)" />`,
    }),
    AgentQueryDialog: defineComponent({
      name: 'AgentQueryDialog',
      props: ['visible', 'question', 'options', 'requestId'],
      template: `<div data-testid="agent-query-dialog" :data-visible="String(visible)" />`,
    }),
    useChatStore: () => mock.chatStore,
    useSessionDeletion: actual.useSessionDeletion,
    resolveSessionLanding: actual.resolveSessionLanding,
    useSessionStore: () => mock.sessionStore,
    useAgentStore: () => mock.agentStore,
    usePlatform: () => mock.platform,
    useChatCompletionSources: () => [],
    /**
     * 聊天屏绑定层的替身。
     *
     * 真实实现在 `packages/features/src/screens/useChatShell.ts`，由 features project 的
     * `useChatShell.test.ts`（真实 store + 内存 platform）覆盖行为。这里只做**同样的派生**
     * 供视图层断言"端口/开关有没有真的接到屏幕 props 上"——视图用例关心的正是这条链路。
     */
    useChatShell: (
      options: {
        onNavigate?: (ref: { screen: string }) => void
        onPreviewFile?: (file: Record<string, unknown>) => void
        autoScroll?: boolean
        flush?: boolean
      } = {},
    ) => {
      const chatStore = mock.chatStore
      const platform = mock.platform as Record<string, any>
      const diffVisible = ref(false)
      const diffTurnId = ref('')
      const diffFilePath = ref('')
      const agentConfigId = ref('')
      const agentConfigVisible = ref(false)
      const agentConfigName = ref('')

      const attachmentAdapter = platform.hostBridge
        ? {
            async upload(file: File) {
              const result = await platform.hostBridge.uploadFile({ content: file, name: file.name })
              return {
                name: file.name,
                url: result.url ?? '',
                path: result.path,
                size: result.size ?? file.size,
                type: result.type || file.type,
                sha256: result.sha256,
                storage_key: result.storageKey,
                local_path: result.localPath,
              }
            },
          }
        : undefined

      function sendWithFiles(payload: { text: string; files: readonly Record<string, any>[] }) {
        const text = payload.text.trim()
        if (text === '/redo') {
          platform.realtime?.emit?.('redo', { receiverId: 'a-1', subscription: chatStore.sessionId })
          return
        }
        const files = payload.files.length
          ? payload.files.map((file) => ({
              name: file.name,
              url: file.url,
              path: file.path,
              size: file.size,
              type: file.type,
              storage_key: file.storage_key,
              local_path: file.local_path,
              sha256: file.sha256,
            }))
          : undefined
        void chatStore.sendUserMessage(text, undefined, files)
      }

      return {
        props: {
          get messages() {
            return chatStore.filteredMessages
          },
          get agents() {
            return mock.agentStore.agents
          },
          get session() {
            return mock.sessionStore.sessions[0]
          },
          displayMode: 'detail',
          get mobile() {
            return chatStore.isMobile
          },
          get busy() {
            return chatStore.connecting
          },
          get connected() {
            return false
          },
          get connecting() {
            return chatStore.connecting
          },
          get input() {
            return chatStore.input
          },
          loading: false,
          get runnerAlive() {
            return chatStore.runnerAlive
          },
          targetAgent: '',
          hasMore: false,
          loadingMore: false,
          showRedo: false,
          autoScroll: options.autoScroll ?? true,
          get sessionId() {
            return chatStore.sessionId
          },
          currentAgentId: '',
          get isOrchestration() {
            return chatStore.isAgentOrchestration
          },
          showLeftSidebar: true,
          showRightSidebar: true,
          flush: options.flush ?? false,
          attachmentAdapter,
          asr: platform.hostBridge?.asr,
          completionSources: [],
          draftStorage: platform.storage,
          get draftKey() {
            return chatStore.sessionId || 'default'
          },
        },
        handlers: {
          navigate: (ref_: { screen: string }) => options.onNavigate?.(ref_),
          sendWithFiles,
          stop: () => void chatStore.sendAbort(),
          'update:input': (value: string) => {
            chatStore.input = value
          },
          toggleDisplayMode: () => void chatStore.toggleDisplayMode?.(),
          // 宿主绑定层不再为任何 action 保留兜底行为：全部转发给扩展。
          action: (_message: unknown, action: string) => {
            mock.forwarded.push(action)
          },
          undo: (message: unknown) => void chatStore.undoMessage?.(message),
          undoTurn: (turn: unknown) => void chatStore.undoTurn?.(turn),
          openDiff: (turnId: string, filePath: string) => {
            diffTurnId.value = turnId
            diffFilePath.value = filePath
            diffVisible.value = true
          },
          previewFile: (file: Record<string, unknown>) => options.onPreviewFile?.(file),
          loadMore: () => void chatStore.loadMore?.(),
          redo: () => void chatStore.redo?.(),
          toggleLeftSidebar: () => {},
          toggleRightSidebar: () => {},
        },
        diffVisible,
        get diffTurnId() {
          return diffTurnId.value
        },
        get diffFilePath() {
          return diffFilePath.value
        },
        agentConfigVisible,
        get agentConfigId() {
          return agentConfigId.value
        },
        get agentConfigName() {
          return agentConfigName.value
        },
        get agentConfigWorkspace() {
          return ''
        },
        openAgentConfig: (agentId: string) => {
          agentConfigId.value = agentId
          agentConfigVisible.value = true
        },
        closeAgentConfig: () => {
          agentConfigVisible.value = false
        },
        saveAgentConfig: vi.fn(() => Promise.resolve()),
        respondPermission: vi.fn(),
        respondUserAnswer: vi.fn(),
        get targetAgentName() {
          return ''
        },
        get isMobile() {
          return chatStore.isMobile
        },
        attachmentAdapter,
        // Phase 3：语音端口不再经绑定层透传（麦克风由 voice-input 扩展的
        // `AudioInput` token 提供），这里只留附件与草稿。
        draftStorage: platform.storage,
        completionSources: [],
      }
    },
    // 默认落点：与 stores/sessionLanding.ts 的真实语义保持一致（同样的三条规则）。
    readLastSessionId: () => mock.landing.lastSessionId,
    writeLastSessionId: (_ctx: unknown, sessionId: string) => {
      mock.landing.lastSessionId = sessionId
    },
    clearLastSessionId: () => {
      mock.landing.lastSessionId = ''
    },
    decideSessionLanding: (input: { lastSessionId?: string; lastSessionValid?: boolean; firstSessionId?: string }) => {
      const last = (input.lastSessionId ?? '').trim()
      if (last && (input.lastSessionValid ?? true)) return { type: 'session', sessionId: last }
      const first = (input.firstSessionId ?? '').trim()
      return first ? { type: 'session', sessionId: first } : { type: 'create' }
    },
  }
})

const ChatView = (await import('@/views/Chat.vue')).default

function resetAll(): void {
  mock.chatStore.isMobile = false
  mock.chatStore.sessionId = 's-1'
  mock.chatStore.urlSessionId = 's-1'
  mock.chatStore.turnSummaries = []
  mock.chatStore.isAgentOrchestration = false
  mock.chatStore.runnerAlive = true
  mock.sessionStore.sessions = [
    { session_id: 's-1', description: '分析任务', workspace: '/tmp/ws', created_at: '2025-01-01' },
  ]
  mock.sessionStore.searchKeyword = ''
  mock.sessionStore.selectedSessions = []
  mock.sessionStore.fetchSessions.mockClear()
  mock.sessionStore.createSession.mockClear()
  mock.sessionStore.deleteSession.mockClear()
  mock.sessionStore.setSearchKeyword.mockClear()
  mock.chatStore.cleanupSession.mockClear()
  mock.platform.apiClient.call.mockClear()
  mock.platform.apiClient.call.mockImplementation(() => Promise.resolve({ session_id: 's-1', category: 'normal' }))
  // 默认无宿主桥（多数用例不需要），个别用例按需注入 asr/uploadFile。
  delete mock.platform.hostBridge
  delete mock.platform.storage
  mock.chatStore.sendUserMessage.mockClear()
  mock.router.push.mockClear()
  mock.router.replace.mockClear()
  mock.route.path = '/chat'
  mock.route.query = { drawer: 'sessions' }
  mock.landing.lastSessionId = ''
  window.localStorage.clear()
  window.sessionStorage.clear()
}

function mountChat() {
  return mount(ChatView, { attachTo: document.body })
}

beforeEach(() => {
  resetAll()
})

describe('Web Chat 视图接线（R3.1）', () => {
  it('AC1 挂载时拉取会话列表，抽屉拿到非空 sessions（回归：此前从未调用 fetchSessions）', async () => {
    const wrapper = mountChat()
    await nextTick()
    expect(mock.sessionStore.fetchSessions).toHaveBeenCalledTimes(1)
    const drawer = wrapper.findComponent({ name: 'SessionDrawerScreen' })
    expect(drawer.props('visible')).toBe(true)
    expect(drawer.props('sessions')).toHaveLength(1)
    expect(drawer.props('keyword')).toBe('')
    wrapper.unmount()
  })

  it('AC1 创建会话走真实 slice（「创建」弹窗提交 → createSession → 进入新会话）', async () => {
    const wrapper = mountChat()
    await nextTick()
    // header 的「新建会话」已移除：不再向 ChatWorkspace 传 createSession
    const workspace = wrapper.findComponent({ name: 'ChatWorkspace' })
    expect(workspace.props('createSession')).toBeUndefined()

    // 弹窗提交的参数原样交给 store（不再由抽屉自己拼 category）
    wrapper
      .findComponent({ name: 'SessionDrawerScreen' })
      .vm.$emit('create', { category: 'normal', description: '新会话', workspace: '/tmp/ws' })
    await flushPromises()
    expect(mock.sessionStore.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'normal', description: '新会话', workspace: '/tmp/ws' }),
    )
    expect(mock.router.push).toHaveBeenCalledWith('/chat/new-1')
    wrapper.unmount()
  })

  it('AC1 创建 Agent 编排会话后留在会话管理页并刷新列表', async () => {
    const wrapper = mountChat()
    await nextTick()
    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('create', { category: 'agent-orchestration' })
    await flushPromises()
    expect(mock.sessionStore.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'agent-orchestration' }),
    )
    expect(mock.router.push).not.toHaveBeenCalledWith('/chat/new-1')
    expect(mock.sessionStore.fetchSessions).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('Session Info 以 URL 里的会话为准（回归：切换会话后停在旧会话）', async () => {
    // 路由已切到 s-2，但 store.sessionId 还是旧值（autoConnectAndSubscribe 是异步的）
    mock.chatStore.urlSessionId = 's-2'
    mock.chatStore.sessionId = 's-1-stale'
    mountChat()
    await flushPromises()
    expect(mock.platform.apiClient.call).toHaveBeenCalledWith('getSession', { session_id: 's-2' })
  })

  it('AC1 抽屉的删除 / 关键字 / 选择三条事件驱动真实 store 与路由', async () => {
    const wrapper = mountChat()
    await nextTick()
    const drawer = wrapper.findComponent({ name: 'SessionDrawerScreen' })

    drawer.vm.$emit('remove', 's-2')
    expect(mock.sessionStore.deleteSession).toHaveBeenCalledWith('s-2')

    drawer.vm.$emit('update:keyword', '日报')
    expect(mock.sessionStore.setSearchKeyword).toHaveBeenCalledWith('日报')
    expect(mock.sessionStore.fetchSessions).toHaveBeenCalledTimes(2) // 挂载一次 + 关键字变更一次

    drawer.vm.$emit('select', 's-9')
    await nextTick()
    expect(mock.router.push).toHaveBeenCalledWith('/chat/s-9')
    wrapper.unmount()
  })

  it('双击会话卡片：新浏览器标签页打开，当前标签页不跳转但收起抽屉', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    mock.router.replace.mockClear()
    const wrapper = mountChat()
    await nextTick()

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('openInNew', 's-9')
    await nextTick()

    expect(open).toHaveBeenCalledWith('/chat/s-9', '_blank', 'noopener')
    // 当前视图不动：「新 tab」是浏览器标签页，不是当前标签页内的跳转
    expect(mock.router.push).not.toHaveBeenCalled()
    // 回归：VS Code 端已统一「双击后收起抽屉」，Web 端也必须收起，
    // 否则用户从新标签页回来时看到抽屉还开着（像是双击没生效）。
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('visible')).toBe(false)
    expect(mock.router.replace).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ drawer: undefined }) }),
    )

    open.mockRestore()
    wrapper.unmount()
  })

  /**
   * 回归：「会话管理页没有 runner 状态轮询」。
   *
   * 轮询节奏在共享抽屉里（`SessionDrawerScreen` 的 `poll`），「怎么拉」在共享 store 里
   * （`sessionStore.pollRunnerStatuses()`：静默 + 吞异常）。宿主只做一行声明式接线，
   * 不再各自写一份 `fetchSessions(undefined, true).catch()`。
   */
  it('抽屉轮询 runner 状态：poll → 共享 store 的静默重拉', async () => {
    const wrapper = mountChat()
    await nextTick()
    mock.sessionStore.pollRunnerStatuses.mockClear()

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('poll')
    await nextTick()

    expect(mock.sessionStore.pollRunnerStatuses).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('输入框双向绑定经绑定层转成 store 写入（@update:input）', async () => {
    const wrapper = mountChat()
    await nextTick()
    wrapper.findComponent({ name: 'ChatWorkspace' }).vm.$emit('update:input', '你好')
    await nextTick()
    expect(mock.chatStore.input).toBe('你好')
    wrapper.unmount()
  })

  it('消息搜索弹窗不再由宿主渲染，header 🔍 只把 action 转发给扩展（Task 3.5）', async () => {
    const wrapper = mountChat()
    await nextTick()
    // 回归锁：宿主视图与共享层都不该再渲染搜索弹窗（已迁往
    // `@broca/ext-message-search`，由它的 `dialogs` 槽贡献）。
    expect(wrapper.find('[data-testid="chat-search-dialog"]').exists()).toBe(false)

    // 入口按钮仍在（内建 header），但点击后只透传 action：弹窗由扩展自己打开。
    const trigger = wrapper.find('[data-testid="open-search"]')
    expect(trigger.exists()).toBe(true)
    mock.forwarded.length = 0
    await trigger.trigger('click')
    await nextTick()
    expect(mock.forwarded).toEqual(['search'])
    // 宿主没有替扩展打开/关闭任何弹窗：它只转发 action。
    expect(wrapper.find('[data-testid="chat-search-dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点击变更文件后打开 diff 弹窗（回归：Web 端此前未接 @open-diff，点击无反应）', async () => {
    const wrapper = mountChat()
    await nextTick()
    const dialog = wrapper.findComponent({ name: 'DiffDialog' })
    expect(dialog.props('modelValue')).toBe(false)

    // TurnCard → MessageList → ChatWorkspace 一路 emit('openDiff', turnId, filePath)
    wrapper.findComponent({ name: 'ChatWorkspace' }).vm.$emit('openDiff', 't-1', 'src/a.ts')
    await nextTick()
    const opened = wrapper.findComponent({ name: 'DiffDialog' })
    expect(opened.props('modelValue')).toBe(true)
    expect(opened.props('filePath')).toBe('src/a.ts')
    expect(opened.props('turnId')).toBe('t-1')
    wrapper.unmount()
  })

  it('AC4 isMobile=true 时 ChatWorkspace 与抽屉都收到 mobile=true（375px 布局切换前提）', async () => {
    mock.chatStore.isMobile = true
    const wrapper = mountChat()
    await nextTick()
    expect(wrapper.findComponent({ name: 'ChatWorkspace' }).props('mobile')).toBe(true)
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('mobile')).toBe(true)
    expect(wrapper.findComponent({ name: 'ChatInfoSidebar' }).props('mobile')).toBe(true)
    wrapper.unmount()
  })

  it('AC4 375px 视口：mobile 布局生效且页面根节点不产生横向溢出（jsdom 无布局引擎，真实布局由 verify:visual:web 的 mobile 基线覆盖）', async () => {
    const original = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    mock.chatStore.isMobile = true
    const wrapper = mountChat()
    await nextTick()
    expect(window.innerWidth).toBe(375)
    // 真实回归断言：窄视口必须切到 mobile 布局（单列 + 全屏抽屉）
    expect(wrapper.findComponent({ name: 'ChatWorkspace' }).props('mobile')).toBe(true)
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('mobile')).toBe(true)
    // smoke：jsdom 无布局，scrollWidth 恒为 0；保留断言以便将来切换真实浏览器环境
    expect(wrapper.element.scrollWidth).toBeLessThanOrEqual(375)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: original })
    wrapper.unmount()
  })

  it('I15/I16 语音与附件适配器真的接到 ChatWorkspace 上（回归：平台桥未接线 → 麦克风与 📎 点了没反应）', async () => {
    mock.platform.hostBridge = {
      asr: { supported: true, start: vi.fn(), stop: vi.fn(), onEvent: vi.fn(() => () => {}) },
      uploadFile: vi.fn(() =>
        Promise.resolve({
          path: 'uploads/shot.png',
          url: 'https://cdn/shot.png',
          sha256: 'sha-x',
          size: 12,
          type: 'image/png',
          storageKey: 'uploads/shot.png',
        }),
      ),
      openFile: vi.fn(),
      viewDiff: vi.fn(),
      selectWorkspace: vi.fn(),
      theme: { get: vi.fn(), subscribe: vi.fn() },
    }
    mock.platform.storage = { get: vi.fn(() => null), set: vi.fn(), remove: vi.fn() }

    const wrapper = mountChat()
    await nextTick()
    const workspace = wrapper.findComponent({ name: 'ChatWorkspace' })

    const asr = workspace.props('asr') as { supported: boolean } | undefined
    expect(asr).toBeDefined()
    expect(asr!.supported).toBe(true)
    expect(workspace.props('draftStorage')).toBe(mock.platform.storage)
    expect(workspace.props('draftKey')).toBe('s-1')

    // 附件走宿主上传桥，且必须带上 media ref 需要的字段（sha256 / storage_key / mime / size）。
    const adapter = workspace.props('attachmentAdapter') as { upload(file: File): Promise<Record<string, unknown>> }
    expect(adapter).toBeDefined()
    const uploaded = await adapter.upload(new File(['x'], 'shot.png', { type: 'image/png' }))
    expect(mock.platform.hostBridge.uploadFile).toHaveBeenCalledWith({ content: expect.any(File), name: 'shot.png' })
    expect(uploaded).toMatchObject({
      name: 'shot.png',
      path: 'uploads/shot.png',
      url: 'https://cdn/shot.png',
      sha256: 'sha-x',
      storage_key: 'uploads/shot.png',
      type: 'image/png',
      size: 12,
    })
    wrapper.unmount()
  })

  it('I04 纯附件/带附件发送把文件透传给 sendUserMessage（含 media ref 字段）', async () => {
    const wrapper = mountChat()
    await nextTick()
    const file = {
      name: 'shot.png',
      url: 'https://cdn/shot.png',
      path: 'uploads/shot.png',
      size: 12,
      type: 'image/png',
      sha256: 'sha-x',
      storage_key: 'uploads/shot.png',
    }
    wrapper.findComponent({ name: 'ChatWorkspace' }).vm.$emit('sendWithFiles', { text: '', files: [file] })
    await flushPromises()

    expect(mock.chatStore.sendUserMessage).toHaveBeenCalledWith('', undefined, [
      expect.objectContaining({
        name: 'shot.png',
        path: 'uploads/shot.png',
        sha256: 'sha-x',
        storage_key: 'uploads/shot.png',
      }),
    ])
    wrapper.unmount()
  })

  it('导航到 /files 走宿主路由（回归：onNavigate 只认 settings/crew）', async () => {
    const wrapper = mountChat()
    await nextTick()
    // 「文件预览」入口本身已由 @broca/ext-file-preview 贡献，宿主只负责路由。
    expect(wrapper.findComponent({ name: 'ChatWorkspace' }).props()).not.toHaveProperty('showFilesEntry')

    wrapper.findComponent({ name: 'ChatWorkspace' }).vm.$emit('navigate', { screen: 'files' })
    await nextTick()
    expect(mock.router.push).toHaveBeenCalledWith('/files')
    wrapper.unmount()
  })

  it('AC4 顶部不再渲染 任务/作业/文件/编排 导航栏（按产品要求移除该栏）', () => {
    const wrapper = mountChat()
    expect(wrapper.find('[data-testid="web-nav"]').exists()).toBe(false)
    for (const key of ['tasks', 'jobs', 'files', 'crews'] as const) {
      expect(wrapper.find(`[data-testid="web-nav-${key}"]`).exists()).toBe(false)
    }
    wrapper.unmount()
  })
})
/**
 * `/chat`（URL 无 session_id）的默认落点：上次会话 → 第一个会话 → 提示创建。
 *
 * 回归背景：此前 `/chat` 停在 MessageList 的「未设置 session_id。请通过 URL 参数传入。」
 * 空页，用户每次都要自己打开会话抽屉挑会话。
 */
describe('Web /chat 默认落点', () => {
  async function mountWithoutSession(): Promise<ReturnType<typeof mountChat>> {
    mock.chatStore.urlSessionId = ''
    mock.chatStore.sessionId = ''
    mock.route.query = {}
    const wrapper = mountChat()
    await flushPromises()
    return wrapper
  }

  it('有上次会话记录且可用 → replace 到 /chat/<上次会话>，并连上它', async () => {
    mock.landing.lastSessionId = 's-last'
    const wrapper = await mountWithoutSession()

    expect(mock.platform.apiClient.call).toHaveBeenCalledWith('getSession', { session_id: 's-last' })
    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-last')
    expect(mock.chatStore.autoConnectAndSubscribe).toHaveBeenCalled()
    // 落点用 replace，不在浏览器历史里多留一层
    expect(mock.router.push).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('没有记录 → 进会话列表第一个（最新），不额外探测', async () => {
    mock.sessionStore.sessions = [
      { session_id: 's-new', description: '最新', workspace: '/tmp/a', created_at: '2025-02-01' },
      { session_id: 's-old', description: '更早', workspace: '/tmp/b', created_at: '2025-01-01' },
    ]
    const wrapper = await mountWithoutSession()

    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-new')
    expect(mock.platform.apiClient.call).not.toHaveBeenCalledWith('getSession', { session_id: 's-new' })
    wrapper.unmount()
  })

  it('上次会话已被删除（探测失败）→ 清掉记录并回退到列表第一个', async () => {
    mock.landing.lastSessionId = 's-gone'
    mock.platform.apiClient.call.mockImplementation((op: string, params?: Record<string, unknown>) =>
      op === 'getSession' && params?.session_id === 's-gone'
        ? Promise.reject(new Error('Session not found'))
        : Promise.resolve({ session_id: String(params?.session_id ?? 's-1'), category: 'normal' }),
    )
    const wrapper = await mountWithoutSession()

    expect(mock.landing.lastSessionId).toBe('')
    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-1')
    wrapper.unmount()
  })

  it('一个会话都没有 → 打开会话抽屉并直接弹创建弹窗（提示创建 session）', async () => {
    mock.sessionStore.sessions = []
    const wrapper = await mountWithoutSession()

    expect(mock.router.replace).toHaveBeenCalledWith({ path: '/chat', query: { drawer: 'sessions' } })
    const drawer = wrapper.findComponent({ name: 'SessionDrawerScreen' })
    expect(drawer.props('visible')).toBe(true)
    expect(drawer.props('autoCreate')).toBe(true)
    wrapper.unmount()
  })

  it('URL 显式给了 session_id → 不做落点跳转（分享/刷新链接保持原样）', async () => {
    mock.landing.lastSessionId = 's-last'
    const wrapper = mountChat()
    await flushPromises()

    expect(mock.router.replace).not.toHaveBeenCalledWith('/chat/s-last')
    expect(mock.router.replace).not.toHaveBeenCalledWith({ path: '/chat', query: { drawer: 'sessions' } })
    wrapper.unmount()
  })

  it('多标签页不互相干扰：本标签页记录优先于浏览器级记录', async () => {
    // 另一个标签页刚跳到 s-other，把浏览器级记录覆盖掉了；本标签页停在 s-mine。
    mock.landing.lastSessionId = 's-other'
    window.sessionStorage.setItem('broca_tab_session_id', 's-mine')
    const wrapper = await mountWithoutSession()

    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-mine')
    expect(mock.platform.apiClient.call).toHaveBeenCalledWith('getSession', { session_id: 's-mine' })
    wrapper.unmount()
  })

  it('新标签页没有本标签页记录 → 用浏览器级「上次会话」兜底', async () => {
    mock.landing.lastSessionId = 's-browser'
    expect(window.sessionStorage.getItem('broca_tab_session_id')).toBeNull()
    const wrapper = await mountWithoutSession()

    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-browser')
    wrapper.unmount()
  })

  it('本标签页记录已失效 → 两层记录都清掉并回退到列表第一个', async () => {
    window.sessionStorage.setItem('broca_tab_session_id', 's-gone')
    mock.landing.lastSessionId = 's-gone'
    mock.platform.apiClient.call.mockImplementation((op: string, params?: Record<string, unknown>) =>
      op === 'getSession' && params?.session_id === 's-gone'
        ? Promise.reject(new Error('Session not found'))
        : Promise.resolve({ session_id: String(params?.session_id ?? 's-1'), category: 'normal' }),
    )
    const wrapper = await mountWithoutSession()

    expect(window.sessionStorage.getItem('broca_tab_session_id')).toBeNull()
    expect(mock.landing.lastSessionId).toBe('')
    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-1')
    wrapper.unmount()
  })

  it('会话列表拉取失败且无缓存 → 不误报「没有会话」，也不弹创建弹窗', async () => {
    mock.sessionStore.sessions = []
    mock.sessionStore.fetchSessions.mockImplementationOnce(() => Promise.reject(new Error('offline')))
    const wrapper = await mountWithoutSession()

    expect(mock.router.replace).not.toHaveBeenCalledWith({ path: '/chat', query: { drawer: 'sessions' } })
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('autoCreate')).toBe(false)
    wrapper.unmount()
  })

  it('进入会话时记录「上次会话」，删除该会话后清掉记录', async () => {
    const wrapper = mountChat()
    await nextTick()
    // 挂载即在会话里（URL 带 session_id）→ 标签页级 + 浏览器级记录都写下来
    expect(mock.landing.lastSessionId).toBe('s-1')
    expect(window.sessionStorage.getItem('broca_tab_session_id')).toBe('s-1')

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('remove', 's-1')
    await flushPromises()
    expect(mock.landing.lastSessionId).toBe('')
    expect(window.sessionStorage.getItem('broca_tab_session_id')).toBeNull()
    wrapper.unmount()
  })

  /** 共享 slice 删除成功后会先从本地列表移除该行；替身照做，才能测到「下一个落点」。 */
  function mockDeleteRemovesRow(): void {
    mock.sessionStore.deleteSession.mockImplementation((id: string) => {
      mock.sessionStore.sessions = mock.sessionStore.sessions.filter((row) => row.session_id !== id)
      return Promise.resolve(true)
    })
  }

  it('删除当前会话 → 离开旧 URL 并跳到剩余会话，抽屉收起（回归：页面停在已删会话）', async () => {
    mock.sessionStore.sessions = [
      { session_id: 's-1', description: '当前', created_at: '2025-02-02' },
      { session_id: 's-2', description: '下一个', created_at: '2025-02-01' },
    ]
    mock.sessionStore.searchKeyword = '日报'
    mockDeleteRemovesRow()
    const wrapper = mountChat()
    await flushPromises()
    mock.router.replace.mockClear()

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('remove', 's-1')
    await flushPromises()

    expect(mock.sessionStore.deleteSession).toHaveBeenCalledWith('s-1')
    expect(mock.sessionStore.setSearchKeyword).toHaveBeenCalledWith('')
    expect(mock.router.replace).toHaveBeenCalledWith('/chat') // 先离开已删会话的 URL
    expect(mock.router.replace).toHaveBeenCalledWith('/chat/s-2') // 再落到可用会话
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('visible')).toBe(false)
    expect(mock.chatStore.cleanupSession).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('删除最后一个会话 → 清掉旧会话状态并停在 /chat 弹创建框（URL 不留已删会话）', async () => {
    mockDeleteRemovesRow()
    const wrapper = mountChat()
    await flushPromises()
    mock.router.replace.mockClear()

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('remove', 's-1')
    await flushPromises()

    expect(mock.chatStore.cleanupSession).toHaveBeenCalled()
    expect(mock.chatStore.sessionId).toBe('')
    expect(mock.router.replace).toHaveBeenCalledWith({ path: '/chat', query: { drawer: 'sessions' } })
    const drawer = wrapper.findComponent({ name: 'SessionDrawerScreen' })
    expect(drawer.props('visible')).toBe(true)
    expect(drawer.props('autoCreate')).toBe(true)
    wrapper.unmount()
  })

  it('删除的不是当前会话 → 保持当前聊天页不变', async () => {
    mock.sessionStore.sessions = [
      { session_id: 's-1', description: '当前', created_at: '2025-02-02' },
      { session_id: 's-2', description: '别的会话', created_at: '2025-02-01' },
    ]
    mockDeleteRemovesRow()
    const wrapper = mountChat()
    await flushPromises()
    mock.router.replace.mockClear()

    wrapper.findComponent({ name: 'SessionDrawerScreen' }).vm.$emit('remove', 's-2')
    await flushPromises()

    expect(mock.sessionStore.deleteSession).toHaveBeenCalledWith('s-2')
    expect(mock.router.replace).not.toHaveBeenCalled()
    expect(mock.chatStore.cleanupSession).not.toHaveBeenCalled()
    expect(wrapper.findComponent({ name: 'SessionDrawerScreen' }).props('visible')).toBe(true)
    wrapper.unmount()
  })
})
