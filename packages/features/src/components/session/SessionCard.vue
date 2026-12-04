<script setup lang="ts">
/**
 * 会话管理卡片（Web + VS Code 共用）。
 *
 * 展示：description（为空时回退 session_id）、workspace、运行状态、启停按钮、删除按钮。
 * 启停直接走 protocol op（restartRunner = 启动/重启，stopRunner = 停止），
 * 因此两端无需各自接线；状态变化后 emit `refresh` 供父级重新拉取列表。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ApiClient, Session } from '@broca/protocol'
import { UiButton, UiTooltip } from '@broca/ui'
import { usePlatform } from '../../plugin'
import { runnerLabelOf, runnerToneOf } from './sessionModel.ts'

const props = withDefaults(
  defineProps<{
    session: Session
    /** Optional API override (tests / hosts without the plugin). */
    apiClient?: ApiClient
    /**
     * 是否区分单击/双击（`单击 = 当前 tab 打开`，`双击 = 新 tab/面板打开`）。
     *
     * 关掉后单击立即打开且双击不再有额外语义 —— 移动端用：触屏没有可靠的 dblclick
     * （双击变成缩放），却要为「等第二击」白付 250ms 的延迟。
     */
    doubleClickOpen?: boolean
  }>(),
  { apiClient: undefined, doubleClickOpen: true },
)

const emit = defineEmits<{
  open: [sessionId: string]
  /** 双击：宿主在新 tab/面板打开（单击 `open` 是「在当前 tab/面板打开」）。 */
  openInNew: [sessionId: string]
  remove: [sessionId: string]
  /** Runner 状态可能已变化（启动/停止之后），父级可重新拉取列表。 */
  refresh: []
}>()

// inject 只能在 setup 期间调用，事件回调里再取会拿不到。
const platformCtx = (() => {
  try {
    return usePlatform()
  } catch {
    return null
  }
})()

const pending = ref<'' | 'start' | 'stop'>('')
/** 等第二击的「打开当前会话」定时器（双击窗口，见 `open()`/`openInNew()`）。 */
const DOUBLE_CLICK_WINDOW_MS = 250
let pendingOpen: ReturnType<typeof setTimeout> | null = null

/** 本地乐观状态：接口返回后立即反映，等 refresh 回来的真实状态覆盖。 */
const localStatus = ref<string | null>(null)
/**
 * 服务端状态一变就让位。
 *
 * 回归：`localStatus` 原来是「写入后永不失效」的覆盖层 —— 点「启动」写入 `starting` 后，
 * 即使列表刷新回 `alive`，卡片仍显示 Starting、按钮仍是「停止」，看起来就是
 * 「一直卡在启动中」。现在只要服务端状态发生任何变化（用户点按钮触发的 refresh、
 * 或者抽屉的轮询）就撤掉乐观值，一切以服务端为准。
 */
watch(
  () => props.session.runner_status,
  () => {
    localStatus.value = null
  },
)
/** 描述可编辑（session_id 是主键，不可改；为空时标题回退 session_id）。 */
const editing = ref(false)
const savingTitle = ref(false)
const draft = ref('')
const localDescription = ref<string | null>(null)
const titleInput = ref<{ focus: () => void } | null>(null)

const status = computed(() => localStatus.value ?? props.session.runner_status ?? 'none')
const running = computed(() => status.value === 'alive' || status.value === 'starting')
const statusLabel = computed(() => runnerLabelOf(status.value))
const statusTone = computed(() => runnerToneOf(status.value))
const description = computed(() => localDescription.value ?? props.session.description ?? '')
const title = computed(() => description.value.trim() || props.session.session_id)
const workspace = computed(() => (props.session.workspace ?? '').trim())
const toggleLabel = computed(() => {
  if (pending.value === 'start') return '启动中…'
  if (pending.value === 'stop') return '停止中…'
  return running.value ? '停止' : '启动'
})

function resolveApi(): ApiClient | null {
  return props.apiClient ?? platformCtx?.apiClient ?? null
}

