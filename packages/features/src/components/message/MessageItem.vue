<script setup lang="ts">
import { computed, ref, useSlots } from 'vue'
import type { Message, MessageFileRef } from '@broca/protocol'
import { UiButton, UiTag, confirm, isRealHover } from '@broca/ui'
import type { DisplayMode } from '../../stores/preferences.ts'
import {
  DEFAULT_TOOL_DISPLAY,
  DIFF_PREVIEW_LINES,
  LONG_USER_CHARS,
  errorSeverity,
  fileIcon,
  formatFileSize,
  formatJson,
  formatMessageTime,
  messageIcon,
  messageKind,
  messageText,
  parseToolArgs,
  reasoningText,
  isAgentUserMessage,
  renderSafeMarkdown,
  senderLabel,
  toolDiff,
  toolFilePath,
  toolResultText,
  toolStatus,
  userFiles,
} from './messageModel.ts'
import { vMath } from './mathHydration.ts'

import type { MessageAction, ToolDisplayOptions } from './messageModel.ts'
import { resolveMediaUrl, useMediaBase } from './mediaUrl.ts'
import { imageGallery, isImageAttachment } from './imageGallery.ts'
import ImageLightbox from './ImageLightbox.vue'

const props = withDefaults(
  defineProps<{
    message: Message
    displayMode?: DisplayMode
    /** User text longer than this is visually clamped behind an expand toggle (300 in main). */
    maxUserChars?: number
    showActions?: boolean
    /** Built-in action menu entries; hosts can add their own via the `message-actions` slot. */
    actions?: readonly MessageAction[]
    /** `menu` renders a toggle + dropdown, `inline` renders buttons (legacy Web/VS Code hover buttons). */
    actionsMode?: 'inline' | 'menu'
    actionsVisibility?: 'always' | 'hover' | 'never'
    toolSections?: ToolDisplayOptions
    diffPreviewLines?: number
    /** Host-provided sender label resolver (takes precedence over the shared resolver). */
    resolveSenderName?: (message: Message) => string
    /** `agent_id → display name`; used by the shared sender resolver. */
    agentNames?: Record<string, string>
    /** Target agent used to decide whether a user message is a mention (`You → @Agent`). */
    currentAgentId?: string
    /** Undo gating context (main: connected + session + alive runner + not orchestration). */
    connected?: boolean
    runnerAlive?: boolean
    sessionId?: string
    isOrchestration?: boolean
    /**
     * Detail-mode gate: the message belongs to a turn that is still running.
     * Undoing mid-run is invalid (the turn has not settled), so hide the entry —
     * parity with `TurnCard` (which only allows undo for completed / error turns).
     */
    undoDisabled?: boolean
  }>(),
  {
    displayMode: 'detail',
    maxUserChars: LONG_USER_CHARS,
    showActions: false,
    actionsMode: 'inline',
    actionsVisibility: 'always',
    toolSections: () => DEFAULT_TOOL_DISPLAY,
    diffPreviewLines: DIFF_PREVIEW_LINES,
    resolveSenderName: undefined,
    agentNames: () => ({}),
    currentAgentId: '',
    connected: false,
    runnerAlive: true,
    sessionId: '',
    isOrchestration: false,
    undoDisabled: false,
  },
)

const emit = defineEmits<{
  action: [message: Message, action: string]
  /** Undo request after the user confirmed it (host performs the realtime call). */
  undo: [message: Message, level: 'turn' | 'step']
  /** Host opens the file-preview modal for a user attachment. */
  previewFile: [file: MessageFileRef]
}>()

const slots = useSlots()
const userExpanded = ref(false)
const hovered = ref(false)
const menuOpen = ref(false)
const paramsOverride = ref<boolean | null>(null)
const resultOverride = ref<boolean | null>(null)
const diffOpen = ref(false)
const diffAllLines = ref(false)
const reasoningOpen = ref(false)

