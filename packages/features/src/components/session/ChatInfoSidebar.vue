<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Session } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import { UiPanel } from '@broca/ui'
import { useChatStore } from '../../stores/chat'
import ExtensionSlot from '../../extensions/ExtensionSlot.vue'

const props = withDefaults(
  defineProps<{
    session?: Session
    sessionId?: string
    mobile?: boolean
  }>(),
  { session: undefined, sessionId: '', mobile: false },
)

const emit = defineEmits<{
  refresh: []
  /** Navigate to tasks/jobs with session_id (Web router / VS Code command). */
  navigate: [screen: 'tasks' | 'jobs']
}>()

// Optional: the sidebar works standalone (props-only) in unit tests; when a
// PlatformContext / chat store is available it self-fetches the task/job counts
// and the runner status.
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

const taskCount = ref(0)
const jobCount = ref(0)
const countsLoading = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null

const effectiveSessionId = computed(() => props.sessionId || props.session?.session_id || chat?.sessionId)
const workspace = computed(() => props.session?.workspace || '')

/**
 * 「刷新」计数器（`refreshAll` 递增）。
 *
 * 「消息统计」卡片已整体迁出到 `@broca/ext-message-stats`（`right` 槽贡献）。扩展拿不到
 * 宿主的内部方法，所以把「现在该重拉一次」这件事实体成一个**通用**数字信号随 scope
 * 传给槽内容：谁需要跟随宿主的刷新按钮，谁就 watch 它。核心不认识任何扩展的语义。
 */
const refreshTick = ref(0)

/** `right` 槽的输入（扩展侧按 props 声明接收；key 名对不上就等于没传）。 */
const panelScope = computed(() => ({
  sessionId: effectiveSessionId.value,
  runnerAlive: chat?.runnerAlive ?? false,
  refreshTick: refreshTick.value,
}))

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
  // 扩展面板（消息统计等）跟随刷新：递增计数器即可，核心不认识任何具体扩展。
  refreshTick.value += 1
  fetchCounts()
  fetchRunnerStatus()
  emit('refresh')
}

function startPolling(): void {
  stopPolling()
  pollTimer = setInterval(() => {
    if (chat?.runnerAlive) {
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
      fetchCounts()
      fetchRunnerStatus()
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (effectiveSessionId.value) {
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
      <UiPanel title="Session Info" :title-attrs="{ 'data-testid': 'panel-title-session-info' }">
        <div class="broca-chat-info__field">
          <span class="broca-chat-info__label">Session ID</span>
          <div class="broca-chat-info__value-group">
            <span class="broca-chat-info__mono" :title="effectiveSessionId">{{ effectiveSessionId || '未设置' }}</span>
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
      </UiPanel>

      <!-- Runner Status -->
      <UiPanel title="Runner Status" :title-attrs="{ 'data-testid': 'panel-title-runner-status' }">
        <template #actions>
          <button
            class="broca-chat-info__refresh"
            data-testid="info-refresh"
            title="刷新"
            :disabled="runnerLoading"
            @click="refreshAll"
          >
            🔄
          </button>
        </template>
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
      </UiPanel>

      <!-- 右侧栏面板扩展点（`right` 槽）。
           「消息统计」卡片已整体迁入 `@broca/ext-message-stats`：本文件只保留这个渲染位，
           槽内 scope 的三个 key（`sessionId` / `runnerAlive` / `refreshTick`）就是扩展唯一的
           输入通道。空槽**不渲染任何元素、也不产生包裹节点**（`ExtensionSlot` 的契约），
           所以没装扩展时这里的 DOM 与迁移前完全一致。 -->
      <ExtensionSlot name="right" :scope="panelScope" />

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

/* ===== 面板形态 =====
 * 面板的底色/边框/圆角/标题栏/分隔线/间距**不再在这里声明** —— 全部由 `@broca/ui`
 * 的 `UiPanel` 通过 `--broca-panel-*` 提供（14 字段契约由
 * `smoke.spec.ts::smoke: ui-panel consumes panel tokens` 在真实浏览器里钉住）。
 * 本文件只保留 `.broca-chat-info__*` 自己的差异化内容样式。
 *
 * `min-height` 也不再需要：`UiPanel` 给 `#actions` 里的 button 兜底
 * `min-height: var(--broca-panel-actions-height)`（18px），抵消 Web 的 44px 触控下限，
 * 标题栏因此天然同高（I04）。 */
.broca-chat-info__refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  background: none;
  border: none;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  font-size: 12px;
  padding: 0 4px;
  border-radius: 3px;
  line-height: 1;
}
@media (hover: hover) {
  .broca-chat-info__refresh:hover {
    background: var(--broca-color-surface);
    color: var(--broca-color-fg);
  }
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
  color: var(--broca-color-fg-muted);
}
.broca-chat-info__value {
  color: var(--broca-color-fg);
  font-weight: 500;
}
.broca-chat-info__value.mono {
  font-family: var(--broca-font-mono);
  font-size: 11px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  font-family: var(--broca-font-mono);
  font-size: 11px;
  color: var(--broca-color-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 同上：`min-height: 0` 取消全局 44px 触控下限，否则 11px 的复制按钮会把整行撑到
 * 44px（值和按钮的高度差一大截）。 */
.broca-chat-info__copy {
  flex-shrink: 0;
  background: none;
  border: 1px solid var(--broca-color-border);
  border-radius: 3px;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  font-size: 11px;
  padding: 0 3px;
  line-height: 18px;
  min-height: 0;
  opacity: 0.6;
  transition: opacity 0.15s;
}
@media (hover: hover) {
  .broca-chat-info__copy:hover {
    opacity: 1;
    background: var(--broca-color-surface-raised);
  }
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
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s;
}
@media (hover: hover) {
  .broca-chat-info__nav:hover {
    background: var(--broca-color-surface-raised);
    border-color: var(--broca-color-primary);
  }
}
.broca-chat-info__badge {
  margin-left: auto;
  background: var(--broca-color-primary);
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
  color: var(--broca-color-success);
}
.broca-chat-info__status.is-starting {
  background: rgba(234, 179, 8, 0.15);
  color: var(--broca-color-warning);
}
.broca-chat-info__status.is-error {
  background: rgba(239, 68, 68, 0.15);
  color: var(--broca-color-danger);
}
.broca-chat-info__status.is-dead {
  background: rgba(156, 163, 175, 0.15);
  color: var(--broca-color-fg-muted);
}

/* Runner action buttons */
.broca-chat-info__runner-actions {
  padding-top: 6px;
  margin-top: 4px;
  border-top: 1px solid var(--broca-color-border);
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
  color: var(--broca-color-danger);
  border: 1px solid rgba(239, 68, 68, 0.3);
}
@media (hover: hover) {
  .broca-chat-info__action-btn.is-danger:hover {
    background: rgba(239, 68, 68, 0.25);
  }
}
.broca-chat-info__action-btn.is-primary {
  background: var(--broca-color-primary);
  color: #fff;
}
@media (hover: hover) {
  .broca-chat-info__action-btn.is-primary:hover {
    filter: brightness(0.95);
  }
}

/* Message statistics 面板已迁入 `@broca/ext-message-stats`（样式随之迁走）。 */

.broca-chat-info__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-1);
}
</style>