async function toggleRunner(): Promise<void> {
  if (pending.value) return
  const api = resolveApi()
  if (!api) return
  const sessionId = props.session.session_id
  const action = running.value ? 'stop' : 'start'
  pending.value = action
  try {
    if (action === 'stop') {
      await api.call('stopRunner', { session_id: sessionId })
      localStatus.value = 'shutting_down'
    } else {
      await api.call('restartRunner', { session_id: sessionId })
      localStatus.value = 'starting'
    }
    emit('refresh')
  } catch (error) {
    // 启停失败：撤掉乐观值，别让卡片停在「Starting/Stopping」+ 反过来的启停按钮。
    localStatus.value = null
    const detail = error instanceof Error ? error.message : String(error)
    platformCtx?.feedback.error(`${action === 'stop' ? '停止' : '启动'}会话失败: ${detail}`)
  } finally {
    pending.value = ''
  }
}

function open(): void {
  // 编辑过程中点击标题不应跳转
  if (editing.value) return
  // 没有双击语义（移动端）：单击就是打开，不留延迟
  if (!props.doubleClickOpen) {
    emit('open', props.session.session_id)
    return
  }
  // 双击窗口内的第一击先不打开：等 `dblclick` 决定是「当前 tab」还是「新 tab」
  if (pendingOpen !== null) return
  pendingOpen = setTimeout(() => {
    pendingOpen = null
    emit('open', props.session.session_id)
  }, DOUBLE_CLICK_WINDOW_MS)
}

/**
 * 双击 → 新 tab/面板打开。
 *
 * 浏览器 / webview 的点击序列是 `click → click → dblclick`，若不等待第一击，它会先
 * 把当前视图切走（VS Code 里更是同列换面板并销毁当前 webview），第二击的 `dblclick`
 * 落在已销毁的视图上，双击就退化成单击。所以单击延后一个双击窗口再 emit，双击到达
 * 时把这次单击撤销。
 */
function openInNew(): void {
  if (editing.value || !props.doubleClickOpen) return
  cancelPendingOpen()
  emit('openInNew', props.session.session_id)
}

function cancelPendingOpen(): void {
  if (pendingOpen === null) return
  clearTimeout(pendingOpen)
  pendingOpen = null
}

onBeforeUnmount(cancelPendingOpen)

function startEdit(): void {
  if (savingTitle.value) return
  draft.value = description.value
  editing.value = true
  void nextTick(() => titleInput.value?.focus())
}

function cancelEdit(): void {
  editing.value = false
  draft.value = ''
}

async function commitEdit(): Promise<void> {
  if (!editing.value || savingTitle.value) return
  const next = draft.value.trim()
  if (next === description.value.trim()) {
    cancelEdit()
    return
  }
  const api = resolveApi()
  if (!api) return
  savingTitle.value = true
  try {
    await api.call('updateSession', { session_id: props.session.session_id, description: next })
    localDescription.value = next
    editing.value = false
    emit('refresh')
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    platformCtx?.feedback.error(`更新会话描述失败: ${detail}`)
  } finally {
    savingTitle.value = false
  }
}

function remove(): void {
  emit('remove', props.session.session_id)
}
</script>