const kind = computed(() => messageKind(props.message))
const fullText = computed(() => messageText(props.message))
const html = computed(() => renderSafeMarkdown(fullText.value))
const severity = computed(() => errorSeverity(props.message))
const isConcise = computed(() => props.displayMode === 'concise')
/**
 * 错误消息在简洁模式下也按详细模式的样式渲染（两边长得一模一样）：
 * 错误靠 ⚠️ 图标 + 红色强调条 + 居中的红字已经能一眼认出，再叠一个英文 kind 标签
 * （`error`）反而和详细模式不一致；时间戳同理要保留。
 * 其余 kind（user/agent/tool/system）在简洁时间线里仍用 kind 标签区分。
 */
const rendersLikeDetail = computed(() => kind.value === 'error')

// ===== User message folding (main: 300-char threshold, visual clamp) =====
const userIsLong = computed(() => kind.value === 'user' && fullText.value.length > Math.max(1, props.maxUserChars))
const userClamped = computed(() => userIsLong.value && !userExpanded.value)

// ===== Sender / icon / time =====
const sender = computed(() => {
  if (props.resolveSenderName) {
    const name = props.resolveSenderName(props.message)
    if (name) return name
  }
  return senderLabel(props.message, kind.value, {
    agentNames: props.agentNames,
    currentAgentId: props.currentAgentId,
  })
})
const icon = computed(() =>
  kind.value === 'user' && isAgentUserMessage(props.message)
    ? '🤖'
    : messageIcon(kind.value, toolStatus(props.message)),
)
const time = computed(() => formatMessageTime(props.message.timestamp))

// ===== Actions =====
const actions = computed<readonly MessageAction[]>(
  () => props.actions ?? (props.showActions ? [{ id: 'copy', label: 'Copy' }] : []),
)
const undoable = computed(() => ['user_message', 'tool_call', 'agent_response'].includes(props.message.message_type))
const undoLevel = computed<'turn' | 'step'>(() => (props.message.message_type === 'user_message' ? 'turn' : 'step'))
const canUndo = computed(
  () =>
    undoable.value &&
    props.connected &&
    Boolean(props.sessionId) &&
    props.runnerAlive &&
    !props.isOrchestration &&
    !props.undoDisabled,
)
const hasActions = computed(() => actions.value.length > 0 || canUndo.value || Boolean(slots['message-actions']))

// ===== Reasoning (思考) =====
const hasReasoning = computed(() => kind.value === 'agent' && reasoningText(props.message).length > 0)
const reasoning = computed(() => reasoningText(props.message))

// ===== User file attachments =====
const files = computed(() => (kind.value === 'user' ? userFiles(props.message) : []))
const recoveryHint = computed(() => {
  const hint = props.message.data?.recovery_hint
  return typeof hint === 'string' ? hint : ''
})

// ===== Tool-call payload =====
const toolName = computed(() => String(props.message.data?.tool_name ?? props.message.data?.name ?? 'default'))
const toolArgs = computed(() =>
  formatJson(props.message.data?.arguments ?? props.message.data?.parameters ?? props.message.data?.args),
)
const toolArgsObject = computed(() => parseToolArgs(props.message))
const toolPath = computed(() => toolFilePath(props.message))
const toolState = computed(() => toolStatus(props.message))
const toolResult = computed(() => toolResultText(props.message))
const diff = computed(() => toolDiff(props.message))
const toolOptions = computed(() => ({ ...DEFAULT_TOOL_DISPLAY, ...props.toolSections }))
const showParameters = computed(
  () => !toolOptions.value.hideParameters.includes(toolName.value) && Boolean(toolArgs.value),
)
const showResult = computed(() => Boolean(toolResult.value) && !toolOptions.value.hideResult.includes(toolName.value))
const paramsExpanded = computed(
  () => paramsOverride.value ?? toolOptions.value.expandParameters.includes(toolName.value),
)
const resultExpanded = computed(() => resultOverride.value ?? toolOptions.value.expandResult.includes(toolName.value))
const visibleDiffLines = computed(() => {
  const lines = diff.value?.lines ?? []
  return diffAllLines.value ? lines : lines.slice(0, Math.max(1, props.diffPreviewLines))
})
const hiddenDiffLines = computed(() => Math.max(0, (diff.value?.lines.length ?? 0) - visibleDiffLines.value.length))

