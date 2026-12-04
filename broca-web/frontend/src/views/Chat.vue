<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AgentConfigDialog,
  AgentQueryDialog,
  AgentSidebar,
  ChatInfoSidebar,
  ChatWorkspace,
  DiffDialog,
  PermissionDialog,
  SessionDrawerScreen,
  clearLastSessionId,
  readLastSessionId,
  resolveSessionLanding,
  type SessionLanding,
  useSessionDeletion,
  writeLastSessionId,
  useAgentStore,
  useChatShell,
  useChatStore,
  useSessionStore,
  usePlatform,
} from '@broca/features'
import type { CreateSessionParams, Session } from '@broca/protocol'
import { toast, UiButton } from '@broca/ui'
import { createLeaveTracker } from '@/platform/pageRefresh'
import { clearTabSessionId, readTabSessionId, writeTabSessionId } from '@/platform/tabSession'

const chatStore = useChatStore()
const agentStore = useAgentStore()
const sessionStore = useSessionStore()
const platform = usePlatform()
const route = useRoute()
const router = useRouter()

const drawerOpen = ref(route.query.drawer === 'sessions')
const currentSession = ref<Session | null>(null)
/** 「一个会话都没有」时打开抽屉要顺带弹出创建弹窗（提示创建会话）。 */
const autoCreateSession = ref(false)

const executionId = computed(() => route.query.execution_id as string | undefined)
const isOrchestrationExecuting = computed(() => chatStore.turnSummaries.some((t) => t.isActive))

/**
 * 聊天屏的绑定层（与 VS Code 共用，对齐 crew 的 `useCrewWorkspace`）。
 *
 * 附件上传 / ASR / 草稿存储 / `@`#`/` 补全 / 发送 / 撤销 / 侧栏 / 各对话框状态
 * 全部由它派生 —— 两端不再各写一份（这份"接线"抄两份出过多次只有一端正确的
 * 偏差）。平台差异只剩两个回调：`onNavigate`（路由 + 抽屉）与 `onPreviewFile`
 * （浏览器打开 vs 宿主打开文件）。
 */
const shell = useChatShell({
  session: currentSession,
  autoScroll: true,
  onNavigate,
  onPreviewFile,
})
/** 需要 `v-model` 的对话框可见性：解构出来才是可写的顶层 ref（Vue 只解包顶层 ref）。 */
const { diffVisible, agentConfigVisible } = shell

const showOrchestrationBanner = computed(
  () => chatStore.isAgentOrchestration && (isOrchestrationExecuting.value || !chatStore.runnerAlive),
)
// ── Session lifecycle ────────────────────────────────────────────────────

/**
 * `id` 显式传入时以它为准：路由切换的瞬间 `chatStore.sessionId` 还是旧值
 * （autoConnectAndSubscribe 是异步的），只看 store 会把 Session Info 留在上一个会话。
 */
async function loadSessionInfo(explicitId?: string): Promise<void> {
  const id = explicitId || chatStore.urlSessionId || chatStore.sessionId
  if (!id) return
  try {
    currentSession.value = await platform.apiClient.call('getSession', { session_id: id })
    chatStore.isAgentOrchestration = currentSession.value.category === 'agent-orchestration'
  } catch {
    /* keep chat usable when session metadata is unavailable */
  }
}

watch(
  () => chatStore.urlSessionId,
  (id) => {
    if (id && id !== chatStore.sessionId) {
      chatStore.autoConnectAndSubscribe(executionId.value)
    }
    // 始终按 URL 里的 session 刷新 Session Info（切换会话时不能停在旧会话上）
    if (id) {
      // 记录「上次访问的会话」：下次直接打开 /chat 时默认回到这里。
      // 标签页级（本 tab 优先）+ 浏览器级（新 tab / 重启后兜底）各记一份。
      writeTabSessionId(id)
      writeLastSessionId(platform, id)
      void loadSessionInfo(id)
    }
  },
  { immediate: true },
)

/**
 * `/chat`（URL 没有 session_id）的默认落点：
 *   上次访问的会话（且仍然存在）→ 会话列表第一个（最新）→ 一个都没有就提示创建。
 *
 * 「上次会话」分两层：本标签页记录（sessionStorage）优先，浏览器级记录兜底。
 * 多标签页各停在不同会话时互不干扰，新标签页也能回到上次的会话。
 *
 * 只有 URL 显式给了会话才跳过；`/` 与旧书签 `/sessions` 现在也 redirect 到 `/chat`，
 * 因此同样走这里。落点用 `router.replace`：默认跳转不该在浏览器历史里留一层，
 * 刷新/分享时 URL 也保持同一个会话。
 */
