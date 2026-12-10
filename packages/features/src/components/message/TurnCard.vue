<script setup lang="ts">
import { computed, ref, useSlots } from 'vue'
import { UiButton, confirm, isHoverCapable, isRealHover } from '@broca/ui'
import { getDisplayUserMessageEntries } from '@broca/protocol'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import {
  LONG_RESPONSE_LINES,
  LONG_USER_CHARS,
  agentMessageSource,
  countLines,
  isSystemSource,
  renderSafeMarkdown,
} from './messageModel.ts'
import { vMath } from './mathHydration.ts'
import { resolveMediaUrl, useMediaBase } from './mediaUrl.ts'
import { imageGallery, isImageAttachment } from './imageGallery.ts'
import ImageLightbox from './ImageLightbox.vue'

const props = withDefaults(
  defineProps<{
    turn: TurnSummary
    /** User text longer than this is visually clamped (300 in main). */
    maxUserChars?: number
    /** Final response taller than this many lines is clamped (25 in main). */
    maxResponseLines?: number
    /** Whether the current turn card is preceded by a turn from the same agent (compact spacing). */
    consecutiveAgent?: boolean
    /** Undo gating context (main: connected + session + alive runner + not orchestration). */
    connected?: boolean
    runnerAlive?: boolean
    sessionId?: string
    isOrchestration?: boolean
  }>(),
  {
    maxUserChars: LONG_USER_CHARS,
    maxResponseLines: LONG_RESPONSE_LINES,
    consecutiveAgent: false,
    connected: false,
    runnerAlive: true,
    sessionId: '',
    isOrchestration: false,
  },
)

const emit = defineEmits<{
  openDiff: [turnId: string, filePath: string]
  /** Confirmed undo request (host performs the realtime call). */
  undo: [turn: TurnSummary]
}>()

const slots = useSlots()
const responseExpanded = ref(false)
const reasoningOpen = ref(false)
const filesExpanded = ref(false)
const hovered = ref(false)

/** WS 增量的 turn 可能没有 agent_name；header 里必须始终有可见的名字。 */
const agentDisplayName = computed(() => props.turn.agentName?.trim() || 'Assistant')

// ====== User messages ======
// A turn may carry several user messages (non-blocking injection) and they may come
// from the human user *or* from another agent (inter-agent request/delegate,
// orchestration prompt, scheduler). Both groups are rendered separately.
interface UserMessageEntryView {
  key: string
  text: string
  fromAgent: boolean
  source: string | null
}
const userEntries = computed<UserMessageEntryView[]>(() =>
  getDisplayUserMessageEntries(props.turn).map((entry, index) => ({
    key: `${entry.fromAgent ? 'agent' : 'user'}-${index}`,
    text: entry.text,
    fromAgent: entry.fromAgent,
    source: entry.fromAgent ? agentMessageSource(entry.text) : null,
  })),
)
const humanMessages = computed(() => userEntries.value.filter((entry) => !entry.fromAgent))
const agentMessages = computed(() => userEntries.value.filter((entry) => entry.fromAgent))

/**
 * Agent-pane 标签：真实作者是 Agent 时显示「来自 Agent · 名字」；作者若是
 * 系统组件（process_manager / scheduler，如后台命令完成通知），显示组件名而
 * 不是「来自 Agent」——它们不是任何 Agent 发的。
 */
function entrySourceLabel(entry: UserMessageEntryView): string {
  if (!entry.fromAgent) return ''
  if (entry.source) {
    return isSystemSource(entry.source) ? `来自 ${entry.source}` : `来自 Agent · ${entry.source}`
  }
  return '来自 Agent'
}
// One pane per author kind; agent panes are visually separated from human input.
const userPanes = computed(() =>
  [
    { kind: 'human', icon: '👤', entries: humanMessages.value },
    { kind: 'agent', icon: '🤖', entries: agentMessages.value },
  ].filter((pane) => pane.entries.length > 0),
)
const hasUserFiles = computed(() => (props.turn.userFiles?.length ?? 0) > 0)
/**
 * 附件缩略图 URL：后端本地文件是 API 相对路径（`/api/files/raw?path=`），
 * 需要按宿主 base 解析（历史数据里的 `/files/raw` 也在这里补齐 `/api`）。
 */
const mediaBase = useMediaBase()
/**
 * 图片附件的放大预览：缩略图点击后就地放大，不再依赖宿主（Web / VS Code）
 * 各自实现——预览组件本身也是共享的。
 */
const imageFiles = computed(() => imageGallery(props.turn.userFiles, mediaBase))
/** 原始附件下标 → 画廊下标（非图片不在画廊里）。 */
const galleryIndexOf = computed(() => new Map(imageFiles.value.map((image, index) => [image.fileIndex, index])))
const previewIndex = ref<number | null>(null)
function openImagePreview(fileIndex: number): void {
  const index = galleryIndexOf.value.get(fileIndex)
  if (index !== undefined) previewIndex.value = index
}
const hasUserSection = computed(
  () => humanMessages.value.length > 0 || agentMessages.value.length > 0 || hasUserFiles.value,
)