const actionScope = computed(() => ({
  message: props.message,
  kind: kind.value,
  actions: actions.value,
  hovered: hovered.value,
  menuOpen: menuOpen.value,
  canUndo: canUndo.value,
  requestUndo,
  toggleMenu,
  act,
}))
const toolScope = computed(() => ({
  message: props.message,
  toolName: toolName.value,
  arguments: toolArgs.value,
  parsedArguments: toolArgsObject.value,
  result: toolResult.value,
  status: toolState.value,
  path: toolPath.value,
  diff: diff.value,
  paramsExpanded: paramsExpanded.value,
  resultExpanded: resultExpanded.value,
  act,
}))

function act(action: string): void {
  emit('action', props.message, action)
  menuOpen.value = false
}

/** Confirmation mirrors main's per-message `ElMessageBox.confirm` (shared UiConfirm host). */
async function requestUndo(): Promise<void> {
  if (!canUndo.value) return
  const message = undoLevel.value === 'turn' ? '确定要撤销此操作（整轮）吗？' : '确定要撤销到这一步吗？'
  const confirmed = await confirm(message, '确认撤销', { confirmText: '确定撤销' })
  if (confirmed) emit('undo', props.message, undoLevel.value)
}

/**
 * 预览用的展示 URL：后端的本地文件地址是 API 相对路径（`/api/files/raw?path=`），
 * 必须按宿主 base 解析后才能打开（Web 同源；VS Code 需要后端 origin）。
 */
const mediaBase = useMediaBase()

/**
 * 图片附件 → 共享放大预览；其它附件仍交给宿主预览（Web 打开新标签 / VS Code 打开编辑器）。
 * 这样「点图片放大」在两端是同一份实现，宿主不需要任何额外代码。
 */
const imageFiles = computed(() => imageGallery(files.value, mediaBase))
const galleryIndexOf = computed(() => new Map(imageFiles.value.map((image, index) => [image.fileIndex, index])))
const previewIndex = ref<number | null>(null)

function onFileClick(file: MessageFileRef, index: number): void {
  const galleryIndex = galleryIndexOf.value.get(index)
  if (galleryIndex !== undefined) {
    previewIndex.value = galleryIndex
    return
  }
  emit('previewFile', { ...file, url: resolveMediaUrl(file.url, mediaBase) })
}

function toggleMenu(): void {
  menuOpen.value = !menuOpen.value
}
function toggleUserExpanded(): void {
  userExpanded.value = !userExpanded.value
}

function toggleParameters(): void {
  paramsOverride.value = !paramsExpanded.value
}

function toggleResult(): void {
  resultOverride.value = !resultExpanded.value
}

function toggleDiff(): void {
  diffOpen.value = !diffOpen.value
}

function toggleAllDiffLines(): void {
  diffAllLines.value = true
}
</script>