async function resolveDefaultSession(sessionsReady: Promise<boolean>): Promise<SessionLanding | null> {
  if (chatStore.urlSessionId) return null
  // 会话列表同时服务抽屉与兜底落点：先等它落地，避免「列表还没回来」被误判成没有会话。
  const sessionsLoaded = await sessionsReady
  const landing = await resolveSessionLanding({
    lastSessionId: readTabSessionId() || readLastSessionId(platform),
    firstSessionId: sessionStore.sessions[0]?.session_id ?? '',
    // 记录可能指向已删除的会话：探测一次，失效就清掉两层记录并回退到第一个。
    probeSession: async (id) => {
      try {
        await platform.apiClient.call('getSession', { session_id: id })
        return true
      } catch {
        return false
      }
    },
    clearLastSessionId: (id) => {
      clearTabSessionId()
      if (readLastSessionId(platform) === id) clearLastSessionId(platform)
    },
  })
  if (landing.type === 'session') {
    void router.replace(`/chat/${landing.sessionId}`)
    return landing
  }
  // 列表没拉回来（接口异常）也没有缓存：不要误报「一个会话都没有」，留在空聊天页。
  if (!sessionsLoaded && !sessionStore.sessions.length) return null
  // 确实一个会话都没有：打开会话抽屉并直接弹创建弹窗。
  openDrawer({ create: true })
  return landing
}

watch(executionId, (next, prev) => {
  if (next && next !== prev && chatStore.sessionId) {
    chatStore.executionId = next as string
    chatStore.loadHistory(chatStore.sessionId, false, next)
    chatStore.loadTurnHistory(chatStore.sessionId, false, next)
  }
})

watch(
  () => route.query.drawer,
  (value) => {
    drawerOpen.value = value === 'sessions'
    if (!drawerOpen.value) autoCreateSession.value = false
  },
)

const leaveTracker = createLeaveTracker()
function refreshIfNeeded(): void {
  if (!leaveTracker.onVisible()) return
  const sid = chatStore.sessionId
  if (sid) {
    chatStore.loadHistory(sid, false, chatStore.executionId)
    chatStore.loadTurnHistory(sid, false, chatStore.executionId, true)
  }
}
function onVisibilityChange(): void {
  if (document.hidden) leaveTracker.onHidden()
  else refreshIfNeeded()
}
function onPageShow(): void {
  if (document.visibilityState === 'visible') refreshIfNeeded()
}

onMounted(async () => {
  leaveTracker.reset()
  chatStore.init()
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pageshow', onPageShow)
  if (document.hidden) leaveTracker.onHidden()
  // Review R3.1 (Critical #1): without this the drawer is always empty.
  // 同一次请求也用于「默认落点」判定（上次会话 → 第一个 → 提示创建）。
  const sessionsReady = sessionStore
    .fetchSessions()
    .then(() => true)
    .catch(() => false)
  await resolveDefaultSession(sessionsReady)
  chatStore.autoConnectAndSubscribe(executionId.value)
  void loadSessionInfo()
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pageshow', onPageShow)
  chatStore.cleanup()
})

// ── Permission / Agent-query dialog handlers ─────────────────────────────

/** I16: open a user attachment. Prefer its (S3/local) URL; otherwise fetch via the
 *  files API and open the raw text. Degrades silently when preview is unavailable. */
function onPreviewFile(file: { url?: string; path?: string }): void {
  if (file.url) {
    window.open(file.url, '_blank', 'noopener')
    return
  }
  if (!file.path) return
  void platform.apiClient
    .call('previewFile', { path: file.path })
    .then((res) => {
      // 后端 `FilePreviewResponse` 的字段是 `preview`（`content` 从不存在，
      // 之前读错字段导致点附件永远静默无反应）。
      const payload = (res ?? {}) as { preview?: string | null; message?: string }
      if (typeof payload.preview === 'string') {
        window.open(`data:text/plain;charset=utf-8,${encodeURIComponent(payload.preview)}`, '_blank', 'noopener')
        return
      }
      if (payload.message) toast.warning(payload.message)
    })
    .catch(() => {
      /* preview unavailable for this file */
    })
}

