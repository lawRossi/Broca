<script setup lang="ts">
/**
 * Task 4.2 — thin VS Code chat shell.
 * All domain state and UI come from @broca/features; only host actions
 * (diff/editor/undo/crew panel) are injected through slots and events.
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { UiButton, UiConfirmHost, UiToastHost } from '@broca/ui'
import type { CreateSessionParams, Message } from '@broca/protocol'
import {
  AgentConfigDialog,
  AgentQueryDialog,
  AgentSidebar,
  BrocaNavigationKey,
  ChatInfoSidebar,
  ChatWorkspace,
  CreateTaskDialog,
  DiffDialog,
  ExtensionOutlet,
  JobDetailScreen,
  JobListScreen,
  PermissionDialog,
  SessionDrawerScreen,
  SettingsWorkspace,
  TaskDetailScreen,
  TaskListScreen,
  clearLastSessionId,
  readLastSessionId,
  resetNavigationHooks,
  createExtensionSettingsState,
  setNavigationHooks,
  useAgentStore,
  useChatShell,
  useChatStore,
  useExtensionHostOrNull,
  useJobWorkspace,
  usePlatform,
  useSessionDeletion,
  useSessionStore,
  useSettingsWorkspace,
  useTaskWorkspace,
  type NavigationPort,
} from '@broca/features'
import { saveConnectionConfig } from './platform/localConfig'
import { getMessenger } from './platform/messenger'
import { getInitialData } from './platform/vscodeApi'
import { isWebviewScreen } from './platform/navigation'
import type { WebviewScreen } from './platform/navigation'
import { useCurrentSession } from './shell/activeSession'
import { goToShellScreen } from './shell/navTargets'
import { isChatMounted, isSessionDrawerOpen } from './shell/screenLayout'

const platform = usePlatform()
const chat = useChatStore()
const agents = useAgentStore()
const sessions = useSessionStore()
const navigation = inject<NavigationPort | null>(BrocaNavigationKey, null)

const initial = getInitialData()
const activeSessionId = ref(initial?.sessionId ?? '')
/**
 * 「刷新页面」后宿主回填的输入框草稿（见 `refreshPage`）。
 *
 * 在 setup 里（挂载之前）就写回 store：面板重建后的第一帧输入框就带着内容，
 * 不会先闪一下空输入框。`chat.input` 是共享 `ChatInput` 的 `model-value` 源，
 * 这里不碰别的状态。
 */
if (initial?.draft) chat.input = initial.draft
/**
 * 创建会话弹窗的工作目录默认值。
 *
 * VS Code 的「打开的项目」就是用户此时所在的文件夹，创建会话时九成就是它：
 * 宿主在 `init-data` 里注入 `workspacePath`，这里原样交给共享弹窗预填
 * （Web 端没有这个概念，不传 → 输入框为空 + 只给历史建议）。
 */
const defaultWorkspace = (initial?.workspacePath ?? '').trim()
// 会话管理抽屉「只看当前项目」：范围 = 当前打开的项目，且**默认开启**。
// 过滤在服务端做（`getSessions` 的 `workspace` 参数），所以状态放在 store 里，
// 抽屉只负责显示与上抛。Web 端没有 workspace 概念，永远不会调到这里。
sessions.setWorkspaceScope(defaultWorkspace)
/**
 * 切换「当前会话」并上行通知宿主。
 *
 * 宿主需要知道用户在看哪个会话：它据此把「上次打开的会话」写进 globalState
 * （点 activity bar 图标时默认回到这里），并同步面板标题。抽屉里切会话只改
 * webview 本地状态，因此必须显式上行一次。
 */
function setActiveSession(sessionId: string): void {
  const next = sessionId.trim()
  if (!next || next === activeSessionId.value) return
  activeSessionId.value = next
  void getMessenger().call('sessionChanged', { sessionId: next })
}

setNavigationHooks({
  sessionId: () => activeSessionId.value,
  navigate: (path) => {
    const matched = /[?&]session_id=([^&]+)/.exec(path)
    if (matched) setActiveSession(decodeURIComponent(matched[1]))
  },
  viewportWidth: () => window.innerWidth,
  onResize: (handler) => {
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  },
})