<template>
  <article
    class="broca-message"
    :class="[`broca-message--${kind}`, { 'broca-message--concise': isConcise && !rendersLikeDetail }]"
    :data-message-kind="kind"
    :data-message-id="message.message_id"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
  >
    <header v-if="kind !== 'system'" class="broca-message__head">
      <span class="broca-message__icon" aria-hidden="true" data-testid="message-icon">{{ icon }}</span>
      <UiTag v-if="isConcise && !rendersLikeDetail" size="small" :type="kind === 'error' ? 'danger' : 'info'">
        {{ kind }}
      </UiTag>
      <span class="broca-message__sender" data-testid="message-sender">{{ sender }}</span>
      <time v-if="!isConcise || rendersLikeDetail" class="broca-message__time" data-testid="message-time">{{
        time
      }}</time>

      <div
        v-if="hasActions"
        class="broca-message__actions"
        :class="{ 'broca-message__actions--hover': actionsVisibility === 'hover' && !hovered }"
        data-testid="message-actions"
      >
        <template v-if="actionsMode === 'menu'">
          <UiButton size="small" text data-testid="message-action-menu" :aria-expanded="menuOpen" @click="toggleMenu">
            ⋯ {{ isConcise ? '' : 'Actions' }}
          </UiButton>
          <div v-if="menuOpen" class="broca-message__action-menu" role="menu" data-testid="message-action-list">
            <UiButton
              v-for="action in actions"
              :key="action.id"
              size="small"
              text
              role="menuitem"
              :disabled="action.disabled"
              :data-testid="`message-action-${action.id}`"
              @click="act(action.id)"
              >{{ action.label }}</UiButton
            >
            <UiButton
              v-if="canUndo"
              size="small"
              text
              role="menuitem"
              data-testid="message-action-undo"
              title="撤销此操作"
              @click="requestUndo"
              >↩️ 撤销</UiButton
            >
          </div>
        </template>
        <template v-else>
          <UiButton
            v-for="action in actions"
            :key="action.id"
            size="small"
            text
            :disabled="action.disabled"
            :data-testid="`message-action-${action.id}`"
            @click="act(action.id)"
            >{{ action.label }}</UiButton
          >
          <UiButton
            v-if="canUndo"
            size="small"
            text
            data-testid="message-action-undo"
            title="撤销此操作"
            @click="requestUndo"
            >↩️ 撤销</UiButton
          >
        </template>
        <!-- Host extras stay additive so built-in undo can never be shadowed. -->
        <slot name="message-actions" v-bind="actionScope" />
      </div>
    </header>

    <!-- Reasoning (思考) for agent responses -->
    <div v-if="hasReasoning" class="broca-message__reasoning">
      <UiButton
        size="small"
        text
        :aria-expanded="reasoningOpen"
        data-testid="toggle-reasoning"
        @click="reasoningOpen = !reasoningOpen"
      >
        <span class="broca-message__reasoning-caret">{{ reasoningOpen ? '▼' : '▶' }}</span>
        <span class="broca-message__reasoning-label">思考</span>
      </UiButton>
      <pre v-if="reasoningOpen" class="broca-message__reasoning-text" data-testid="reasoning-content">{{
        reasoning
      }}</pre>
    </div>

    <div v-if="kind === 'tool'" class="broca-message__tool" data-testid="tool-call">
      <div class="broca-message__tool-head">
        <strong>{{ toolName }}</strong>
        <!-- 状态由头部图标（🔧⏳/🔧✅/🔧❌）表达，不再重复显示文字状态。 -->
        <span v-if="toolPath" class="broca-message__tool-path" data-testid="tool-path">{{ toolPath }}</span>
      </div>

      <!-- Hosts may fully customise a tool via the `tool-<name>` slot; the fallback is the
           generic parameters/result/diff rendering (per-tool exceptions via `toolSections`). -->
      <slot :name="`tool-${toolName}`" v-bind="toolScope">
        <div v-if="showParameters" class="broca-message__tool-section" data-testid="tool-parameters">
          <UiButton size="small" text :aria-expanded="paramsExpanded" @click="toggleParameters">
            {{ paramsExpanded ? '▼' : '▶' }} 参数
          </UiButton>
          <pre v-if="paramsExpanded" class="broca-message__tool-json" data-testid="tool-args">{{ toolArgs }}</pre>
        </div>

        <div v-if="showResult" class="broca-message__tool-section" data-testid="tool-result">
          <UiButton size="small" text :aria-expanded="resultExpanded" @click="toggleResult">
            {{ resultExpanded ? '▼' : '▶' }} 结果
          </UiButton>
          <pre v-if="resultExpanded" class="broca-message__tool-json" data-testid="tool-result-text">{{
            toolResult
          }}</pre>
        </div>

        <div v-if="diff" class="broca-message__diff" data-testid="tool-diff">
          <slot
            name="diff-viewer"
            :message="message"
            :tool-name="toolName"
            :diff="diff"
            :expanded="diffOpen"
            :toggle="toggleDiff"
          >
            <UiButton size="small" text :aria-expanded="diffOpen" data-testid="toggle-tool-diff" @click="toggleDiff">
              {{ diffOpen ? '▼ Hide diff' : '▶ Show diff' }}
            </UiButton>
            <div v-if="diffOpen" class="broca-message__diff-lines">
              <div
                v-for="(line, index) in visibleDiffLines"
                :key="`${index}-${line.content}`"
                class="broca-message__diff-line"
                :class="`broca-message__diff-line--${line.type}`"
              >
                {{ line.content }}
              </div>
              <UiButton
                v-if="hiddenDiffLines"
                size="small"
                link
                data-testid="expand-tool-diff"
                @click="toggleAllDiffLines"
              >
                Show all {{ diff.lines.length }} lines
              </UiButton>
            </div>
          </slot>
        </div>
      </slot>
    </div>

    <!-- User message: plain text (no markdown) + file attachments -->
    <div v-else-if="kind === 'user'" class="broca-message__user">
      <pre
        class="broca-message__user-text"
        :class="{ 'broca-message__user-text--clamped': userClamped }"
        data-testid="user-message-text"
        >{{ fullText }}</pre>
      <UiButton
        v-if="userIsLong"
        size="small"
        link
        data-testid="expand-message"
        :aria-expanded="userExpanded"
        @click="toggleUserExpanded"
        >{{ userExpanded ? '收起 ▲' : '展开 ▼' }}</UiButton
      >

      <div v-if="files.length" class="broca-message__user-files" data-testid="user-files">
        <div
          v-for="(file, index) in files"
          :key="`${file.name}-${index}`"
          class="broca-message__file-card"
          :data-testid="`user-file-${index}`"
          role="button"
          tabindex="0"
          @click="onFileClick(file, index)"
          @keydown.enter.prevent="onFileClick(file, index)"
          @keydown.space.prevent="onFileClick(file, index)"
        >
          <img
            v-if="isImageAttachment(file)"
            :src="resolveMediaUrl(file.url, mediaBase)"
            :alt="file.name"
            class="broca-message__file-thumb"
            :data-testid="`user-file-thumb-${index}`"
          />
          <span v-else class="broca-message__file-icon" aria-hidden="true">{{ fileIcon(file.type, file.name) }}</span>
          <div class="broca-message__file-info">
            <div class="broca-message__file-name">{{ file.name }}</div>
            <div v-if="formatFileSize(file.size) || file.type" class="broca-message__file-meta">
              <span v-if="formatFileSize(file.size)">{{ formatFileSize(file.size) }}</span>
              <span v-if="file.type" class="broca-message__file-type">{{ file.type }}</span>
            </div>
          </div>
          <span class="broca-message__file-eye" aria-hidden="true">👁️</span>
        </div>
      </div>
    </div>

    <!-- Error: content + severity + recovery hint -->
    <div
      v-else-if="kind === 'error'"
      class="broca-message__error"
      :class="severity ? `broca-message__error--${severity}` : undefined"
      role="alert"
      :data-severity="severity ?? undefined"
    >
      <UiTag v-if="severity" size="small" :type="severity === 'critical' ? 'danger' : 'warning'">
        {{ severity === 'critical' ? '严重' : '警告' }}
      </UiTag>
      <pre class="broca-message__error-text" data-testid="error-text">{{ fullText }}</pre>
      <div v-if="recoveryHint" class="broca-message__recovery-hint" data-testid="recovery-hint">
        💡 {{ recoveryHint }}
      </div>
    </div>

    <!-- Agent response / system / command_result: markdown -->
    <div v-else class="broca-message__body" data-testid="message-body" v-html="html" v-math />
    <!-- 共享图片放大预览（点击图片附件打开） -->
    <ImageLightbox v-model:index="previewIndex" :images="imageFiles" />
  </article>
