<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Session, SessionStats } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import { useChatStore } from '../../stores/chat'

const props = withDefaults(
  defineProps<{
    session?: Session
    stats?: SessionStats | null
    sessionId?: string
    mobile?: boolean
  }>(),
  { session: undefined, stats: null, sessionId: '', mobile: false },
)

const emit = defineEmits<{
  refresh: []
  /** Navigate to tasks/jobs with session_id (Web router / VS Code command). */
  navigate: [screen: 'tasks' | 'jobs']
}>()

// Optional: the sidebar works standalone (props-only) in unit tests; when a
// PlatformContext / chat store is available it self-fetches stats & runner info.
let platform: ReturnType<typeof usePlatform> | null = null
try {
  platform = usePlatform()
} catch {
  platform = null
}
let chat: ReturnType<typeof useChatStore> | null = null
try {
  chat = useChatStore()
} catch {
  chat = null
}

const stats = ref<SessionStats | null>(props.stats)
const statsLoading = ref(false)
const taskCount = ref(0)
const jobCount = ref(0)
const countsLoading = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null

const effectiveSessionId = computed(() => props.sessionId || props.session?.session_id || chat?.sessionId)
const workspace = computed(() => props.session?.workspace || '')

function num(map: Record<string, number> | undefined, ...keys: string[]): number {
  if (!map) return 0
  for (const key of keys) {
    if (map[key] != null) return map[key]
  }
  return 0
}
const userMessages = computed(() => num(stats.value?.messages_by_type, 'MessageType.USER_MESSAGE', 'USER_MESSAGE'))
const assistantMessages = computed(() =>
  num(stats.value?.messages_by_type, 'MessageType.AGENT_RESPONSE', 'AGENT_RESPONSE'),
)
const toolCalls = computed(() => num(stats.value?.messages_by_type, 'MessageType.TOOL_CALL', 'TOOL_CALL'))
const toolErrors = computed(() => stats.value?.tool_call_errors ?? 0)

async function fetchStats(): Promise<void> {
  const id = effectiveSessionId.value
  const api = platform?.apiClient
  if (!id || !api) return
  statsLoading.value = true
  try {
    stats.value = (await api.call('getSessionStats', { session_id: id })) as SessionStats
  } catch {
    /* silent */
  } finally {
    statsLoading.value = false
  }
}

async function fetchCounts(): Promise<void> {
  const id = effectiveSessionId.value
  const api = platform?.apiClient
  if (!id || !api) return
  countsLoading.value = true
  try {
    const [tasks, jobs] = await Promise.all([
      api.call('getTasks', { session_id: id, limit: 1 }) as Promise<{ total: number }>,
      api.call('getJobs', { session_id: id, limit: 1 }) as Promise<{ total: number }>,
    ])
    taskCount.value = tasks?.total ?? 0
    jobCount.value = jobs?.total ?? 0
  } catch {
    /* silent */
  } finally {
    countsLoading.value = false
  }
}

function fetchRunnerStatus(): void {
  void chat?.fetchRunnerStatus()
}

const runnerInfo = computed(() => chat?.runnerInfo ?? null)
const runnerLoading = computed(() => chat?.runnerLoading ?? false)
const restarting = computed(() => chat?.restartingRunner ?? false)
const stopping = computed(() => chat?.stoppingRunner ?? false)
const actionLoading = computed(() => restarting.value || stopping.value)

const runnerStatusConfig: Record<string, { cls: string; label: string }> = {
  alive: { cls: 'alive', label: '运行中' },
  starting: { cls: 'starting', label: '启动中' },
  shutting_down: { cls: 'starting', label: '停止中' },
  error: { cls: 'error', label: '进程异常' },
  dead: { cls: 'dead', label: '已停止' },
  unknown: { cls: 'dead', label: '状态未知' },
  none: { cls: 'dead', label: '未运行' },
}
const runnerCfg = computed(() => runnerStatusConfig[runnerInfo.value?.status || 'none'] ?? runnerStatusConfig.dead!)