// Each message folds independently (main only folded the first one).
const expandedUsers = ref<Record<string, boolean>>({})
function isLongUserText(text: string): boolean {
  return text.length > Math.max(1, props.maxUserChars)
}
function isUserTextClamped(entry: UserMessageEntryView): boolean {
  return isLongUserText(entry.text) && !expandedUsers.value[entry.key]
}
function toggleUserText(key: string): void {
  expandedUsers.value = { ...expandedUsers.value, [key]: !expandedUsers.value[key] }
}

// ====== Final response (CSS clamp keeps markdown intact) ======
const responseIsLong = computed(() => countLines(props.turn.finalResponse ?? '') > Math.max(1, props.maxResponseLines))
const responseClamped = computed(() => responseIsLong.value && !responseExpanded.value)
const finalHtml = computed(() => renderSafeMarkdown(props.turn.finalResponse ?? ''))

// ====== Status ======
type SimplifiedStatus = 'active' | 'completed' | 'error'
const simplifiedStatus = computed<SimplifiedStatus>(() => {
  if (props.turn.status === 'completed') return 'completed'
  if (props.turn.status === 'error') return 'error'
  return 'active'
})
const statusText = computed(() => {
  const map: Record<SimplifiedStatus, string> = { active: '进行中', completed: '已完成', error: '中断' }
  return map[simplifiedStatus.value]
})

// ====== Duration / completion time ======
const formattedDuration = computed(() => {
  const seconds = Math.round(props.turn.totalDuration)
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}分${secs}秒`
})
const formattedCompletionTime = computed(() => {
  if (props.turn.status !== 'completed') return ''
  const endMs = props.turn.startedAt + props.turn.totalDuration * 1000
  const d = new Date(endMs)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => n.toString().padStart(2, '0')
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  if (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth() || d.getDate() !== now.getDate()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`
  }
  return time
})

// ====== Current call ======
const currentToolText = computed(() => props.turn.currentTool || '')
/**
 * 当前调用的是文件类工具时，把目标路径跟着「当前调用」一起显示。
 *
 * 路径属于**这一次调用**的上下文（`currentFilePath` 由 tool_call 的 `arguments.path`
 * 推导，见 `turnsSlice` 的实时归并），不是这一轮的统计结论；放在「执行摘要」里既
 * 会误导（摘要其余三行都是累计值），又会在摘要折叠/换行时和统计数字混在一起。
 *
 * 仍然按工具名收窄：`currentFilePath` 只在文件类工具的分支里被写，切到别的工具时
 * 不会被清空 —— 不判断工具名就会把上一次的文件路径挂在 `bash` 后面。此外路径只接受
 * 当前代表调用（`currentToolCallId`）的参数，同轮其他文件调用不会覆盖它。
 */
const showCurrentFilePath = computed(
  () =>
    Boolean(props.turn.currentFilePath && props.turn.currentTool) &&
    ['read_file', 'edit_file', 'write_file'].includes(props.turn.currentTool ?? ''),
)
const showTodoList = computed(() => (props.turn.currentTodoList?.length ?? 0) > 0)
const showToolStats = computed(() => (props.turn.toolCallStats?.length ?? 0) > 0)
const toolStatsText = computed(() =>
  props.turn.toolCallStats.map((stat) => `${stat.toolName} (${stat.count}次)`).join(', '),
)
const changedFiles = computed(() => props.turn.changedFiles)
const showChangedFiles = computed(() => {
  const files = changedFiles.value
  return Boolean(files && (files.totalAdded > 0 || files.totalDeleted > 0 || files.totalModified > 0))
})
const hasToolExecution = computed(
  () => showToolStats.value || Boolean(currentToolText.value) || showTodoList.value || showChangedFiles.value,
)

// ====== Changed files: one expansion state (counts row ⇄ grouped list) ======
const fileGroups = computed(() => {
  const files = changedFiles.value
  if (!files) return []
  return [
    { label: '新增', group: 'added', paths: files.filesAdded },
    { label: '删除', group: 'deleted', paths: files.filesDeleted },
    { label: '修改', group: 'modified', paths: files.filesModified },
  ].filter((entry) => entry.paths.length > 0)
})
const diffScope = computed(() => ({
  files: changedFiles.value,
  turn: props.turn,
  openDiff,
  expanded: filesExpanded.value,
  toggle: toggleChangedFiles,
}))