// ── Session drawer ───────────────────────────────────────────────────────

/**
 * 会话管理页是「当前会话之上的浮层」：跳转时保留当前 path（含 /chat/:session_id），
 * 只加 drawer 查询参数，否则打开/关闭抽屉会掉到 `/chat`（丢失当前会话）。
 *
 * 头部其余入口（设置 / 编排 / 文件预览）各自对应一条顶层路由；
 * 文件预览入口跳文件浏览页 `/files`（可继续预览单个文件）。
 */
const SCREEN_ROUTES: Record<string, string> = { settings: '/settings', crew: '/crews', files: '/files' }

function onNavigate(ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }): void {
  if (ref.screen === 'sessionDrawer') {
    openDrawer()
    return
  }
  void router.push(SCREEN_ROUTES[ref.screen] ?? '/chat')
}

/**
 * 打开会话抽屉（保留当前 path，含 `/chat/:session_id`，只加 drawer 查询参数）。
 * `create: true` 时抽屉一打开就弹出创建弹窗——用于「一个会话都没有」时的提示。
 */
function openDrawer(options: { create?: boolean } = {}): void {
  autoCreateSession.value = options.create ?? false
  drawerOpen.value = true
  void router.replace({ path: route.path, query: { ...route.query, drawer: 'sessions' } })
}

function closeDrawer(): void {
  autoCreateSession.value = false
  drawerOpen.value = false
  void router.replace({ path: route.path, query: { ...route.query, drawer: undefined } })
}

/**
 * I03: 「创建」弹窗提交后走共享 slice，真实调用 API（绝不使用占位 id）。
 * 普通会话创建完直接进入聊天；Agent 编排会话留在会话管理页（对齐 main 分支）。
 */
async function createFromDrawer(params: CreateSessionParams): Promise<void> {
  const created = await sessionStore.createSession(params)
  const id = (created as { session_id?: string } | null | undefined)?.session_id
  if (typeof id === 'string' && id && (params?.category ?? 'normal') === 'normal') {
    autoCreateSession.value = false
    drawerOpen.value = false
    void router.push(`/chat/${id}`)
    return
  }
  void sessionStore.fetchSessions()
}

function selectSession(sessionId: string): void {
  closeDrawer()
  void router.push(`/chat/${sessionId}`)
}

/**
 * 双击会话卡片：在**浏览器新标签页**打开该会话。
 *
 * 「新 tab」在 Web 就是浏览器标签页（Web 没有多 tab 容器），所以当前标签页**不跳转**、
 * 仍停在自己的会话上；但抽屉要收起 —— 与 VS Code 端一致（那边新面板抢走焦点后同样
 * 收起抽屉）：留着一个开着的抽屉，用户回来时以为双击没生效。点击是用户手势，
 * `window.open` 不会触发弹窗拦截。
 */
function openSessionInNewTab(sessionId: string): void {
  window.open(router.resolve(`/chat/${sessionId}`).href, '_blank', 'noopener')
  closeDrawer()
}

/** The shared slice only stores the keyword, so re-query with the new filter. */
function searchSessions(keyword: string): void {
  sessionStore.setSearchKeyword(keyword)
  void sessionStore.fetchSessions(undefined, true)
}

/**
 * 删除会话的后续动作（离开旧 URL / 重算落点 / 清旧会话状态）由 `@broca/features`
 * 的共享实现负责，这里只提供 Web 平台差异：路由、两层「上次会话」记录、抽屉显隐。
 */