/**
 * 当前屏幕（`WebviewScreen`）。
 *
 * 用 `isWebviewScreen` 收窄而不是裸断言：导航端口的 `screen` 是 `string`
 * （协议层不知道这个 webview 能渲染哪些屏），未知值退化成 `chat`，同时让
 * `isChatMounted` / `isSessionDrawerOpen` 拿到的是枚举类型而不是 `string`
 * （`*.vue` 此前不在 webview 的 tsc 里，这两处类型错误一直没被检查到）。
 */
const screen = computed<WebviewScreen>(() => {
  const current = navigation?.current.screen ?? 'chat'
  return isWebviewScreen(current) ? current : 'chat'
})
/**
 * 会话管理抽屉是「聊天页之上的一层」（对齐 Web 的 `/chat/:id?drawer=sessions`）。
 *
 * 两个派生量都只从 `screen` 推导，避免出现「抽屉关了但屏幕还停在 sessionDrawer」
 * 这类中间态（那会让聊天页整块空白）：
 *   - `chatMounted`：抽屉打开时 chat **保持挂载**（内容/滚动/草稿都在）；
 *   - `drawerVisible`：屏幕是 `sessionDrawer` 即抽屉可见。
 */
const chatMounted = computed(() => isChatMounted(screen.value))
const drawerVisible = computed(() => isSessionDrawerOpen(screen.value))
/**
 * 删除当前会话且一个会话都不剩时，抽屉直接弹「创建会话」。
 * 抽屉一关就复位，避免下次打开还挂着上次的创建弹窗。
 */
const drawerAutoCreate = ref(false)
watch(drawerVisible, (visible) => {
  if (!visible) drawerAutoCreate.value = false
})
/**
 * 空状态面板（宿主 `openEmptyChat()` 开的那个，`init-data.sessionId === ''`）。
 *
 * 只看 `activeSessionId`：它只来自 `init-data`（外加抽屉里切会话时的显式上行），
 * 不会被后面任何异步流程（拉历史 / runner 轮询）改写，所以「空串」稳定地等于
 * 「这个面板还没有会话」。正常会话面板恒为 false → 不新增任何槽内容。
 *
 * 注意「删掉当前工作区最后一个会话」也走这里，但**不**在本地把 `activeSessionId` 清空：
 * 那样面板仍挂在已删会话的键上（🔄 / runner 轮询 / socket 清理都按会话 id 走）。正确做法
 * 是上行 `sessionChanged { sessionId: '' }`，由宿主换成真正的空状态面板并销毁本面板，
 * 于是新面板的 `init-data.sessionId` 天然是空串（见 `useSessionDeletion` 的 `onNoLanding`）。
 */
const noSession = computed(() => !activeSessionId.value)
/** 当前打开项目的目录名（兼容 Windows 的 `\` 与末尾分隔符），用于空状态页文案。 */
const workspaceName = computed(() => {
  const trimmed = defaultWorkspace.replace(/[\\/]+$/, '')
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
})
/** 空状态页主文案：有项目时点名项目，没打开文件夹时说明「一个都没有」。 */
const noSessionTitle = computed(() =>
  workspaceName.value ? `当前工作区（${workspaceName.value}）还没有会话` : '还没有任何会话',
)
/**
 * 空状态页的「创建会话」：复用抽屉的 `auto-create`。
 *
 * 抽屉打开后 `SessionDrawer` 会立刻弹出共享的创建弹窗，提交时走 `createFromDrawer`
 * → `selectSession` → `sessionChanged` 上行 → 宿主 `planSessionSwitch('', id)`
 * 在原列换面板并关掉空面板。所以这里不需要新写一套创建逻辑，「只留一个 tab」
 * 由既有的「面板 ↔ 会话 1:1」不变量保证。
 */
function openCreateFromEmptyState(): void {
  drawerAutoCreate.value = true
  goToShellScreen(navigation, 'sessionDrawer', { source: 'chat' })
}
/**
 * 当前会话的元数据（标题 / workspace）。
 *
 * 不能只从列表里找：列表可能被「只看当前项目」筛过，也可能只是第 1 页 —— 找不到就
 * 单独 `getSession` 取一次（详见 `shell/activeSession.ts`）。
 */