// ====== Undo (main parity: hover only, completed/error turns with a message id) ======
const canUndo = computed(
  () =>
    props.connected &&
    Boolean(props.sessionId) &&
    props.runnerAlive &&
    !props.isOrchestration &&
    (props.turn.status === 'completed' || props.turn.status === 'error') &&
    Boolean(props.turn.lastMessageId),
)
/**
 * 末尾的撤销区原本只在 hover 时出现。触摸设备没有 hover，`hovered` 永远为 false
 * 就等于把「撤销」藏死了 —— 没有 hover 能力时直接常显。
 */
const showFooter = computed(
  () => Boolean(slots['turn-footer']) || ((hovered.value || !isHoverCapable()) && canUndo.value),
)

async function requestUndo(): Promise<void> {
  if (!canUndo.value) return
  const confirmed = await confirm(`确定要撤销"第${props.turn.sequenceNumber}轮"操作吗？`, '确认撤销', {
    confirmText: '确定撤销',
  })
  if (confirmed) emit('undo', props.turn)
}

function toggleChangedFiles(): void {
  filesExpanded.value = !filesExpanded.value
}
function openDiff(filePath: string): void {
  emit('openDiff', props.turn.turnId, filePath)
}
</script>

<template>
  <section
    class="broca-turn-card"
    :class="[`broca-turn-card--${simplifiedStatus}`, { 'broca-turn-card--consecutive': consecutiveAgent }]"
    :data-turn-id="turn.turnId"
    :data-turn-status="turn.status"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
  >
    <!-- Title bar -->
    <header class="broca-turn-card__head">
      <div class="broca-turn-card__title">
        <span
          class="broca-turn-card__status-dot"
          :class="{ 'is-pulse': simplifiedStatus === 'active' }"
          aria-hidden="true"
        />
        <strong class="broca-turn-card__agent-name" :title="agentDisplayName">{{ agentDisplayName }}</strong>
        <span class="broca-turn-card__seq">第{{ turn.sequenceNumber }}轮</span>
      </div>
      <div class="broca-turn-card__meta-right">
        <span class="broca-turn-card__status" :data-status="simplifiedStatus">{{ statusText }}</span>
        <span v-if="formattedCompletionTime" class="broca-turn-card__time">🕐 {{ formattedCompletionTime }}</span>
        <span class="broca-turn-card__time">⏱️ {{ formattedDuration }}</span>
      </div>
    </header>

    <!-- User messages: human-authored and agent-authored are listed separately -->
    <div v-if="hasUserSection" class="broca-turn-card__user">
      <div
        v-for="pane in userPanes"
        :key="pane.kind"
        class="broca-turn-card__user-pane"
        :class="{ 'broca-turn-card__user-pane--agent': pane.kind === 'agent' }"
      >
        <div class="broca-turn-card__user-row">
          <span class="broca-turn-card__user-icon" aria-hidden="true">{{ pane.icon }}</span>
          <div class="broca-turn-card__user-content">
            <div v-for="entry in pane.entries" :key="entry.key" class="broca-turn-card__user-item">
              <div v-if="entry.fromAgent" class="broca-turn-card__agent-label">
                {{ entrySourceLabel(entry) }}
              </div>
              <div
                class="broca-turn-card__user-text"
                :class="{ 'broca-turn-card__user-text--clamped': isUserTextClamped(entry) }"
              >
                {{ entry.text }}
              </div>
              <UiButton
                v-if="isLongUserText(entry.text)"
                size="small"
                text
                :data-testid="entry.fromAgent ? 'expand-turn-agent-user' : 'expand-turn-user'"
                :aria-expanded="!isUserTextClamped(entry)"
                @click="toggleUserText(entry.key)"
                >{{ isUserTextClamped(entry) ? '展开 ▼' : '收起 ▲' }}</UiButton
              >
            </div>
          </div>
        </div>
      </div>

      <!-- User file attachments (images as thumbnails, others as chips) -->
      <div v-if="hasUserFiles" class="broca-turn-card__user-files">
        <template v-for="(file, idx) in turn.userFiles" :key="idx">
          <button
            v-if="isImageAttachment(file)"
            type="button"
            class="broca-turn-card__file-thumb-button"
            :data-testid="`turn-file-thumb-${idx}`"
            :title="`查看大图 · ${file.name}`"
            :aria-label="`放大预览 ${file.name}`"
            @click="openImagePreview(idx)"
          >
            <img :src="resolveMediaUrl(file.url, mediaBase)" :alt="file.name" class="broca-turn-card__file-thumb" />
          </button>
          <span v-else class="broca-turn-card__file-chip">📄 {{ file.name }}</span>
        </template>
      </div>
    </div>

    <!-- Execution summary -->
    <div v-if="hasToolExecution" class="broca-turn-card__summary">
      <div class="broca-turn-card__summary-title">执行摘要</div>
      <div class="broca-turn-card__summary-body">
        <div class="broca-turn-card__summary-row">
          <span class="broca-turn-card__summary-label">📋 步骤</span>
          <span class="broca-turn-card__summary-value">{{ turn.totalSteps }}</span>
        </div>
        <div v-if="showTodoList" class="broca-turn-card__summary-row broca-turn-card__todo-section">
          <div class="broca-turn-card__todo-header">
            <span class="broca-turn-card__summary-label">📝 任务</span>
          </div>
          <div class="broca-turn-card__todo-list">
            <div v-for="(todo, idx) in turn.currentTodoList" :key="idx" class="broca-turn-card__todo-item">
              <span class="broca-turn-card__todo-icon" aria-hidden="true">
                <template v-if="todo.status === 'completed'">✅</template>
                <template v-else-if="todo.status === 'in_progress'">⏳</template>
                <template v-else>⬜️</template>
              </span>
              <span class="broca-turn-card__todo-name">{{ todo.name }}</span>
            </div>
          </div>
        </div>
        <div v-if="showToolStats" class="broca-turn-card__summary-row">
          <span class="broca-turn-card__summary-label">🔧 工具调用</span>
          <span class="broca-turn-card__summary-value">{{ toolStatsText }}</span>
        </div>
        <div v-if="showChangedFiles" class="broca-turn-card__summary-row">
          <span class="broca-turn-card__summary-label">📁 变更文件</span>
          <button
            type="button"
            class="broca-turn-card__changed-files-summary"
            data-testid="toggle-diff-files"
            :aria-expanded="filesExpanded"
            @click="toggleChangedFiles"
          >
            <span class="broca-turn-card__cf-added">+{{ changedFiles!.totalAdded }}</span>
            <span class="broca-turn-card__cf-deleted">-{{ changedFiles!.totalDeleted }}</span>
            <span class="broca-turn-card__cf-modified">~{{ changedFiles!.totalModified }}</span>
            <span class="broca-turn-card__cf-expand-icon">{{ filesExpanded ? '▲' : '▼' }}</span>
          </button>
        </div>

        <!-- Single grouped file list; hosts may replace it via `diff-viewer`. -->
        <div v-if="showChangedFiles && filesExpanded" class="broca-turn-card__changed-files-detail">
          <slot name="diff-viewer" v-bind="diffScope">
            <div
              v-for="group in fileGroups"
              :key="group.group"
              class="broca-turn-card__cf-group"
              :data-diff-group="group.group"
            >
              <div class="broca-turn-card__cf-group-label" :class="`broca-turn-card__cf-${group.group}-label`">
                {{ group.label }}
              </div>
              <div v-for="path in group.paths" :key="`${group.group}-${path}`" class="broca-turn-card__cf-file">
                <button
                  type="button"
                  class="broca-turn-card__cf-file-link"
                  title="查看 diff"
                  data-testid="open-diff-file"
                  @click="openDiff(path)"
                >
                  {{ path }}
                </button>
              </div>
            </div>
          </slot>
        </div>
      </div>
    </div>

    <!-- Final response -->
    <div v-if="turn.finalResponse" class="broca-turn-card__final">
      <div class="broca-turn-card__final-row">
        <span class="broca-turn-card__agent-icon" aria-hidden="true">🤖</span>
        <div class="broca-turn-card__final-content">
          <div
            class="broca-turn-card__final-markdown"
            :class="{ 'broca-turn-card__final--clamped': responseClamped }"
            data-testid="turn-final"
            v-html="finalHtml"
            v-math
          />
          <UiButton
            v-if="responseIsLong"
            size="small"
            text
            :data-testid="responseExpanded ? 'collapse-response' : 'expand-response'"
            @click="responseExpanded = !responseExpanded"
            >{{ responseExpanded ? '收起 ▲' : '展开 ▼' }}</UiButton
          >
        </div>
      </div>
    </div>

    <!-- Current tool call (only while the turn is running) -->
    <div v-if="currentToolText && simplifiedStatus === 'active'" class="broca-turn-card__tool-call">
      <span class="broca-turn-card__tool-pulse" aria-hidden="true">⏳</span>
      <span class="broca-turn-card__tool-label">当前调用:</span>
      <strong class="broca-turn-card__tool-name">{{ currentToolText }}</strong>
      <span
        v-if="showCurrentFilePath"
        class="broca-turn-card__tool-file"
        data-testid="turn-current-file"
        :title="turn.currentFilePath ?? ''"
        >{{ turn.currentFilePath }}</span
      >
    </div>
    <!-- Reasoning (when no current tool) -->
    <div v-else-if="turn.reasoningContent" class="broca-turn-card__reasoning">
      <UiButton
        size="small"
        text
        data-testid="toggle-reasoning"
        :aria-expanded="reasoningOpen"
        @click="reasoningOpen = !reasoningOpen"
      >
        <span>{{ reasoningOpen ? '▼' : '▶' }}</span>
        <span class="broca-turn-card__reasoning-label">思考</span>
        <span v-if="!reasoningOpen && simplifiedStatus === 'active'" class="broca-turn-card__reasoning-dots">...</span>
      </UiButton>
      <div v-if="reasoningOpen" class="broca-turn-card__reasoning-content">
        <pre class="broca-turn-card__reasoning-text">{{ turn.reasoningContent }}</pre>
      </div>
    </div>

    <!-- Undo (shown on hover, matching main); hosts may replace via `turn-footer` -->
    <div v-if="showFooter" class="broca-turn-card__footer">
      <slot name="turn-footer" :turn="turn" :can-undo="canUndo" :undo="requestUndo">
        <UiButton
          v-if="canUndo"
          size="small"
          text
          class="broca-turn-card__undo"
          data-testid="turn-undo"
          title="撤销此轮操作"
          @click="requestUndo"
          >↩️ 撤销</UiButton
        >
      </slot>
    </div>

    <!-- 共享图片放大预览（缩略图点击打开） -->
    <ImageLightbox v-model:index="previewIndex" :images="imageFiles" />
  </section>