</template>

<style scoped>
/* Detail mode renders one row per message, so each row is its own card (main parity:
 * `padding: 10px 14px; border-radius: 8px` + a 4px left accent). Without the border the
 * rows share the list background and neighbouring messages look like one block. */
.broca-message {
  padding: 10px 14px;
  margin-bottom: var(--broca-space-2);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-left: 4px solid var(--broca-color-border);
  /* The card must never grow to its table's content width (the table scrolls instead). */
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  transition: border-color var(--broca-transition-fast);
}
@media (hover: hover) {
  /* Hover marks the row without stealing the per-kind left accent. */
  .broca-message:hover {
    border-top-color: var(--broca-color-primary);
    border-right-color: var(--broca-color-primary);
    border-bottom-color: var(--broca-color-primary);
  }
}
/* Per-kind accents mirror the turn card (user grey / agent blue / tool amber / error red). */
.broca-message--user {
  background: var(--broca-color-surface-raised);
  border-left-color: var(--broca-color-fg-muted);
}
.broca-message--agent {
  border-left-color: var(--broca-color-primary);
}
.broca-message--tool {
  border-left-color: var(--broca-color-warning);
}
.broca-message--error {
  border-left-color: var(--broca-color-danger);
  color: var(--broca-color-danger);
  text-align: center;
}
.broca-message--system {
  border-left-width: 1px;
  color: var(--broca-color-fg-muted);
  text-align: center;
}
/* Detail mode only: user rows nudge right, agent rows nudge left, so the direction of a
 * message reads at a glance (the concise timeline is handled by the turn card). */