const currentSession = useCurrentSession({
  sessions: () => sessions.sessions,
  sessionId: () => chat.sessionId,
  loading: () => sessions.loading,
  fetchSession: async (sessionId) => await platform.apiClient.call('getSession', { session_id: sessionId }),
})
/**
 * 消息统计不再是宿主 props：卡片由 `@broca/ext-message-stats` 贡献到右侧栏 `right` 槽，
 * 自己经 `platform.http` 打 `/session/{id}/stats` 取数（两端同一份实现），这里只保留会话元数据。
 */
/**
 * 聊天屏的绑定层（与 Web 共用，对齐 crew 的 `useCrewWorkspace`）。
 *
 * 附件上传 / ASR / 草稿存储 / `@`#`/` 补全 / 发送 / 撤销 / 侧栏 / 各对话框状态
 * 全部由它派生 —— 此前两端各写一份，出过「漏传 asr/attachmentAdapter/draftStorage」
 * 与「连接状态没接上导致输入框永远显示停止」这类只有一端正确的偏差。
 * 平台差异只剩 `onNavigate`（shell 屏幕）与 `onPreviewFile`（宿主打开文件）。
 */
const shell = useChatShell({
  session: currentSession,
  flush: true,
  // 会话没记 workspace 时（老数据 / 手动填的会话），配置弹窗回退到 VS Code 当前打开的
  // 文件夹 —— 否则 `{folder}/.broca/tools.py` 与 `.agents/skills` 里的自定义能力看不见。
  fallbackWorkspace: defaultWorkspace,
  // 整个 `NavigationRef` 原样交给导航端口：只取 `screen` 会丢掉 `params`
  // （共享屏幕的「切换会话」会带 `{ source, session_id }`）。
  onNavigate: (ref) => {
    navigation?.navigate(ref)
  },
  onPreviewFile: (file) => {
    if (file.path) {
      void platform.hostBridge?.openFile(file.path)
      return
    }
    if (file.url) void platform.hostBridge?.openFile(file.url)
  },
})
/** 需要 `v-model` 的对话框可见性：解构出来才是可写的顶层 ref（Vue 只解包顶层 ref）。 */
const { diffVisible, agentConfigVisible } = shell

/**
 * 设置屏的绑定层（与 Web `views/Settings.vue`、独立设置面板 `ConfigApp.vue` 共用）。
 *
 * 面板/字段映射/保存分支全在 `useSettingsWorkspace` 里；这里只注入平台差异：
 *   - `active`：面板长驻，切进设置屏时补拉一次配置（此前只在面板启动时拉过一次，
 *     在别处改过配置后回来看到的是旧值）；
 *   - `displayMode` / `onDisplayModeChange`：显示模式的权威状态在 chat store
 *     （它决定拉「明细消息」还是「精简 turn」），设置页只做代理；
 *   - `onClientPreferences`：连接地址写进扩展的 `broca.*` 设置。
 */
/**
 * Task 5.2 — 扩展启停。
 *
 * webview 没有 runtime loader（没有 HTTP 源可 `fetch` 内置扩展目录），但「开关」这条
 * 路径与 Web 完全一致：列表来自 `GET /api/extensions`（`passthrough` op 直接转 HTTP），
 * 状态来自扩展宿主的 `states`。逻辑本身在 `createExtensionSettingsState`（共享实现），
 * 这一层只负责「成功无需提示（`restartRequired` 恒 false，保留防御分支）/ 失败后 toast」。
 */
const extensionHost = useExtensionHostOrNull()
const extensionSettings = extensionHost ? createExtensionSettingsState({ host: extensionHost, platform }) : null
const togglingExtensions = ref(false)

async function toggleExtension(extensionId: string, enabled: boolean): Promise<void> {
  if (!extensionSettings) return
  togglingExtensions.value = true
  try {
    const result = await extensionSettings.setEnabled(extensionId, enabled)
    // 防御分支：单进程新后端的 `restartRequired` 恒为 false（运行期装卸已生效），
    // 只有老后端或多 worker 部署才会走到这里 —— 那时才提醒需要在重启后生效。
    if (
      result?.restartRequired &&
      extensionSettings.summaries.value.find((row) => row.id === extensionId)?.has_backend
    ) {
      platform.feedback.info('后端扩展路由变更需重启服务生效')
    }
  } catch (error) {
    platform.feedback.error(`切换扩展失败：${error instanceof Error && error.message ? error.message : String(error)}`)
  } finally {
    togglingExtensions.value = false
  }
}