</template>

<style scoped>
.broca-turn-card {
  /* 卡片内所有正文统一 14px（与明细模式正文一致）；只有 reasoning / 工具输出这类
   * mono 技术块仍保持更小的字号，见下方刻意保留的 11px。 */
  font-size: var(--broca-text-sm);
  border-radius: 8px;
  padding: 10px 14px;
  border: 1px solid var(--broca-color-border);
  border-left-width: 4px;
  border-left-style: solid;
  /* The card must never grow to its table's content width (the table scrolls instead). */
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  transition: all 0.2s ease;
  background: var(--broca-color-surface);
}
@media (hover: hover) {
  .broca-turn-card:hover {
    border-color: var(--broca-color-primary);
  }
}
.broca-turn-card:not(.broca-turn-card--consecutive) {
  margin-top: 12px;
}
.broca-turn-card--consecutive {
  margin-top: 4px;
}

/* Status border colors */
.broca-turn-card--active {
  border-left-color: var(--broca-color-primary);
}
.broca-turn-card--completed {
  border-left-color: var(--broca-color-border);
}
.broca-turn-card--error {
  border-left-color: var(--broca-color-danger);
}

/* Status dot */
.broca-turn-card__status-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}
.broca-turn-card--active .broca-turn-card__status-dot {
  background-color: var(--broca-color-primary);
}
.broca-turn-card--completed .broca-turn-card__status-dot {
  background-color: var(--broca-color-border);
}
.broca-turn-card--error .broca-turn-card__status-dot {
  background-color: var(--broca-color-danger);
}
.broca-turn-card__status-dot.is-pulse {
  animation: broca-pulse-dot 1.5s ease-in-out infinite;
}
@keyframes broca-pulse-dot {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

/* Header */
.broca-turn-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  margin-bottom: 8px;
}
.broca-turn-card__title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.broca-turn-card__agent-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--broca-text-sm);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-turn-card--completed .broca-turn-card__agent-name {
  color: var(--broca-color-primary);
}
.broca-turn-card--error .broca-turn-card__agent-name {
  color: var(--broca-color-danger);
}
.broca-turn-card__seq {
  color: var(--broca-color-fg-muted);
  flex-shrink: 0;
}
.broca-turn-card__meta-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.broca-turn-card__status {
  font-weight: 500;
  white-space: nowrap;
}
.broca-turn-card__status[data-status='active'] {
  color: var(--broca-color-primary);
}
.broca-turn-card__status[data-status='completed'] {
  color: var(--broca-color-success);
}
.broca-turn-card__status[data-status='error'] {
  color: var(--broca-color-danger);
}
.broca-turn-card__time {
  color: var(--broca-color-fg-muted);
}

