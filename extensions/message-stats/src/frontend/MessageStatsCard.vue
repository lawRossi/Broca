<script setup lang="ts">
/**
 * 消息统计卡片 —— 从 `packages/features/src/components/session/ChatInfoSidebar.vue` 的
 * 「Message Statistics」面板**整体迁入**（模板 / 样式 / 取数与轮询一模一样）。
 *
 * 样式不回退的关键：核心侧那套 `.broca-chat-info__*` 是 **scoped** 样式，作用域挂在
 * `ChatInfoSidebar` 的 `data-v-*` 上，扩展组件的元素天然匹配不到。所以这里用独立前缀
 * `broca-msg-stats` **复刻同值样式**（颜色/间距/字号逐条对齐，全部走 `--broca-*` token，
 * 三个主题自动跟随）。改任一侧都要同步另一侧 —— 与 `@broca/ext-message-search` 的
 * `SearchEntryButton` 是同一个约定。
 *
 * 数据来源：`platform.http.get('/session/{id}/stats')` —— 走**端口**而不是协议表 op。
 * 这个端点完全归本扩展所有，为它往共享协议表里加 `getSessionStats` 是上一轮的结构债
 * （一条扩展私有接口要改 7 处）。`platform.http` 由宿主代为执行（Bearer 只在宿主侧），
 * 两端语义只有一份实现；`silent: true` 让「HTTP 2xx + 业务码≠200」不弹 toast，
 * 与迁移前 `catch {}` 的静默语义一致。裸 `fetch` 会被 `pnpm verify:arch` 拦下。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { SessionStats } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import { POLL_INTERVAL_MS, statCount } from './statsModel'

defineOptions({ name: 'MessageStatsCard' })

const props = withDefaults(
  defineProps<{
    /** 当前会话 id（宿主经 `right` 槽的 scope 传入；空值 = 不取数）。 */
    sessionId?: string
    /** 会话 runner 是否在跑；只有活着才轮询（迁移前 `chat?.runnerAlive` 的同一条件）。 */
    runnerAlive?: boolean
    /** 宿主侧「刷新」计数器：递增一次就重拉一次（原 `refreshAll()` 里的 `fetchStats()`）。 */
    refreshTick?: number
  }>(),
  { sessionId: '', runnerAlive: false, refreshTick: 0 },
)

/**
 * 平台端口从注入取：与迁移前一致，取不到（未 provide 的极端宿主/单测）不抛错，
 * 只是永远显示 0 —— 统计卡片不该成为整个侧栏的故障点。
 */
let platform: ReturnType<typeof usePlatform> | null = null
try {
  platform = usePlatform()
} catch {
  platform = null
}

const stats = ref<SessionStats | null>(null)
const loading = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null

const userMessages = computed(() =>
  statCount(stats.value?.messages_by_type, 'MessageType.USER_MESSAGE', 'USER_MESSAGE'),
)
const assistantMessages = computed(() =>
  statCount(stats.value?.messages_by_type, 'MessageType.AGENT_RESPONSE', 'AGENT_RESPONSE'),
)
const toolCalls = computed(() => statCount(stats.value?.messages_by_type, 'MessageType.TOOL_CALL', 'TOOL_CALL'))
const toolErrors = computed(() => stats.value?.tool_call_errors ?? 0)

async function fetchStats(): Promise<void> {
  const id = props.sessionId
  const http = platform?.http
  if (!id || !http) return
  loading.value = true
  try {
    stats.value = await http.get<SessionStats>(`/session/${id}/stats`, { silent: true })
  } catch {
    /* 静默：统计失败不影响聊天（迁移前的行为，保留旧值而不是清空） */
  } finally {
    loading.value = false
  }
}