.broca-message--user:not(.broca-message--concise) {
  margin-left: var(--broca-space-2);
}
.broca-message--agent:not(.broca-message--concise) {
  margin-right: var(--broca-space-2);
}
.broca-message__head {
  display: flex;
  gap: var(--broca-space-2);
  align-items: center;
  margin-bottom: var(--broca-space-2);
}
.broca-message__icon {
  font-size: 1.05rem;
}
.broca-message__sender {
  margin-right: auto;
  min-width: 0;
  font-weight: 600;
  font-size: var(--broca-text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-message__time {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-message__body,
.broca-message__error {
  overflow-wrap: anywhere;
  white-space: normal;
}
/* Body text matches 简洁 mode (`--broca-text-sm` = 14px). It used to inherit the 16px
 * page base, which made the same reply look bigger after switching modes. */
.broca-message__body {
  font-size: var(--broca-text-sm);
  line-height: 1.6;
}
/* Markdown rhythm inside a 14px message body. Global h1–h6 are page-level
 * (36/30/24/20/18/16px) and `p`/`ul` carry a 1rem gap, which dwarfs chat text.
 * Re-scale here so a reply reads like chat, not like a docs page.
 * Keep in sync with TurnCard (简洁 mode) — same numbers, same order. */
.broca-message__body :deep(h1),
.broca-message__body :deep(h2),
.broca-message__body :deep(h3),
.broca-message__body :deep(h4),
.broca-message__body :deep(h5),
.broca-message__body :deep(h6) {
  margin: 0.8em 0 0.4em;
  line-height: 1.35;
  font-weight: 600;
}
.broca-message__body :deep(h1) {
  font-size: 1.25rem;
} /* 20px */
.broca-message__body :deep(h2) {
  font-size: 1.125rem;
} /* 18px */
.broca-message__body :deep(h3) {
  font-size: 1rem;
} /* 16px */
.broca-message__body :deep(h4) {
  font-size: 0.9375rem;
} /* 15px */
.broca-message__body :deep(h5),
.broca-message__body :deep(h6) {
  font-size: 0.875rem;
} /* 14px = body */
.broca-message__body :deep(> :first-child) {
  margin-top: 0;
}
.broca-message__body :deep(p) {
  margin: 0 0 0.6em;
}
.broca-message__body :deep(ul),
.broca-message__body :deep(ol) {
  margin: 0 0 0.6em;
}
.broca-message__body :deep(pre),
.broca-message__body :deep(table),
.broca-message__body :deep(blockquote) {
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
 * the webview. Keep in sync with TurnCard. */
.broca-message__body :deep(table) {
  border-collapse: collapse;
  width: 100%;
  max-width: 100%;
}
.broca-message__body :deep(th),
.broca-message__body :deep(td) {
  padding: var(--broca-space-2) var(--broca-space-3);
  text-align: left;
  border-bottom: 1px solid var(--broca-color-border);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.broca-message__body :deep(td code),
.broca-message__body :deep(th code) {
  overflow-wrap: anywhere;
  word-break: break-word;
}
/* 窄屏不要靠无限换行来塞进表格：那样长英文 token 会一个字母一行。
 * 给每列留最小宽度，超出的宽度在卡片内横向滑动（页面本身不溢出）。 */
@media (max-width: 640px) {
  .broca-message__body :deep(table) {
    display: block;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
    scrollbar-color: var(--broca-color-border) transparent;
  }
  .broca-message__body :deep(table)::-webkit-scrollbar {
    height: 6px;
  }
  .broca-message__body :deep(table)::-webkit-scrollbar-thumb {
    background: var(--broca-color-border);
    border-radius: 999px;
  }
  .broca-message__body :deep(th),
  .broca-message__body :deep(td) {
    min-width: 11rem;
  }
}
/* 代码块自己横向滚动（与表格同一套细滚动条），别把 `.broca-message-list`
 * （`overflow-y:auto` ⇒ `overflow-x` 计算为 `auto`）变成整页横向滚动。
 * Keep in sync with TurnCard. */
.broca-message__body :deep(pre) {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: var(--broca-color-border) transparent;
}
.broca-message__body :deep(pre)::-webkit-scrollbar {
  height: 6px;
}
.broca-message__body :deep(pre)::-webkit-scrollbar-thumb {
  background: var(--broca-color-border);
  border-radius: 999px;
}
.broca-message__body :deep(th) {
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  font-weight: 600;
}
.broca-message__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-message__actions--hover {
  opacity: 0;
}
.broca-message__actions--hover:focus-within {
  opacity: 1;
}

@media (hover: hover) {
  .broca-message:hover .broca-message__actions--hover {
    opacity: 1;
  }
}
/* 触摸设备没有 hover：操作区不能继续躲在 hover 后面，否则手指永远点不到。 */
@media (hover: none) {
  .broca-message__actions--hover {
    opacity: 1;
  }
}
.broca-message__action-menu {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

/* Reasoning */
.broca-message__reasoning {
  margin: var(--broca-space-1) 0;
}
.broca-message__reasoning-caret {
  margin-right: 2px;
}
.broca-message__reasoning-label {
  font-size: var(--broca-text-xs);
}
.broca-message__reasoning-text {
  margin: 4px 0 0;
  padding: 8px 10px;
  border-left: 3px solid var(--broca-color-warning);
  background: var(--broca-color-surface-raised);
  border-radius: 4px;
  font-family: var(--broca-font-mono);
  font-size: 11px;
  color: var(--broca-color-warning);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
  max-height: 16rem;
  overflow: auto;
}

/* User message */
.broca-message__user-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  font-size: var(--broca-text-sm);
  line-height: 1.6;
}
.broca-message__user-text--clamped {
  max-height: 4.5em;
  overflow: hidden;
  position: relative;
}
.broca-message__user-text--clamped::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2em;
  background: linear-gradient(transparent, var(--broca-color-surface-raised));
  pointer-events: none;
}
.broca-message__user-files {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  margin-top: var(--broca-space-2);
}
.broca-message__file-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.2s ease;
}
@media (hover: hover) {
  .broca-message__file-card:hover {
    background: var(--broca-color-surface-raised);
  }
}
.broca-message__file-icon {
  font-size: 1.4rem;
}
/* 图片附件：小缩略图代替 emoji（点击放大，与 TurnCard 缩略图一致）。 */
.broca-message__file-thumb {
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  cursor: zoom-in;
}
.broca-message__file-info {
  flex: 1;
  min-width: 0;
}
.broca-message__file-name {
  font-size: var(--broca-text-sm);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-message__file-meta {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  display: flex;
  gap: 6px;
}
.broca-message__file-eye {
  opacity: 0.5;
}

/* Tool call */
.broca-message__tool-head {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-message__tool-path {
  font-size: var(--broca-text-xs);
  overflow-wrap: anywhere;
  font-family: var(--broca-font-mono);
}
.broca-message__tool-section {
  margin-top: var(--broca-space-1);
}
.broca-message__tool-json,
.broca-message__file-content,
.broca-message__tool-result-pre {
  overflow: auto;
  max-height: 24rem;
  margin: 4px 0 0;
  padding: 8px;
  font-family: var(--broca-font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--broca-color-surface-raised);
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
}

/* diff lines (shared by edit_file + generic diff) */
.broca-message__diff {
  margin-top: var(--broca-space-1);
}
.broca-message__diff-lines {
  margin-top: 4px;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-sm);
  max-height: 24rem;
  overflow: auto;
}
.broca-message__diff-line {
  padding: 0 var(--broca-space-2);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  white-space: pre-wrap;
}
.broca-message__diff-line--added {
  background: rgba(22, 163, 74, 0.16);
  box-shadow: inset 3px 0 0 var(--broca-color-success);
}
.broca-message__diff-line--removed {
  background: rgba(220, 38, 38, 0.16);
  box-shadow: inset 3px 0 0 var(--broca-color-danger);
}
/* Dark surfaces swallow the 16% tint: raise the fill so the two sides stay distinct. */
:root[data-broca-theme='dark'] .broca-message__diff-line--added,
:root[data-broca-theme='vscode-follow'] .broca-message__diff-line--added {
  background: rgba(52, 211, 153, 0.3);
}
:root[data-broca-theme='dark'] .broca-message__diff-line--removed,
:root[data-broca-theme='vscode-follow'] .broca-message__diff-line--removed {
  background: rgba(248, 113, 113, 0.3);
}

/* error */
.broca-message__error--warning {
  color: var(--broca-color-warning);
}
.broca-message__error--critical {
  color: var(--broca-color-danger);
}
.broca-message__error-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--broca-text-sm);
  line-height: 1.6;
}
.broca-message__recovery-hint {
  margin-top: 6px;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}

/* 展开/收起、参数、结果、思考、Show diff 等内联切换按钮：点击后不再画焦点框。
 * 它们视觉上无边框，鼠标点击产生的 focus ring 只会被误读成「突然多出一个框」。 */
.broca-message :deep(.ui-button--focus) {
  box-shadow: none;
}

/* 窄屏正文略缩小（14 → 13px），标题同步收一档；宽屏保持原有排版。 */
@media (max-width: 640px) {
  .broca-message__body {
    font-size: 0.8125rem;
    line-height: 1.55;
  }
  .broca-message__body :deep(h1) {
    font-size: 1.125rem;
  }
  .broca-message__body :deep(h2) {
    font-size: 1rem;
  }
  .broca-message__body :deep(h3) {
    font-size: 0.9375rem;
  }
  .broca-message__body :deep(h4) {
    font-size: 0.875rem;
  }
  .broca-message__body :deep(h5),
  .broca-message__body :deep(h6) {
    font-size: 0.8125rem;
  }
}
</style>