/* 窄屏：卡片留白收紧，header 分两行——agent 名字独占首行，状态/时间换行。
 * 之前标题与右侧元信息争抢同一行，名字会被压成 0 宽而“消失”。 */
@media (max-width: 640px) {
  .broca-turn-card {
    padding: 8px 10px;
    border-left-width: 3px;
  }
  .broca-turn-card:not(.broca-turn-card--consecutive) {
    margin-top: 8px;
  }
  .broca-turn-card--consecutive {
    margin-top: 3px;
  }
  .broca-turn-card__head {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px 0;
    margin-bottom: 6px;
  }
  .broca-turn-card__title {
    justify-self: start;
    flex: 0 1 auto; /* 轮次号紧跟名字，而不是被推到行尾 */
    max-width: 100%;
    gap: 6px;
  }
  .broca-turn-card__meta-right {
    justify-content: flex-start;
    padding-left: 16px; /* 与状态点后的 agent 名字对齐 */
  }
  /* 变更文件：长路径必须换行，且 native button 的 44px 触摸高度会把
   * 文件名下方的虚线撑成大横条（Web 端 web-base.css 的全局 button 规则）。 */
  .broca-turn-card__summary-value,
  .broca-turn-card__tool-file {
    overflow-wrap: anywhere;
  }
  .broca-turn-card__changed-files-summary {
    min-height: 0;
  }
  .broca-turn-card__changed-files-detail {
    padding: 6px;
  }
  .broca-turn-card__cf-file {
    padding-left: 0;
  }
  .broca-turn-card__cf-file-link {
    display: inline-block;
    max-width: 100%;
    min-height: 0;
    text-align: left;
    overflow-wrap: anywhere;
    word-break: break-all;
  }
}