const settingsWorkspace = useSettingsWorkspace({
  active: () => screen.value === 'settings',
  displayMode: () => chat.displayMode,
  sessionId: () => chat.sessionId,
  serverUrl: () => initial?.serverUrl ?? '',
  wsUrl: () => initial?.wsUrl ?? '',
  onDisplayModeChange: (mode) => chat.setDisplayMode(mode),
  onClientPreferences: async (prefs) => {
    if (prefs.serverUrl === undefined && prefs.wsUrl === undefined) return
    try {
      await saveConnectionConfig({ serverUrl: prefs.serverUrl ?? '', wsUrl: prefs.wsUrl ?? '' })
    } catch (error) {
      // 文案由宿主给（写 IDE 配置失败 ≠ 显示模式保存失败），本层负责「失败不报成功」。
      throw new Error(`连接地址保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },
  onNavigate: () => {
    navigation?.back()
  },
  extensions: () => extensionSettings?.rows.value ?? [],
  extensionsBusy: () => togglingExtensions.value,
  onToggleExtension: (id, enabled) => {
    void toggleExtension(id, enabled)
  },
  onReloadExtensions: () => {
    // 没有 loader：重新对齐后端真源即可（外部扩展在 webview 里不存在）。
    void extensionSettings?.syncFromBackend()
  },
})

/** 面板长驻，切进设置屏时对齐一次扩展状态（与 `active` 补拉配置同因）。 */
watch(screen, (value) => {
  if (value === 'settings') void extensionSettings?.syncFromBackend()
})

onMounted(() => {
  chat.init()
  if (activeSessionId.value) void chat.autoConnectAndSubscribe(initial?.executionId)
  void sessions.fetchSessions()
})

onBeforeUnmount(() => {
  chat.cleanup()
  resetNavigationHooks()
})

function goBack(): void {
  navigation?.back()
}

/** 关闭会话抽屉：屏幕回退一层（`drawerVisible` 由屏幕推导，不能本地置 false）。 */
function closeDrawer(): void {
  navigation?.back()
}

/**
 * 抽屉切换「只看当前项目」：写回 store（决定下一拍请求带不带 `workspace`）并立刻重拉
 * —— 筛选是服务端做的，不重拉的话列表还是旧范围的结果。
 */
function setWorkspaceFilter(value: boolean): void {
  sessions.setFilterByWorkspace(value)
  void sessions.refresh()
}

async function selectSession(sessionId: string): Promise<void> {
  setActiveSession(sessionId)
  goBack()
  // 不在这里 `chat.autoConnectAndSubscribe()`：宿主收到 `sessionChanged` 后会在同一列
  // **新开该会话的面板并关掉本面板**（面板 ↔ 会话 1:1，见 extension/sessionSwitch.ts），
  // 新面板会用新会话 id 完整初始化（socket / 历史 / workspace）。在这里重连只会对着
  // 即将销毁的旧面板白跑一遍（还会把旧会话的历史拉回来）。
}

/**
 * 双击会话卡片：在**当前编辑器的同一列新开一个 tab**承载该会话（不分屏）。
 *
 * 与 `selectSession` 的区别只在宿主动作，所以这里不改 `activeSessionId`（本面板仍然
 * 属于当前会话，新 tab 用目标会话 id 自己完整初始化，也不会被 `sessionChanged` 换掉）。
 *
 * 但抽屉必须收起：新 tab 一开就抢走焦点，用户已经离开抽屉；若本面板的抽屉留着，
 * 关掉新 tab / 切回本 tab 时看到的是「抽屉还开着」，像是双击没生效（回归：
 * 「双击打开新 session，管理页抽屉没收起来」）。紧随宿主动作收起抽屉，本面板回到
 * 自己的会话聊天页。Web 端不同：新标签页在后台打开、当前标签页仍是抽屉，可继续挑。
 *
 * 注意：真正让「抽屉关不掉」的根因**不在**这一行 —— 打开抽屉时端口曾被两条接线
 * 路径各调一次（`navigate` 事件 + 注入端口），历史栈里留下两份 `sessionDrawer`，
 * 于是这里的单次 `back()` 只弹掉重复项。修复见
 * `platform/navigation.ts` 的 `navigate()` 幂等（回归测试：
 * `platform/navigation.test.ts`）。改动这里之前先确认那次 `back()` 真的能退屏。
 */
function openSessionInNewPanel(sessionId: string): void {
  const next = sessionId.trim()
  if (!next) return
  void getMessenger().call('openChat', { sessionId: next, newPanel: true })
  closeDrawer()
}

/**
 * 「创建」弹窗提交：走共享 slice 真实创建会话。普通会话直接切到新会话，
 * Agent 编排会话留在会话管理页（对齐 main 分支 web 的创建行为）。
 */
async function createFromDrawer(params: CreateSessionParams): Promise<void> {
  const created = await sessions.createSession(params)
  const id =
    created && typeof created === 'object' && 'session_id' in created
      ? String((created as { session_id: string }).session_id)
      : ''
  if (id && (params.category ?? 'normal') === 'normal') await selectSession(id)
  else await sessions.fetchSessions()
}

/**
 * 删除会话的落点流程与 Web 共用同一份 composable（`useSessionDeletion`）。
 * VS Code 的面板与会话 1:1：落到别的会话就是 `selectSession`（宿主换面板）；
 * 当前工作区一个会话都不剩时，请宿主把本面板换成**空状态面板**（见 `onNoLanding`）。
 */
const { removeSession } = useSessionDeletion({
  sessions,
  currentSessionId: () => activeSessionId.value || chat.sessionId,
  lastSessionId: () => readLastSessionId(platform),
  clearLastSessionId: (id) => {
    if (readLastSessionId(platform) === id) clearLastSessionId(platform)
  },
  probeSession: async (id) => {
    try {
      await platform.apiClient.call('getSession', { session_id: id })
      return true
    } catch {
      return false
    }
  },
  resetFilters: () => {
    // 落点只在**当前工作区**内选（与宿主 `activation.ts` 的「默认进哪个会话」规则一致）。
    // 以前这里把「只看当前项目」关掉，列表就变成了全库：删掉本工作区最后一个会话后
    // 落点会挑到别的项目的会话上，面板看起来像「自己换了个陌生会话」而不是进空状态页。
    // 没打开文件夹时（`defaultWorkspace` 为空）才回退到全库范围。
    sessions.setSearchKeyword('')
    sessions.setFilterByWorkspace(Boolean(defaultWorkspace))
  },
  landOnSession: (id) => selectSession(id),
  onNoLanding: async ({ sessionsLoaded }) => {
    await chat.cleanupSession()
    chat.sessionId = ''
    // 拉列表失败时列表可能只是个空快照，不能据此断言「当前工作区没有会话」。
    if (!sessionsLoaded) return
    // 当前工作区一个会话都不剩 → 请宿主把本面板换成**真正的空状态面板**
    // （同列 `openEmptyChat()` + 关掉这个挂着已删会话的面板）。只清本地状态是不够的：
    // 面板仍属于已删会话，输入框/左右侧栏照旧渲染，顶栏 🔄 也会拿着已删 id 去
    // `openChat()` 报「打开聊天失败」。空 id 正是宿主的 `NO_SESSION_PANEL_KEY`，
    // `planSessionSwitch` 据此走「换成空面板」分支。
    void getMessenger().call('sessionChanged', { sessionId: '' })
  },
})

const taskCreateOpen = ref(false)

/**
 * 任务 / Job 屏的绑定层（与 Web 同一份 `useTaskWorkspace` / `useJobWorkspace`）。
 *
 * 宿主只提供「屏幕参数从哪来」（`navigation.current.params`）和「离开详情去哪」
 * （`goBack()`）；筛选后重拉、会话筛选、进屏刷新都在 composable 里 —— 此前这里
 * 少了「筛选变化 → 重新请求」的 watch，状态筛选点了列表不动，侧栏入口也不带
 * `session_id`，与 Web 端行为不一致。
 */
const taskWorkspace = useTaskWorkspace({
  params: () => navigation?.current.params ?? {},
  active: () => screen.value === 'tasks' || screen.value === 'taskDetail',
  commentAuthor: 'vscode-user',
  onClosed: () => goBack(),
  onDeleted: () => goBack(),
})

const jobWorkspace = useJobWorkspace({
  params: () => navigation?.current.params ?? {},
  active: () => screen.value === 'jobs' || screen.value === 'jobDetail',
  onClosed: () => goBack(),
  onDeleted: () => goBack(),
})

/** Critical#4: the list row emits `open`; load the detail the drawer renders. */
function openTaskDetail(taskId: string): void {
  void taskWorkspace.openTask(taskId)
}

function openJobDetail(jobId: string): void {
  void jobWorkspace.openJob(jobId)
}

async function createTask(payload: { name: string; description: string }): Promise<void> {
  await taskWorkspace.createTask(payload)
  taskCreateOpen.value = false
}

/**
 * 编排管理在 VS Code 是独立面板（`crew.html`，与 Web `/crews` 同一套共享实现），
 * 聊天面板不再内嵌一份 crew 屏幕 —— 避免两处 UI 各自演进（Phase 4.3）。
 */
function openCrewPanel(): void {
  void getMessenger().call('openCrewPanel', { sessionId: chat.sessionId })
}

/**
 * 顶栏右上角「刷新页面」（🔄）：请宿主重建本面板。
 *
 * 走宿主已有通道（`refreshChat` → `handleRefreshChat`）：宿主销毁当前面板并在**同一列**
 * 新开一个，于是 socket 订阅、历史、runner 轮询、权限对话框全部按首屏流程重来 ——
 * 这才是真的「整页刷新」（只重拉消息治不了「实时通道卡住」这类问题）。
 *
 * 面板重建会带走 webview 的本地状态，所以草稿**和当前显示模式**随消息上行：宿主把它们
 * 注入新面板的 `init-data`，本文件顶部再回填到 `chat.input`；显示模式由
 * `platform/storage.ts` 当作 `getState` 快照为空时的读取兜底。
 */
function refreshPage(): void {
  void getMessenger().call('refreshChat', { draft: chat.input, displayMode: chat.displayMode })
}
</script>

<template>
  <div class="broca-vscode-chat">
    <!-- 所有 props/事件都来自共享绑定层 `useChatShell`（与 Web 同一份）。
         `:no-session` 必须写在 `v-bind` **之后**，否则会被 `shell.props` 里的同名键覆盖
         （今天 `shell.props` 没有这个键，但顺序错了就会静默失效）。 -->
    <ChatWorkspace v-if="chatMounted" v-bind="shell.props" v-on="shell.handlers" :no-session="noSession">
      <!-- 空状态页正文（共享屏 `no-session` 槽）：居中提示 + 创建入口。
           槽只在 `noSession` 为真时注册 → 正常会话面板里它压根不进入 `$slots`。 -->
      <template v-if="noSession" #no-session>
        <div class="broca-vscode-no-session" data-testid="no-session-prompt">
          <div class="broca-vscode-no-session__icon" aria-hidden="true">💬</div>
          <p class="broca-vscode-no-session__title">{{ noSessionTitle }}</p>
          <p class="broca-vscode-no-session__hint">创建一个会话开始对话；随时可以从左上角 ☰ 切换。</p>
          <UiButton size="small" type="primary" data-testid="no-session-create" @click="openCreateFromEmptyState"
            >创建会话</UiButton
          >
        </div>
      </template>
      <template #banner>
        <div v-if="chat.isAgentOrchestration" class="vscode-readonly-banner">
          <span>⚡ Agent 编排会话（只读）</span>
          <button type="button" @click="openCrewPanel">查看编排</button>
        </div>
      </template>

      <!-- 右上角宿主工具入口（共享顶栏的 `header-tools` 槽）：目前只有「刷新页面」。
           图标按钮复用共享顶栏的 `broca-chat-workspace__icon-button` 类，
           字号/无边框样式与 ⚙️ 一致（该规则写在 ChatWorkspace 的 scoped CSS 里，
           `:deep` 命中后作用在槽内容上）。 -->
      <template #header-tools>
        <UiButton
          class="broca-chat-workspace__icon-button"
          size="small"
          text
          aria-label="刷新页面"
          title="刷新页面"
          data-testid="reload-page"
          @click="refreshPage"
          >🔄</UiButton
        >
      </template>

      <template #left>
        <AgentSidebar
          :agents="agents.agents"
          :visible-ids="agents.visibleAgentIds"
          :current-agent-id="agents.currentAgentId"
          :mobile="shell.isMobile"
          @toggle="agents.toggleAgentVisibility"
          @stop="(id) => chat.sendAbort(id)"
          @close="shell.handlers.toggleLeftSidebar()"
          @configure="(agent) => shell.openAgentConfig(agent.agent_id)"
        />
      </template>

      <template #right>
        <ChatInfoSidebar
          :session="currentSession ?? undefined"
          :mobile="shell.isMobile"
          @navigate="(target) => goToShellScreen(navigation, target, { session_id: chat.sessionId })"
        />
      </template>

      <template #dialogs>
        <PermissionDialog
          :visible="chat.permissionDialog.visible"
          :message="chat.permissionDialog.message"
          :request-type="chat.permissionDialog.requestType"
          :request-id="chat.permissionDialog.requestId"
          :sender-id="chat.permissionDialog.senderId"
          :mobile="shell.isMobile"
          @update:visible="chat.permissionDialog.visible = $event"
          @respond="shell.respondPermission"
        />
        <AgentQueryDialog
          :visible="chat.agentQueryDialog.visible"
          :question="chat.agentQueryDialog.question"
          :options="chat.agentQueryDialog.options"
          :request-id="chat.agentQueryDialog.requestId"
          :mobile="shell.isMobile"
          @update:visible="chat.agentQueryDialog.visible = $event"
          @answer="shell.respondUserAnswer"
        />
        <!-- 消息搜索弹窗由 `@broca/ext-message-search` 通过 `dialogs` 槽贡献（Task 3.5）。 -->
        <DiffDialog
          v-model="diffVisible"
          :session-id="chat.sessionId"
          :turn-id="shell.diffTurnId"
          :file-path="shell.diffFilePath"
        />
      </template>
    </ChatWorkspace>

    <div v-else-if="screen === 'settings'" class="broca-vscode-pane">
      <SettingsWorkspace
        v-bind="settingsWorkspace.workspaceProps"
        v-on="settingsWorkspace.workspaceHandlers"
      ></SettingsWorkspace>
    </div>

    <div v-if="screen === 'tasks' || screen === 'taskDetail'" class="broca-vscode-pane">
      <TaskListScreen
        v-bind="taskWorkspace.listProps"
        v-on="taskWorkspace.listHandlers"
        @open="openTaskDetail"
        @edit="openTaskDetail"
        @create="taskCreateOpen = true"
      >
        <template #header-actions>
          <UiButton size="small" data-testid="tasks-back" @click="goBack()">← 聊天</UiButton>
        </template>
      </TaskListScreen>
      <TaskDetailScreen
        :visible="screen === 'taskDetail'"
        :detail="taskWorkspace.detailProps.detail"
        :loading="taskWorkspace.detailProps.loading"
        v-on="taskWorkspace.detailHandlers"
        @open-child="openTaskDetail"
      />
    </div>
    <div v-if="screen === 'jobs' || screen === 'jobDetail'" class="broca-vscode-pane">
      <JobListScreen v-bind="jobWorkspace.listProps" v-on="jobWorkspace.listHandlers" @open="openJobDetail">
        <template #header-actions>
          <UiButton size="small" data-testid="jobs-back" @click="goBack()">← 聊天</UiButton>
        </template>
      </JobListScreen>
      <JobDetailScreen
        :visible="screen === 'jobDetail'"
        :detail="jobWorkspace.detailProps.detail"
        :loading="jobWorkspace.detailProps.loading"
        :executing="jobWorkspace.store.isExecuting(jobWorkspace.store.selectedJobId ?? '')"
        v-on="jobWorkspace.detailHandlers"
      />
    </div>
    <CreateTaskDialog v-model:visible="taskCreateOpen" @create="createTask" />

    <!-- 会话管理抽屉：始终挂载（对齐 Web 的 `<SessionDrawerScreen :visible="drawerOpen">`），
         只由 `drawerVisible`（← `screen`）控制显隐，关闭时才有过渡动画。 -->
    <SessionDrawerScreen
      :visible="drawerVisible"
      :sessions="sessions.sessions"
      :selected-ids="sessions.selectedSessions"
      :keyword="sessions.searchKeyword"
      :creating="sessions.creating"
      :default-workspace="defaultWorkspace"
      :filter-by-workspace="sessions.filterByWorkspace"
      :auto-create="drawerAutoCreate"
      @update:keyword="sessions.setSearchKeyword"
      @update:filter-by-workspace="setWorkspaceFilter"
      @create="createFromDrawer"
      @refresh="() => void sessions.refresh()"
      @poll="() => void sessions.pollRunnerStatuses()"
      @select="selectSession"
      @open-in-new="openSessionInNewPanel"
      @remove="removeSession"
      @close="closeDrawer"
    />

    <AgentConfigDialog
      v-if="agentConfigVisible"
      :visible="agentConfigVisible"
      :session-id="chat.sessionId"
      :agent-id="shell.agentConfigId"
      :agent-name="shell.agentConfigName"
      :workspace="shell.agentConfigWorkspace"
      @update:visible="agentConfigVisible = $event"
      :save-handler="shell.saveAgentConfig"
    />

    <!-- Root extension mounts (e.g. the screenshot overlay): above the chat UI, below
         the toast / confirm hosts. Renders nothing when no extension contributes. -->
    <ExtensionOutlet />

    <!-- Shared overlay hosts: toasts (HTTP/feedback errors) and confirm dialogs (undo). -->
    <UiToastHost />
    <UiConfirmHost />
  </div>
</template>

<style>
/* 文档层（html/body/#app 的 margin/padding/底色）见 `shell/documentShell.css`：
 * 必须与 config / crew 两个入口共用同一份，否则各自漂移又会长出「两侧黑边」。 */

/* 宿主容器必须撑满 webview 视口（对齐 Web 版 `h-[100dvh] flex flex-col overflow-hidden`）。
 * 原先只有 `min-height: 100%`：容器高度由内容决定 → 聊天屏拿不到确定高度，
 * `.broca-message-list` 的 `overflow-y: auto` 永远不生效（整页滚动），
 * 结果是输入框被顶到折叠线以外看不见、上拉翻页（scrollTop 触发的 `loadMore`）也打不开。 */
.broca-vscode-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--broca-color-bg);
}
/* 聊天屏自己内部滚动（三栏 + 底部输入框固定），其余屏交给下面的一层滚动容器。
 * 页面留白（padding）必须自己给：Web 端各页由 `.broca-view` 负责 `--broca-space-3`，
 * 而 VS Code 这边以前是「VS Code 注入的 `body { padding: 0 20px }` 顺手给的」——
 * 文档层为了修两侧黑边把 body padding 清零了，这里必须补回来，否则任务/Job/设置页
 * 的标题会贴到面板边缘。 */
.broca-vscode-chat > .broca-chat-workspace {
  flex: 1 1 auto;
  min-height: 0;
}
.broca-vscode-pane {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--broca-space-3);
}
.vscode-readonly-banner {
  display: flex;
  gap: var(--broca-space-2);
  align-items: center;
  padding: var(--broca-space-2);
}
/* 空状态页（共享屏 `no-session` 槽的内容）：在消息区里居中，不用输入框。
 * 全部走 `--broca-*` token —— style-contract / ui-tokens 是 CI 门禁。 */
.broca-vscode-no-session {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-3);
  min-height: 0;
  padding: var(--broca-space-6);
  text-align: center;
}
.broca-vscode-no-session__icon {
  font-size: var(--broca-text-2xl);
  line-height: 1;
}
.broca-vscode-no-session__title {
  margin: 0;
  font-size: var(--broca-text-base);
  font-weight: var(--broca-font-semibold);
  color: var(--broca-color-fg);
}
.broca-vscode-no-session__hint {
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
</style>