const { removeSession } = useSessionDeletion({
  sessions: sessionStore,
  currentSessionId: () => chatStore.urlSessionId || chatStore.sessionId,
  lastSessionId: () => readTabSessionId() || readLastSessionId(platform),
  clearLastSessionId: (id) => {
    if (readTabSessionId() === id) clearTabSessionId()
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
  leaveCurrent: async () => {
    await router.replace('/chat')
  },
  landOnSession: (id) => {
    drawerOpen.value = false
    autoCreateSession.value = false
    void router.replace(`/chat/${id}`)
  },
  onNoLanding: async ({ sessionsLoaded }) => {
    await chatStore.cleanupSession()
    chatStore.sessionId = ''
    currentSession.value = null
    // 拉取失败且无缓存时不误报「一个会话都没有」，只把已删会话从视图上清掉。
    if (sessionsLoaded) openDrawer({ create: true })
  },
})
</script>

<template>
  <div class="broca-web-chat h-[100dvh] flex flex-col overflow-hidden">
    <!-- 所有 props/事件都来自共享绑定层 `useChatShell`（与 VS Code 同一份） -->
    <ChatWorkspace v-bind="shell.props" v-on="shell.handlers">
      <template #banner>
        <div v-if="showOrchestrationBanner" class="broca-web-chat__banner" role="status">
          <UiButton size="small" type="primary" @click="router.push('/crews')">返回编排管理</UiButton>
        </div>
      </template>
      <template #left>
        <AgentSidebar
          :agents="agentStore.agents"
          :visible-ids="agentStore.visibleAgentIds"
          :current-agent-id="agentStore.currentAgentId"
          :mobile="shell.isMobile"
          @toggle="agentStore.toggleAgentVisibility"
          @stop="(id) => chatStore.sendAbort(id)"
          @close="shell.handlers.toggleLeftSidebar()"
          @configure="(agent) => shell.openAgentConfig(agent.agent_id)"
        />
      </template>
      <template #right>
        <ChatInfoSidebar
          :session="currentSession ?? undefined"
          :mobile="shell.isMobile"
          @navigate="(screen) => router.push({ path: `/${screen}`, query: { session_id: chatStore.sessionId } })"
        />
      </template>
      <template #dialogs>
        <!-- 消息搜索弹窗由 `@broca/ext-message-search` 通过 `dialogs` 槽贡献
             （Task 3.5 之后宿主不再内建）。`DiffDialog` 仍是共享组件。 -->
        <DiffDialog
          v-model="diffVisible"
          :session-id="chatStore.sessionId"
          :turn-id="shell.diffTurnId"
          :file-path="shell.diffFilePath"
        />
        <AgentConfigDialog
          :visible="agentConfigVisible"
          :session-id="chatStore.sessionId"
          :agent-id="shell.agentConfigId"
          :agent-name="shell.agentConfigName"
          :workspace="shell.agentConfigWorkspace"
          @update:visible="agentConfigVisible = $event"
          :save-handler="shell.saveAgentConfig"
        />
        <SessionDrawerScreen
          :visible="drawerOpen"
          :sessions="sessionStore.sessions"
          :selected-ids="sessionStore.selectedSessions"
          :keyword="sessionStore.searchKeyword"
          :creating="sessionStore.creating"
          :auto-create="autoCreateSession"
          :mobile="shell.isMobile"
          @close="closeDrawer"
          @update:keyword="searchSessions"
          @create="createFromDrawer"
          @refresh="() => void sessionStore.refresh()"
          @poll="() => void sessionStore.pollRunnerStatuses()"
          @select="selectSession"
          @open-in-new="openSessionInNewTab"
          @remove="removeSession"
        />
        <!-- C04: tool permission / agent-query dialogs.（应答走共享绑定层） -->
        <PermissionDialog
          :visible="chatStore.permissionDialog.visible"
          :message="chatStore.permissionDialog.message"
          :request-id="chatStore.permissionDialog.requestId"
          :sender-id="chatStore.permissionDialog.senderId"
          :request-type="chatStore.permissionDialog.requestType"
          :mobile="shell.isMobile"
          @update:visible="
            (v) => {
              chatStore.permissionDialog.visible = v
            }
          "
          @respond="shell.respondPermission"
        />
        <AgentQueryDialog
          :visible="chatStore.agentQueryDialog.visible"
          :question="chatStore.agentQueryDialog.question"
          :options="chatStore.agentQueryDialog.options"
          :request-id="chatStore.agentQueryDialog.requestId"
          :mobile="shell.isMobile"
          @update:visible="
            (v) => {
              chatStore.agentQueryDialog.visible = v
            }
          "
          @answer="shell.respondUserAnswer"
        />
      </template>
    </ChatWorkspace>
  </div>
</template>

<style scoped>
.broca-web-chat {
  background: var(--broca-color-bg);
}
.broca-web-chat__banner {
  display: flex;
  justify-content: center;
  padding: var(--broca-space-2);
  color: var(--broca-color-fg-muted);
}
@supports (padding: max(0px)) {
  .broca-web-chat {
    padding-left: max(0px, env(safe-area-inset-left));
    padding-right: max(0px, env(safe-area-inset-right));
    padding-bottom: max(0px, env(safe-area-inset-bottom));
  }
}
</style>