/* Section accents */
.broca-turn-card__user,
.broca-turn-card__summary,
.broca-turn-card__final {
  padding: 8px 0 8px 10px;
  border-left: 2px solid transparent;
  margin-top: 8px;
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-turn-card__user {
  border-left-color: var(--broca-color-fg-muted);
}
.broca-turn-card__summary {
  border-left-color: var(--broca-color-warning);
}
.broca-turn-card__final {
  border-left-color: var(--broca-color-primary);
}

/* User message */
.broca-turn-card__user {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.broca-turn-card__user-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.broca-turn-card__user-icon {
  flex-shrink: 0;
}
.broca-turn-card__user-content {
  flex: 1;
  min-width: 0;
}
.broca-turn-card__user-item + .broca-turn-card__user-item {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--broca-color-border);
}
.broca-turn-card__user-text {
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: break-word;
}
/* Agent-authored user message: visually separated from real human input */
.broca-turn-card__user-pane--agent {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px dashed var(--broca-color-border);
  background: var(--broca-color-surface-raised);
}
.broca-turn-card__agent-label {
  font-weight: 500;
  color: var(--broca-color-fg-muted);
  margin-bottom: 2px;
}
.broca-turn-card__user-text--clamped {
  max-height: 4.5em;
  overflow: hidden;
  position: relative;
}
.broca-turn-card__user-text--clamped::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2em;
  background: linear-gradient(transparent, var(--broca-color-surface));
  pointer-events: none;
}
.broca-turn-card__user-files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  align-items: center;
}
.broca-turn-card__file-thumb-button {
  display: inline-flex;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
  border-radius: 6px;
}
.broca-turn-card__file-thumb-button:focus-visible {
  outline: var(--broca-focus-ring);
}
@media (hover: hover) {
  .broca-turn-card__file-thumb-button:hover .broca-turn-card__file-thumb {
    border-color: var(--broca-color-primary);
  }
}
.broca-turn-card__file-thumb {
  max-width: 160px;
  max-height: 100px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 6px;
  border: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
}
.broca-turn-card__file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--broca-color-surface-raised);
  border: 1px solid var(--broca-color-border);
  border-radius: 4px;
  color: var(--broca-color-fg-muted);
}

/* Execution summary */
.broca-turn-card__summary-title {
  color: var(--broca-color-fg-muted);
  font-weight: 500;
  margin-bottom: 6px;
}
.broca-turn-card__summary-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.broca-turn-card__summary-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.broca-turn-card__summary-label {
  color: var(--broca-color-fg);
  flex-shrink: 0;
  min-width: 64px;
}
.broca-turn-card__summary-value {
  color: var(--broca-color-fg-muted);
  word-break: break-word;
}

/* TODO list */
.broca-turn-card__todo-section {
  flex-direction: column;
}
.broca-turn-card__todo-list {
  padding: 6px 8px;
  border: 1px solid rgba(201, 168, 76, 0.25);
  border-radius: 4px;
  background: rgba(201, 168, 76, 0.06);
  margin-left: 20px;
}
.broca-turn-card__todo-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 4px;
  min-width: 0;
}
.broca-turn-card__todo-item:last-child {
  margin-bottom: 0;
}
.broca-turn-card__todo-icon {
  line-height: 1.5;
  flex-shrink: 0;
}
.broca-turn-card__todo-name {
  color: var(--broca-color-fg-muted);
  font-weight: 500;
  word-break: break-word;
}

/* Current call target path（原本错放在「执行摘要」里） */
.broca-turn-card__tool-file {
  min-width: 0;
  font-family: var(--broca-font-mono);
  color: var(--broca-color-fg-muted);
  /* 长绝对路径换行而不是撑宽卡片（移动端横向滚动条的教训）*/
  overflow-wrap: anywhere;
}