<template>
  <article
    class="broca-session-card"
    :data-session-id="session.session_id"
    :data-status="status"
    :title="doubleClickOpen ? '双击在新 tab/面板打开' : undefined"
    @click="open"
    @dblclick="openInNew"
  >
    <!-- 头部/底部是独立交互区（编辑标题、启停、删除），双击不应冒泡成「新面板打开」 -->
    <div class="broca-session-card__head" @click.stop @dblclick.stop>
      <template v-if="!editing">
        <button
          type="button"
          class="broca-session-card__title"
          data-testid="session-open"
          :title="`${title}（点击编辑描述）`"
          @click.stop="startEdit"
        >
          {{ title }}
        </button>
        <!-- main 分支样式：描述右侧的灰色小铅笔，hover 变蓝 -->
        <button
          type="button"
          class="broca-session-card__edit"
          aria-label="编辑会话描述"
          title="编辑描述"
          data-testid="session-edit"
          @click.stop="startEdit"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <path
              fill="currentColor"
              d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"
            />
          </svg>
        </button>
      </template>
      <template v-else>
        <input
          ref="titleInput"
          v-model="draft"
          class="broca-session-card__title-input"
          data-testid="session-title-input"
          :placeholder="session.session_id"
          maxlength="200"
          :disabled="savingTitle"
          @keydown.enter.prevent="commitEdit"
          @keydown.esc.prevent="cancelEdit"
          @blur="commitEdit"
        />
        <button
          type="button"
          class="broca-session-card__edit-action is-save"
          title="保存"
          aria-label="保存"
          data-testid="session-edit-save"
          :disabled="savingTitle"
          @mousedown.prevent
          @click="commitEdit"
        >
          ✓
        </button>
        <button
          type="button"
          class="broca-session-card__edit-action is-cancel"
          title="取消"
          aria-label="取消"
          data-testid="session-edit-cancel"
          @mousedown.prevent
          @click="cancelEdit"
        >
          ✕
        </button>
      </template>
    </div>
    <p class="broca-session-card__workspace" data-testid="session-workspace">
      <span class="broca-session-card__icon" aria-hidden="true">📁</span>
      <UiTooltip
        class="broca-session-card__workspace-tip"
        :content="workspace || '未指定 workspace'"
        :disabled="!workspace"
        placement="bottom"
        align="start"
      >
        <span class="broca-session-card__workspace-text">{{ workspace || '—' }}</span>
      </UiTooltip>
    </p>
    <footer class="broca-session-card__footer" @dblclick.stop>
      <span class="broca-session-card__status" :class="`is-${statusTone}`" data-testid="session-status">
        <span class="broca-session-card__dot" aria-hidden="true" />
        {{ statusLabel }}
      </span>
      <span class="broca-session-card__actions">
        <UiButton
          size="small"
          data-testid="session-toggle-runner"
          :disabled="Boolean(pending)"
          @click.stop="toggleRunner"
          >{{ toggleLabel }}</UiButton
        >
        <UiButton size="small" text type="danger" data-testid="session-remove" @click.stop="remove">删除</UiButton>
      </span>
    </footer>
  </article>
</template>

<style scoped>
.broca-session-card {
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-session-card:hover {
    border-color: var(--broca-color-primary-strong);
    box-shadow: var(--broca-shadow-sm);
  }
}
.broca-session-card__head {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.broca-session-card__edit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 0;
  min-height: 0;
  padding: 2px;
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  transition: color var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-session-card__edit:hover {
    color: var(--broca-color-primary-strong);
  }
}
.broca-session-card__edit-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  min-width: 0;
  min-height: 0;
  padding: 0;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
  line-height: 1;
  cursor: pointer;
}
.broca-session-card__edit-action.is-save {
  border-color: var(--broca-color-success);
  color: var(--broca-color-success);
}
@media (hover: hover) {
  .broca-session-card__edit-action:hover {
    filter: brightness(0.95);
  }
}
.broca-session-card__title-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  padding: 2px var(--broca-space-2);
  border: 1px solid var(--broca-color-focus);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font: var(--broca-font-semibold) var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  outline: none;
  box-shadow: var(--broca-focus-ring);
}
.broca-session-card__title {
  /* 宽度跟随文字：铅笔图标紧贴描述末尾，而不是被推到卡片最右侧 */
  flex: 0 1 auto;
  min-width: 0;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--broca-color-fg);
  font: var(--broca-font-semibold) var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (hover: hover) {
  .broca-session-card__title:hover {
    color: var(--broca-color-primary-strong);
    text-decoration: underline;
  }
}
.broca-session-card__workspace {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  margin: 0;
  min-width: 0;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-session-card__icon {
  flex-shrink: 0;
  opacity: 0.75;
}
/* 路径过长时省略号截断（flex/min-width 三者缺一不可），hover 由 Tooltip 展示完整路径 */
.broca-session-card__workspace-tip {
  flex: 1 1 auto;
  min-width: 0;
}
.broca-session-card__workspace-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-session-card__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  margin-top: var(--broca-space-1);
  flex-wrap: wrap;
}
.broca-session-card__status {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-session-card__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--broca-color-border);
}
.broca-session-card__status.is-success .broca-session-card__dot {
  background: var(--broca-color-success);
}
.broca-session-card__status.is-warning .broca-session-card__dot {
  background: var(--broca-color-warning);
}
.broca-session-card__status.is-danger .broca-session-card__dot {
  background: var(--broca-color-danger);
}
.broca-session-card__status.is-success {
  color: var(--broca-color-success);
}
.broca-session-card__status.is-warning {
  color: var(--broca-color-warning);
}
.broca-session-card__status.is-danger {
  color: var(--broca-color-danger);
}
.broca-session-card__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  margin-left: auto;
}
</style>