const uptimeText = computed(() => {
  const s = runnerInfo.value?.uptime_seconds
  if (!s || s <= 0) return '-'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}小时${m}分钟` : `${m}分钟`
})
const memoryText = computed(() => {
  const mb = Number((runnerInfo.value?.resource_usage as Record<string, unknown> | undefined)?.memory_rss_mb ?? 0)
  if (!mb) return '-'
  return mb > 1024 ? `${(mb / 1024).toFixed(1)}GB` : `${Math.round(mb)}MB`
})
const cpuText = computed(() => {
  const cpu = (runnerInfo.value?.resource_usage as Record<string, unknown> | undefined)?.cpu_percent
  return cpu == null ? '-' : `${cpu}%`
})

// Copy Session ID / Workspace with lightweight feedback.
const idCopied = ref(false)
const wsCopied = ref(false)
async function copyText(text: string, which: 'id' | 'ws'): Promise<void> {
  if (!text) return
  const flag = which === 'id' ? idCopied : wsCopied
  try {
    await navigator.clipboard?.writeText(text)
    flag.value = true
    setTimeout(() => {
      flag.value = false
    }, 1200)
  } catch {
    /* clipboard unavailable */
  }
}

function refreshAll(): void {
  fetchStats()
  fetchCounts()
  fetchRunnerStatus()
  emit('refresh')
}

function startPolling(): void {
  stopPolling()
  pollTimer = setInterval(() => {
    if (chat?.runnerAlive) {
      fetchStats()
      fetchCounts()
    }
  }, 10000)
}
function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

watch(
  effectiveSessionId,
  (id, prev) => {
    if (id && id !== prev) {
      fetchStats()
      fetchCounts()
      fetchRunnerStatus()
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (effectiveSessionId.value) {
    fetchStats()
    fetchCounts()
    fetchRunnerStatus()
  }
  startPolling()
})
onUnmounted(stopPolling)
</script>

<template>
  <aside class="broca-chat-info" data-testid="chat-info-sidebar">
    <div class="broca-chat-info__content">
      <!-- Session Info -->
      <section class="broca-chat-info__panel">
        <div class="broca-chat-info__panel-title">Session Info</div>
        <div class="broca-chat-info__panel-body">
          <div class="broca-chat-info__field">
            <span class="broca-chat-info__label">Session ID</span>
            <div class="broca-chat-info__value-group">
              <span class="broca-chat-info__mono" :title="effectiveSessionId">{{
                effectiveSessionId || '未设置'
              }}</span>
              <button
                class="broca-chat-info__copy"
                :class="{ 'is-copied': idCopied }"
                :title="idCopied ? '已复制' : '复制 Session ID'"
                @click="copyText(effectiveSessionId || '', 'id')"
              >
                {{ idCopied ? '✓' : '📋' }}
              </button>
            </div>
          </div>
          <div class="broca-chat-info__field">
            <span class="broca-chat-info__label">Workspace</span>
            <div class="broca-chat-info__value-group">
              <span class="broca-chat-info__mono" :title="workspace">{{ workspace || '未设置' }}</span>
              <button
                v-if="workspace"
                class="broca-chat-info__copy"
                :class="{ 'is-copied': wsCopied }"
                :title="wsCopied ? '已复制' : '复制 Workspace'"
                @click="copyText(workspace, 'ws')"
              >
                {{ wsCopied ? '✓' : '📋' }}
              </button>
            </div>
          </div>
          <button class="broca-chat-info__nav" data-testid="info-tasks" @click="emit('navigate', 'tasks')">
            <span>Agent Task</span>
            <span class="broca-chat-info__badge">{{ countsLoading ? '…' : taskCount }}</span>
          </button>
          <button class="broca-chat-info__nav" data-testid="info-jobs" @click="emit('navigate', 'jobs')">
            <span>后台Job</span>
            <span class="broca-chat-info__badge">{{ countsLoading ? '…' : jobCount }}</span>
          </button>
        </div>
      </section>

      <!-- Runner Status -->
      <section class="broca-chat-info__panel">
        <div class="broca-chat-info__panel-title">
          <span>Runner Status</span>
          <button
            class="broca-chat-info__refresh"
            data-testid="info-refresh"
            title="刷新"
            :disabled="runnerLoading"
            @click="refreshAll"
          >
            🔄
          </button>
        </div>
        <div class="broca-chat-info__panel-body">
          <div class="broca-chat-info__row">
            <span class="broca-chat-info__label">状态</span>
            <span class="broca-chat-info__status" :class="`is-${runnerCfg.cls}`">{{ runnerCfg.label }}</span>
          </div>
          <div class="broca-chat-info__row">
            <span class="broca-chat-info__label">PID</span
            ><span class="broca-chat-info__value mono">{{ runnerInfo?.pid || '-' }}</span>
          </div>
          <div class="broca-chat-info__row">
            <span class="broca-chat-info__label">运行时长</span
            ><span class="broca-chat-info__value">{{ uptimeText }}</span>
          </div>
          <div class="broca-chat-info__row">
            <span class="broca-chat-info__label">CPU</span><span class="broca-chat-info__value">{{ cpuText }}</span>
          </div>
          <div class="broca-chat-info__row">
            <span class="broca-chat-info__label">内存</span><span class="broca-chat-info__value">{{ memoryText }}</span>
          </div>
          <div class="broca-chat-info__runner-actions">
            <button
              v-if="runnerInfo?.status === 'alive'"
              class="broca-chat-info__action-btn is-danger"
              :disabled="actionLoading"
              @click="chat?.stopRunner()"
            >
              {{ stopping ? '处理中...' : '停止进程' }}
            </button>
            <button
              v-else-if="runnerInfo?.status === 'error'"
              class="broca-chat-info__action-btn is-danger"
              :disabled="actionLoading"
              @click="chat?.restartRunner()"
            >
              {{ restarting ? '处理中...' : '重启进程' }}
            </button>
            <button
              v-else-if="runnerInfo && runnerInfo.status !== 'starting' && runnerInfo.status !== 'shutting_down'"
              class="broca-chat-info__action-btn is-primary"
              :disabled="actionLoading"
              @click="chat?.restartRunner()"
            >
              {{ restarting ? '处理中...' : '启动进程' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Message Statistics -->
      <section class="broca-chat-info__panel">
        <div class="broca-chat-info__panel-title"><span>Message Statistics</span></div>
        <div class="broca-chat-info__panel-body">
          <div class="broca-chat-info__stat">
            <span class="broca-chat-info__label">User Messages</span
            ><span class="broca-chat-info__value mono">{{ userMessages }}</span>
          </div>
          <div class="broca-chat-info__stat">
            <span class="broca-chat-info__label">Assistant Responses</span
            ><span class="broca-chat-info__value mono">{{ assistantMessages }}</span>
          </div>
          <div class="broca-chat-info__stat">
            <span class="broca-chat-info__label">Tool Calls</span
            ><span class="broca-chat-info__value mono">{{ toolCalls }}</span>
          </div>
          <div class="broca-chat-info__stat">
            <span class="broca-chat-info__label">Tool Call Errors</span>
            <span class="broca-chat-info__value mono" :class="{ 'is-error': toolErrors > 0 }">{{ toolErrors }}</span>
          </div>
          <div v-if="statsLoading" class="broca-chat-info__stat-loading">
            <span class="broca-chat-info__spinner" aria-hidden="true" />
            <span>刷新中...</span>
          </div>
        </div>
      </section>

      <div v-if="$slots.actions" class="broca-chat-info__actions" data-testid="chat-info-actions">
        <slot name="actions" />
      </div>
    </div>
    <slot />
  </aside>
</template>

<style scoped>
/* `width: 100%` matters: the host slot lives in a flex column-side container, so
 * without it the panels shrink to their max-content width and leave a gap on the
 * right of the column (the panels must always span the sidebar). */
.broca-chat-info {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 14rem;
  min-height: 100%;
  overflow-y: auto;
}
.broca-chat-info__content {
  flex: 1;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ===== Panels ===== */
.broca-chat-info__panel {
  background: var(--broca-color-surface, #fff);
  border: 1px solid var(--broca-color-border, #e0e0e0);
  border-radius: 6px;
  overflow: hidden;
}
.broca-chat-info__panel-title {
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
.broca-chat-info__panel-body {
  padding: 8px 10px;
}

/* `min-height: 0` 是必须的：Web 端 web-base.css 里 `:where([data-broca-ui]) button` 会给
 * 每个 button 兜底 `min-height: var(--broca-touch-min, 44px)`（Web 主题是 44px），
 * 于是「Runner Status」这一栏的标题（含刷新按钮）被撑到 44px，而其它只有文字的
 * 标题只有 ~34px，卡片头高低不齐。图标按钮本来就该小，这里显式取消这个下限并
 * 给一个确定的 18px 盒子，让所有 `.broca-chat-info__panel-title` 高度一致。 */
.broca-chat-info__refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 18px;
  min-height: 0;
  min-width: 0;
  background: none;
  border: none;
  color: var(--broca-color-fg-muted, #6b7280);
  cursor: pointer;
  font-size: 12px;
  padding: 0 4px;
  border-radius: 3px;
  line-height: 1;
}
.broca-chat-info__refresh:hover {
  background: var(--broca-color-surface, #fff);
  color: var(--broca-color-fg, #1f2937);
}
.broca-chat-info__refresh:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ===== Rows / fields ===== */
.broca-chat-info__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 0;
  font-size: 12px;
}
.broca-chat-info__label {
  color: var(--broca-color-fg-muted, #6b7280);
}
.broca-chat-info__value {
  color: var(--broca-color-fg, #1f2937);
  font-weight: 500;
}
.broca-chat-info__value.mono {
  font-family: var(--broca-font-mono, ui-monospace, monospace);
  font-size: 11px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-chat-info__value.is-error {
  color: var(--broca-color-danger, #ef4444);
  font-weight: 700;
}

/* Session ID / Workspace groups */
.broca-chat-info__field {
  padding: 4px 0;
}
.broca-chat-info__field + .broca-chat-info__field {
  margin-top: 2px;
}
.broca-chat-info__value-group {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-top: 2px;
}
.broca-chat-info__mono {
  flex: 1;
  min-width: 0;
  font-family: var(--broca-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--broca-color-fg, #1f2937);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 同上：`min-height: 0` 取消全局 44px 触控下限，否则 11px 的复制按钮会把整行撑到
 * 44px（值和按钮的高度差一大截）。 */
.broca-chat-info__copy {
  flex-shrink: 0;
  background: none;
  border: 1px solid var(--broca-color-border, #e0e0e0);
  border-radius: 3px;
  color: var(--broca-color-fg-muted, #6b7280);
  cursor: pointer;
  font-size: 11px;
  padding: 0 3px;
  line-height: 18px;
  min-height: 0;
  opacity: 0.6;
  transition: opacity 0.15s;
}
.broca-chat-info__copy:hover {
  opacity: 1;
  background: var(--broca-color-surface-raised, #f5f7fa);
}
.broca-chat-info__copy.is-copied {
  opacity: 1;
  background: rgba(34, 197, 94, 0.15);
  border-color: rgba(34, 197, 94, 0.4);
  color: #22c55e;
}

/* Nav buttons with badges */
.broca-chat-info__nav {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  margin-top: 6px;
  border: 1px solid var(--broca-color-border, #e0e0e0);
  border-radius: 6px;
  background: var(--broca-color-surface, #fff);
  color: var(--broca-color-fg, #1f2937);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s;
}
.broca-chat-info__nav:hover {
  background: var(--broca-color-surface-raised, #f5f7fa);
  border-color: var(--broca-color-primary, #3b82f6);
}
.broca-chat-info__badge {
  margin-left: auto;
  background: var(--broca-color-primary, #3b82f6);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

/* Runner status pill */
.broca-chat-info__status {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 10px;
  font-weight: 500;
}
.broca-chat-info__status.is-alive {
  background: rgba(34, 197, 94, 0.15);
  color: var(--broca-color-success, #22c55e);
}
.broca-chat-info__status.is-starting {
  background: rgba(234, 179, 8, 0.15);
  color: var(--broca-color-warning, #eab308);
}
.broca-chat-info__status.is-error {
  background: rgba(239, 68, 68, 0.15);
  color: var(--broca-color-danger, #ef4444);
}
.broca-chat-info__status.is-dead {
  background: rgba(156, 163, 175, 0.15);
  color: var(--broca-color-fg-muted, #6b7280);
}

/* Runner action buttons */
.broca-chat-info__runner-actions {
  padding-top: 6px;
  margin-top: 4px;
  border-top: 1px solid var(--broca-color-border, #e0e0e0);
}
/* `min-height: 0`：同 refresh，避免全局触控下限把 11px 的小按钮撑到 44px。 */
.broca-chat-info__action-btn {
  border: none;
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 500;
  min-height: 0;
  cursor: pointer;
}
.broca-chat-info__action-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.broca-chat-info__action-btn.is-danger {
  background: rgba(239, 68, 68, 0.15);
  color: var(--broca-color-danger, #ef4444);
  border: 1px solid rgba(239, 68, 68, 0.3);
}
.broca-chat-info__action-btn.is-danger:hover {
  background: rgba(239, 68, 68, 0.25);
}
.broca-chat-info__action-btn.is-primary {
  background: var(--broca-color-primary, #3b82f6);
  color: #fff;
}
.broca-chat-info__action-btn.is-primary:hover {
  filter: brightness(0.95);
}

/* Message statistics */
.broca-chat-info__stat {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  font-size: 12px;
}
.broca-chat-info__stat .broca-chat-info__label {
  flex: 1;
}
.broca-chat-info__stat-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  font-size: 11px;
  color: var(--broca-color-fg-muted, #6b7280);
}
.broca-chat-info__spinner {
  width: 10px;
  height: 10px;
  border: 2px solid var(--broca-color-border, #e0e0e0);
  border-top-color: var(--broca-color-fg-muted, #6b7280);
  border-radius: 50%;
  animation: broca-info-spin 0.6s linear infinite;
}
@keyframes broca-info-spin {
  to {
    transform: rotate(360deg);
  }
}

.broca-chat-info__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-1);
}
</style>