/* Changed files */
.broca-turn-card__changed-files-summary {
  cursor: pointer;
  user-select: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
}
@media (hover: hover) {
  .broca-turn-card__changed-files-summary:hover {
    opacity: 0.8;
  }
}
.broca-turn-card__cf-added {
  color: #16a34a;
  font-weight: 600;
}
.broca-turn-card__cf-deleted {
  color: #dc2626;
  font-weight: 600;
}
.broca-turn-card__cf-modified {
  color: #ca8a04;
  font-weight: 600;
}
.broca-turn-card__cf-expand-icon {
  font-size: 10px;
  margin-left: 4px;
  color: var(--broca-color-fg-muted);
}
.broca-turn-card__changed-files-detail {
  margin-top: 4px;
  padding: 6px 8px;
  border: 1px solid rgba(201, 168, 76, 0.25);
  border-radius: 4px;
  background: rgba(201, 168, 76, 0.06);
}
.broca-turn-card__cf-group {
  margin-bottom: 4px;
}
.broca-turn-card__cf-group:last-child {
  margin-bottom: 0;
}
.broca-turn-card__cf-group-label {
  font-weight: 600;
  margin-bottom: 2px;
}
.broca-turn-card__cf-added-label {
  color: #16a34a;
}
.broca-turn-card__cf-deleted-label {
  color: #dc2626;
}
.broca-turn-card__cf-modified-label {
  color: #ca8a04;
}
.broca-turn-card__cf-file {
  padding: 1px 0 1px 8px;
  font-family: var(--broca-font-mono);
}
.broca-turn-card__cf-file-link {
  cursor: pointer;
  text-decoration: none;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  color: inherit;
  border-bottom: 1px dashed currentColor;
}
@media (hover: hover) {
  .broca-turn-card__cf-file-link:hover {
    opacity: 0.7;
  }
}

/* Final response */
.broca-turn-card__final-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.broca-turn-card__agent-icon {
  flex-shrink: 0;
  font-size: var(--broca-text-sm);
  margin-top: 2px;
}
.broca-turn-card__final-content {
  flex: 1;
  min-width: 0;
}
.broca-turn-card__final-markdown {
  word-wrap: break-word;
  overflow-wrap: break-word;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm);
  line-height: 1.6;
}
/* Markdown rhythm inside a 14px message body. Global h1–h6 are page-level
 * (36/30/24/20/18/16px) and `p`/`ul` carry a 1rem gap, which dwarfs chat text.
 * Re-scale here so a reply reads like chat, not like a docs page.
 * Keep in sync with MessageItem (明细 mode) — same numbers, same order. */
.broca-turn-card__final-markdown :deep(h1),
.broca-turn-card__final-markdown :deep(h2),
.broca-turn-card__final-markdown :deep(h3),
.broca-turn-card__final-markdown :deep(h4),
.broca-turn-card__final-markdown :deep(h5),
.broca-turn-card__final-markdown :deep(h6) {
  margin: 0.8em 0 0.4em;
  line-height: 1.35;
  font-weight: 600;
}
.broca-turn-card__final-markdown :deep(h1) {
  font-size: 1.25rem;
} /* 20px */
.broca-turn-card__final-markdown :deep(h2) {
  font-size: 1.125rem;
} /* 18px */
.broca-turn-card__final-markdown :deep(h3) {
  font-size: 1rem;
} /* 16px */
.broca-turn-card__final-markdown :deep(h4) {
  font-size: 0.9375rem;
} /* 15px */
.broca-turn-card__final-markdown :deep(h5),
.broca-turn-card__final-markdown :deep(h6) {
  font-size: 0.875rem;
} /* 14px = body */
.broca-turn-card__final-markdown :deep(> :first-child) {
  margin-top: 0;
}
.broca-turn-card__final-markdown :deep(p) {
  margin: 0 0 0.6em;
}
.broca-turn-card__final-markdown :deep(ul),
.broca-turn-card__final-markdown :deep(ol) {
  margin: 0 0 0.6em;
}
.broca-turn-card__final-markdown :deep(pre),
.broca-turn-card__final-markdown :deep(table),
.broca-turn-card__final-markdown :deep(blockquote) {
  margin: 0 0 0.6em;
}
/* Markdown tables must follow the theme AND stay inside the card. The Web base
 * layer painted `th` with light-only `--color-gray-*`, so the header row became a
 * white bar in dark mode; the VS Code webview has no table styles at all. Token
 * rules cover both hosts.
 * Auto table layout sizes columns from their content: a long inline-code token
 * (e.g. `actionsMode='menu'`) can push the table past the card edge even though
 * the surrounding body wraps text. Capping the table to its container and
 * letting cells (including `code`) wrap keeps long tables readable in Web and
 * the webview. Keep in sync with MessageItem. */