function startPolling(): void {
  stopPolling()
  pollTimer = setInterval(() => {
    if (props.runnerAlive) void fetchStats()
  }, POLL_INTERVAL_MS)
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

// 切换会话 → 重新取数（迁移前 `watch(effectiveSessionId, …, { immediate: true })`）。
watch(
  () => props.sessionId,
  (id, prev) => {
    if (id && id !== prev) void fetchStats()
  },
)

// 宿主「刷新」按钮 → 与 Session Info / Runner Status 同步刷新。
watch(
  () => props.refreshTick,
  () => {
    void fetchStats()
  },
)

onMounted(() => {
  if (props.sessionId) void fetchStats()
  startPolling()
})
onUnmounted(stopPolling)
</script>

<template>
  <section class="broca-msg-stats" data-testid="message-stats-card">
    <div class="broca-msg-stats__title" data-testid="panel-title-message-stats"><span>Message Statistics</span></div>
    <div class="broca-msg-stats__body">
      <div class="broca-msg-stats__row">
        <span class="broca-msg-stats__label">User Messages</span>
        <span class="broca-msg-stats__value" data-testid="stat-user-messages">{{ userMessages }}</span>
      </div>
      <div class="broca-msg-stats__row">
        <span class="broca-msg-stats__label">Assistant Responses</span>
        <span class="broca-msg-stats__value" data-testid="stat-assistant-messages">{{ assistantMessages }}</span>
      </div>
      <div class="broca-msg-stats__row">
        <span class="broca-msg-stats__label">Tool Calls</span>
        <span class="broca-msg-stats__value" data-testid="stat-tool-calls">{{ toolCalls }}</span>
      </div>
      <div class="broca-msg-stats__row">
        <span class="broca-msg-stats__label">Tool Call Errors</span>
        <span class="broca-msg-stats__value" :class="{ 'is-error': toolErrors > 0 }" data-testid="stat-tool-errors">{{
          toolErrors
        }}</span>
      </div>
      <div v-if="loading" class="broca-msg-stats__loading" data-testid="stat-loading">
        <span class="broca-msg-stats__spinner" aria-hidden="true" />
        <span>刷新中...</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 以下取值与 `packages/features/src/components/session/ChatInfoSidebar.vue` 的
 * `.broca-chat-info__panel` / `__panel-title` / `__panel-body` / `__stat` / `__label` /
 * `__value` / `__stat-loading` / `__spinner` **逐条同值**。改一侧必须改另一侧，否则
 * 「统计卡片和上面两张卡片看起来不是一套」。 */
.broca-msg-stats {
  background: var(--broca-color-surface, #fff);
  border: 1px solid var(--broca-color-border, #e0e0e0);
  border-radius: 6px;
  overflow: hidden;
}
.broca-msg-stats__title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--broca-color-fg, #1f2937);
  border-bottom: 1px solid var(--broca-color-border, #e0e0e0);
  background: var(--broca-color-surface-raised, #f5f7fa);
}
.broca-msg-stats__body {
  padding: 8px 10px;
}
.broca-msg-stats__row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  font-size: 12px;
}
.broca-msg-stats__label {
  flex: 1;
  color: var(--broca-color-fg-muted, #6b7280);
}
/* 原 `.broca-chat-info__value.mono` 的两个类合并：颜色/字重来自 `__value`，
 * 等宽字体与省略号来自 `.mono`。 */
.broca-msg-stats__value {
  color: var(--broca-color-fg, #1f2937);
  font-weight: 500;
  font-family: var(--broca-font-mono, ui-monospace, monospace);
  font-size: 11px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-msg-stats__value.is-error {
  color: var(--broca-color-danger, #ef4444);
  font-weight: 700;
}
.broca-msg-stats__loading {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  font-size: 11px;
  color: var(--broca-color-fg-muted, #6b7280);
}
.broca-msg-stats__spinner {
  width: 10px;
  height: 10px;
  border: 2px solid var(--broca-color-border, #e0e0e0);
  border-top-color: var(--broca-color-fg-muted, #6b7280);
  border-radius: 50%;
  animation: broca-msg-stats-spin 0.6s linear infinite;
}
@keyframes broca-msg-stats-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