.broca-turn-card__final-markdown :deep(table) {
  border-collapse: collapse;
  width: 100%;
  max-width: 100%;
}
.broca-turn-card__final-markdown :deep(th),
.broca-turn-card__final-markdown :deep(td) {
  padding: var(--broca-space-2) var(--broca-space-3);
  text-align: left;
  border-bottom: 1px solid var(--broca-color-border);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.broca-turn-card__final-markdown :deep(td code),
.broca-turn-card__final-markdown :deep(th code) {
  overflow-wrap: anywhere;
  word-break: break-word;
}
/* 窄屏不要靠无限换行来塞进表格：那样长英文 token 会一个字母一行。
 * 给每列留最小宽度，超出的宽度在卡片内横向滑动（页面本身不溢出）。Keep in sync with MessageItem. */
@media (max-width: 640px) {
  .broca-turn-card__final-markdown :deep(table) {
    display: block;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
    scrollbar-color: var(--broca-color-border) transparent;
  }
  .broca-turn-card__final-markdown :deep(table)::-webkit-scrollbar {
    height: 6px;
  }
  .broca-turn-card__final-markdown :deep(table)::-webkit-scrollbar-thumb {
    background: var(--broca-color-border);
    border-radius: 999px;
  }
  .broca-turn-card__final-markdown :deep(th),
  .broca-turn-card__final-markdown :deep(td) {
    min-width: 11rem;
  }
}
/* 代码块自己横向滚动（与上面的表格同一套细滚动条）。
 * 之前没有任何 `pre` 规则：`<pre>` 默认 `white-space: pre` + `overflow: visible`，
 * 一个长行（长 URL、压缩后的 JSON、一长串 token）就把内容撑到 1000px+；由于
 * `.broca-message-list` 是 `overflow-y: auto`（按规范 `overflow-x` 会被计算成
 * `auto`），真正滚起来的是**整个会话列表**——移动端那条横向滚动条就是这么来的。
 * 现在溢出留在代码块内部。Keep in sync with MessageItem. */
.broca-turn-card__final-markdown :deep(pre) {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: var(--broca-color-border) transparent;
}
.broca-turn-card__final-markdown :deep(pre)::-webkit-scrollbar {
  height: 6px;
}
.broca-turn-card__final-markdown :deep(pre)::-webkit-scrollbar-thumb {
  background: var(--broca-color-border);
  border-radius: 999px;
}
.broca-turn-card__final-markdown :deep(th) {
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  font-weight: 600;
}
.broca-turn-card__final--clamped {
  max-height: calc(1.5em * 25);
  overflow: hidden;
  position: relative;
}
.broca-turn-card__final--clamped::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 3em;
  background: linear-gradient(transparent, var(--broca-color-surface));
  pointer-events: none;
}

/* Current tool call */
.broca-turn-card__tool-call {
  display: flex;
  align-items: center;
  flex-wrap: wrap; /* 目标路径太长时换到下一行，而不是挤压工具名 */
  gap: 4px;
  padding: 4px 8px;
  margin-top: 8px;
  background: rgba(201, 168, 76, 0.1);
  border: 1px solid rgba(201, 168, 76, 0.25);
  border-radius: 6px;
}
.broca-turn-card__tool-pulse {
  animation: broca-pulse-dot 1.5s ease-in-out infinite;
}
.broca-turn-card__tool-label {
  color: var(--broca-color-fg-muted);
}
.broca-turn-card__tool-name {
  font-weight: 600;
}

/* Reasoning */
.broca-turn-card__reasoning {
  margin-top: 8px;
}
.broca-turn-card__reasoning-dots {
  animation: broca-pulse-dot 1.5s ease-in-out infinite;
}
.broca-turn-card__reasoning-content {
  margin-top: 6px;
  padding: 8px 12px;
  border-left: 3px solid var(--broca-color-warning);
  border-radius: 4px;
}
.broca-turn-card__reasoning-text {
  margin: 0;
  font-family: var(--broca-font-mono);
  font-size: 11px;
  color: var(--broca-color-warning);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
}

/* Footer */
.broca-turn-card__footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
.broca-turn-card__footer:empty {
  display: none;
}

/* 展开/收起、思考、变更文件等内联切换按钮：点击后不再画焦点框（同 MessageItem）。 */
.broca-turn-card :deep(.ui-button--focus) {
  box-shadow: none;
}

/* 窄屏正文略缩小（14 → 13px），标题同步收一档；宽屏保持原有排版。Keep in sync with MessageItem. */
@media (max-width: 640px) {
  .broca-turn-card__final-markdown {
    font-size: 0.8125rem;
    line-height: 1.55;
  }
  .broca-turn-card__final-markdown :deep(h1) {
    font-size: 1.125rem;
  }
  .broca-turn-card__final-markdown :deep(h2) {
    font-size: 1rem;
  }
  .broca-turn-card__final-markdown :deep(h3) {
    font-size: 0.9375rem;
  }
  .broca-turn-card__final-markdown :deep(h4) {
    font-size: 0.875rem;
  }
  .broca-turn-card__final-markdown :deep(h5),
  .broca-turn-card__final-markdown :deep(h6) {
    font-size: 0.8125rem;
  }
}
</style>
