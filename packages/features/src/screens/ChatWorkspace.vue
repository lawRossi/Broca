<script setup lang="ts">
import type { Agent, Message, MessageFileRef, Session, StoragePort } from '@broca/protocol'
import { computed } from 'vue'
import { UiButton } from '@broca/ui'
import ChatInput from '../components/input/ChatInput.vue'
import type { AttachmentAdapter, UploadedFileData } from '../components/input/attachment.ts'
import type { CompletionSource } from '../components/input/completion.ts'
import MessageList from '../components/message/MessageList.vue'
import AgentSidebar from '../components/session/AgentSidebar.vue'
import ChatInfoSidebar from '../components/session/ChatInfoSidebar.vue'
import type { DisplayMode } from '../stores/preferences.ts'
import type { TurnSummary } from '../stores/turnsSlice.ts'
import { askUser, todoItems, writeFileContent } from '../components/message/messageModel.ts'
import type { NavigationPort } from '../navigation'
import ExtensionSlot from '../extensions/ExtensionSlot.vue'
import { useScreenNavigation } from './navigation'

const props = withDefaults(
  defineProps<{
    messages: readonly Message[]
    turns?: readonly TurnSummary[]
    agents?: readonly Agent[]
    session?: Session
    displayMode?: DisplayMode
    mobile?: boolean
    busy?: boolean
    connected?: boolean
    connecting?: boolean
    input?: string
    /** Initial loading state for full-screen overlay. */
    loading?: boolean
    /** Runner process alive (disables input when false). */
    runnerAlive?: boolean
    /** Target agent name for input display. */
    targetAgent?: string
    /** Infinite scroll support. */
    hasMore?: boolean
    loadingMore?: boolean
    /** Redo affordance shown at the end of the message list. */
    showRedo?: boolean
    /** Whether auto-scroll to bottom is enabled. */
    autoScroll?: boolean
    navigation?: NavigationPort | null
    attachmentAdapter?: AttachmentAdapter
    /** Completion sources for @ agent, # file-path, / command autocomplete. */
    completionSources?: readonly CompletionSource[]
    /** Draft persistence bridge (keeps unsent input across SPA navigation). */
    draftStorage?: StoragePort
    draftKey?: string
    /** Session ID (for MessageList empty-state). */
    sessionId?: string
    /** Current target agent id (mention-aware sender labels). */
    currentAgentId?: string
    /** Agent-orchestration sessions disable per-message/turn undo. */
    isOrchestration?: boolean
    /** Mobile sidebar state. */
    showLeftSidebar?: boolean
    showRightSidebar?: boolean
    /**
     * 满高贴边布局（VS Code webview）：左右两侧栏直接贴窗口边缘、三栏之间只用
     * 1px 分隔线，没有卡片外边距。Web 端保持默认的卡片式留白布局。
     */
    flush?: boolean
    /**
     * 空状态页（VS Code 空会话面板用）：保留顶栏导航（☰ / 设置 / 简洁·明细 / 刷新），
     * 隐藏左右侧栏与输入框，正文交给 `no-session` 槽（居中提示 + 创建入口）。
     * 宿主不传这个槽时退回默认正文，避免白屏。
     * Web 不传该 prop（默认 `false`）→ 渲染结果与改动前完全一致。
     */
    noSession?: boolean
  }>(),
  {
    turns: () => [],
    agents: () => [],
    session: undefined,
    displayMode: 'detail',
    mobile: false,
    busy: false,
    connected: false,
    connecting: false,
    input: '',
    loading: false,
    runnerAlive: true,
    targetAgent: '',
    hasMore: false,
    loadingMore: false,
    showRedo: false,
    autoScroll: true,
    navigation: undefined,
    attachmentAdapter: undefined,
    completionSources: undefined,
    draftStorage: undefined,
    draftKey: undefined,
    sessionId: '',
    currentAgentId: '',
    isOrchestration: false,
    showLeftSidebar: true,
    showRightSidebar: true,
    flush: false,
    noSession: false,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  send: [value: string]
  /** Full send payload including uploaded attachments (supersedes `send`). */
  sendWithFiles: [payload: { text: string; files: readonly UploadedFileData[] }]
  stop: []
  'update:input': [value: string]
  toggleDisplayMode: []
  action: [message: Message, action: string]
  /** Confirmed undo for a single message (`turn` for user messages, `step` otherwise). */
  undo: [message: Message, level: 'turn' | 'step']
  /** Confirmed undo for a whole turn card. */
  undoTurn: [turn: TurnSummary]
  openDiff: [turnId: string, filePath: string]
  /** A user-message attachment was clicked; host opens its file preview. */
  previewFile: [file: MessageFileRef]
  /** Infinite scroll: load more history. */
  loadMore: []
  redo: []
  /** Mobile sidebar toggle. */
  toggleLeftSidebar: []
  toggleRightSidebar: []
}>()

const nav = useScreenNavigation(emit, props.navigation)

/** Tool renderings built into the shared screen; hosts may still override other `tool-*` slots. */
const BUILTIN_TOOL_SLOTS = new Set(['tool-ask_user', 'tool-todo_management', 'tool-edit_file', 'tool-write_file'])
type ToolScope = { message: Message }
/** Rich Q&A payload for an `ask_user` tool (shared by Web + VS Code). */
function askPayload(scope: ToolScope) {
  return askUser(scope.message) ?? { question: '', options: [], answer: '' }
}
function todosOf(scope: ToolScope) {
  return todoItems(scope.message)
}
function writeBody(scope: ToolScope) {
  return writeFileContent(scope.message)
}

/** Mobile: show left sidebar (full-screen overlay on mobile).
 * `display: hidden` is not a valid CSS value — browsers silently ignore it, which
 * left both full-screen overlays permanently visible on mobile. Use `none`. */
const showLeft = () => (props.mobile ? (props.showLeftSidebar ? 'flex' : 'none') : 'flex')
const showRight = () => (props.mobile ? (props.showRightSidebar ? 'flex' : 'none') : 'flex')

/** `agent_id → name`, shared by sender labels in MessageItem. */
const agentNames = computed<Record<string, string>>(() =>
  Object.fromEntries(props.agents.map((agent) => [agent.agent_id, agent.name || agent.agent_id])),
)
</script>

<template>
  <div
    class="broca-chat-workspace"
    :class="{
      'broca-chat-workspace--mobile': mobile,
      'broca-chat-workspace--flush': flush,
      'broca-chat-workspace--no-session': noSession,
    }"
    data-testid="chat-workspace"
  >
    <!-- Loading overlay (matches pre-refactor LoadingOverlay) -->
    <div v-if="loading" class="broca-chat-workspace__loading-overlay" data-testid="loading-overlay">
      <div class="broca-chat-workspace__loading-box">
        <div class="broca-chat-workspace__spinner" aria-hidden="true" />
        <span>加载中...</span>
      </div>
    </div>

    <slot name="banner" />
    <header class="broca-chat-workspace__header">
      <!-- 左：会话管理 + 品牌名 + 设置（图标，紧随 Broca 右侧） -->
      <div class="broca-chat-workspace__brand">
        <UiButton
          class="broca-chat-workspace__collapse"
          size="small"
          text
          aria-label="会话管理"
          title="会话管理"
          data-testid="open-session-drawer"
          @click="nav.go('sessionDrawer', { source: 'chat', session_id: sessionId || undefined })"
          >☰</UiButton
        >
        <span class="broca-chat-workspace__logo">Broca</span>
        <UiButton
          class="broca-chat-workspace__icon-button"
          size="small"
          text
          aria-label="设置"
          title="设置"
          data-testid="open-settings"
          @click="nav.go('settings')"
          >⚙️</UiButton
        >
      </div>
      <!-- 中：简洁 / 明细 切换（与页面同中心） -->
      <div class="broca-chat-workspace__center">
        <UiButton
          class="broca-chat-workspace__mode-toggle"
          size="small"
          :type="displayMode === 'concise' ? 'primary' : 'default'"
          data-testid="toggle-display-mode"
          @click="emit('toggleDisplayMode')"
          >{{ displayMode === 'concise' ? '简洁' : '明细' }}</UiButton
        >
      </div>
      <!-- 右：移动端侧栏开关 + 扩展贡献的功能入口（右上角）。
           搜索（🔍, message-search）与文件预览（📂, file-preview）都由 `header-actions`
           槽提供（Task 5.2 把 🔍 也迁进扩展：停用扩展后入口必须真的消失）。
           附件入口只保留输入框里的 📎（头部重复的「附件」按钮已移除）。 -->
      <div class="broca-chat-workspace__actions">
        <!-- Mobile sidebar toggles -->
        <template v-if="mobile">
          <UiButton
            :type="showLeftSidebar ? 'primary' : 'default'"
            size="small"
            aria-label="Agent 侧栏"
            title="Agent 侧栏"
            data-testid="toggle-left-sidebar"
            @click="emit('toggleLeftSidebar')"
            >👥</UiButton
          >
          <UiButton
            :type="showRightSidebar ? 'primary' : 'default'"
            size="small"
            aria-label="会话信息侧栏"
            title="会话信息侧栏"
            data-testid="toggle-right-sidebar"
            @click="emit('toggleRightSidebar')"
            >📊</UiButton
          >
        </template>
        <!-- 功能入口（📂 等）由扩展通过 `header-actions` 槽贡献；宿主不再内建任何一项。 -->
        <ExtensionSlot name="header-actions" />
        <!-- 宿主专属的右上角工具入口（VS Code 的「刷新页面」🔄）。
             平台差异只由宿主注入：Web 端不传这个槽，渲染结果与基线保持一致
             （`extensions/wiring.test.ts` 的 BASELINE_TESTIDS 因此不会多出节点）。
             槽内容落在最右侧，紧跟在扩展贡献的入口之后。 -->
        <slot name="header-tools" />
      </div>
    </header>

    <div class="broca-chat-workspace__body">
      <aside
        v-if="!noSession"
        class="broca-chat-workspace__side broca-chat-workspace__side--left"
        :class="{
          'is-overlay': mobile && showLeftSidebar,
        }"
        :style="{ display: showLeft() }"
      >
        <slot name="left">
          <AgentSidebar :agents="agents" :mobile="mobile" @settings="nav.go('settings')" />
        </slot>
      </aside>

      <main class="broca-chat-workspace__main">
        <!-- 空状态页：正文完全交给宿主提供的 `no-session` 槽。
             宿主没传槽时退回默认正文（MessageList + ChatInput），避免白屏。 -->
        <slot v-if="noSession && $slots['no-session']" name="no-session" />
        <template v-else>
          <MessageList
            :messages="messages"
            :turns="turns"
            :display-mode="displayMode"
            :has-more="hasMore"
            :loading-more="loadingMore"
            :show-redo="showRedo"
            :auto-scroll="autoScroll"
            :connected="connected"
            :connecting="connecting"
            :session-id="sessionId"
            :agent-names="agentNames"
            :current-agent-id="currentAgentId"
            :runner-alive="runnerAlive"
            :is-orchestration="isOrchestration"
            :show-actions="false"
            :actions="[]"
            actions-visibility="hover"
            actions-mode="inline"
            @action="(message, action) => emit('action', message, action)"
            @undo="(message, level) => emit('undo', message, level)"
            @undo-turn="(turn) => emit('undoTurn', turn)"
            @open-diff="(id, path) => emit('openDiff', id, path)"
            @preview-file="(file) => emit('previewFile', file)"
            @load-more="emit('loadMore')"
            @redo="emit('redo')"
          >
            <template v-if="$slots['message-actions']" #message-actions="scope"
              ><slot name="message-actions" v-bind="scope"
            /></template>
            <template v-if="$slots['turn-footer']" #turn-footer="scope"
              ><slot name="turn-footer" v-bind="scope"
            /></template>
            <template v-if="$slots['diff-viewer']" #diff-viewer="scope"
              ><slot name="diff-viewer" v-bind="scope"
            /></template>

            <!-- Shared rich tool renderings (parity with pre-refactor ChatMessageItem). -->
            <template #tool-ask_user="scope">
              <div class="broca-tool-ask">
                <div v-if="askPayload(scope).question" class="broca-tool-ask__question">
                  {{ askPayload(scope).question }}
                </div>
                <ul v-if="askPayload(scope).options.length" class="broca-tool-ask__options">
                  <li v-for="(opt, i) in askPayload(scope).options" :key="i" class="broca-tool-ask__option">
                    <span class="broca-tool-ask__bullet">•</span>
                    <span class="broca-tool-ask__name">{{ opt.name }}</span>
                    <span v-if="opt.description" class="broca-tool-ask__desc">- {{ opt.description }}</span>
                  </li>
                </ul>
                <div v-if="askPayload(scope).answer" class="broca-tool-ask__answer" data-testid="ask-user-answer">
                  <span class="broca-tool-ask__answer-label">用户回答：</span>
                  <pre class="broca-tool-ask__answer-text">{{ askPayload(scope).answer }}</pre>
                </div>
              </div>
            </template>
            <template #tool-todo_management="scope">
              <div v-if="todosOf(scope).length" class="broca-tool-todo">
                <div v-for="(todo, i) in todosOf(scope)" :key="i" class="broca-tool-todo__item">
                  <span class="broca-tool-todo__icon" aria-hidden="true">
                    <template v-if="todo.status === 'completed'">✅</template>
                    <template v-else-if="todo.status === 'in_progress'">⏳</template>
                    <template v-else>⬜️</template>
                  </span>
                  <span class="broca-tool-todo__name">{{ todo.name }}</span>
                </div>
              </div>
            </template>
            <template #tool-edit_file="scope">
              <div v-if="scope.diff" class="broca-tool-diff">
                <div
                  v-for="(line, i) in scope.diff.lines"
                  :key="`${i}-${line.content}`"
                  class="broca-tool-diff__line"
                  :class="`broca-tool-diff__line--${line.type}`"
                >
                  {{ line.content }}
                </div>
              </div>
            </template>
            <template #tool-write_file="scope">
              <pre v-if="writeBody(scope)" class="broca-tool-write" data-testid="write-file-content">{{
                writeBody(scope)
              }}</pre>
            </template>

            <!-- Host overrides for any other `tool-<name>` slots. -->
            <template v-for="(_, slotName) in $slots" #[slotName]="scope">
              <slot
                v-if="slotName.startsWith('tool-') && !BUILTIN_TOOL_SLOTS.has(slotName)"
                :name="slotName"
                v-bind="scope"
              />
            </template>
          </MessageList>

          <ChatInput
            :model-value="input"
            :busy="busy"
            :attachment-adapter="attachmentAdapter"
            :sources="completionSources"
            :draft-storage="draftStorage"
            :draft-key="draftKey"
            :runner-alive="runnerAlive"
            :target-agent="targetAgent"
            @update:model-value="emit('update:input', $event)"
            @send="emit('send', $event)"
            @sendWithFiles="emit('sendWithFiles', $event)"
            @stop="emit('stop')"
          />
        </template>
      </main>

      <aside
        v-if="!noSession"
        class="broca-chat-workspace__side broca-chat-workspace__side--right"
        :class="{
          'is-overlay': mobile && showRightSidebar,
        }"
        :style="{ display: showRight() }"
      >
        <slot name="right">
          <ChatInfoSidebar :session="session" :mobile="mobile" />
        </slot>
      </aside>
    </div>

    <slot name="dialogs" />
    <ExtensionSlot name="dialogs" />
  </div>
</template>

<style scoped>
/* Shared shell for Web + VS Code webview. Layout: a centered container capped at
 * 96rem so wide screens keep symmetric side gutters (the pre-existing 80rem cap
 * felt too empty on wide windows), with compact fixed sidebars (17rem/17rem —
 * wide enough for the full agent counters) and a flexible center so the side
 * panels don't stretch. All colours use UI tokens so both hosts inherit their
 * theme. */
.broca-chat-workspace {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  position: relative;
}
/* 三栏：左（品牌/设置）· 中（简洁/明细切换，与页面同中心）· 右（操作区，右对齐）。
 * 左右两列等宽（1fr），中间 auto 只占按钮宽度，切换按钮因此落在真正的页面中线上。 */
.broca-chat-workspace__header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-4);
  background: var(--broca-color-surface);
  border-bottom: 1px solid var(--broca-color-border);
  flex-shrink: 0;
}
.broca-chat-workspace__brand {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-chat-workspace__logo {
  font-weight: 700;
  font-size: var(--broca-text-lg);
  color: var(--broca-color-fg);
}
/* 会话管理入口（折叠按钮）位于品牌名左侧 */
.broca-chat-workspace__collapse {
  font-size: var(--broca-text-lg);
  line-height: 1;
  padding: 0 var(--broca-space-1);
}
.broca-chat-workspace__center {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}
.broca-chat-workspace__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--broca-space-1);
  min-width: 0;
}
/* 图标按钮（搜索 / 设置 / 文件预览）：无边框方底、字号放大，避免小 emoji 视觉偏弱。
 * `UiButton--small` 自带 `font-size: xs`，这里叠一层类 + 祖先选择器提高优先级覆盖它。 */
.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__icon-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 var(--broca-space-1);
  font-size: var(--broca-text-lg);
  line-height: 1;
  color: var(--broca-color-fg-muted);
}
/* 顶栏「简洁/明细」切换：UiButton--small 的 28px + 上下 padding 在细顶栏里偏高，
 * 压到 24px。必须显式写 min-height（只写 height 不够）：全局
 * `:where([data-broca-ui]) button` 会给所有 button 加 `--broca-touch-min` 下限，
 * 同时 UiButton 自己的 `.ui-button--small` 也有 28px 下限。这里 scoped :deep
 * 选择器优先级高于两者，且只作用于本按钮，不改共享 UiButton。 */
.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__mode-toggle) {
  min-height: 24px;
  padding: 0 var(--broca-space-2);
}
/* 移动端：三栏 grid 会挤压按钮，退回可换行的流式布局（品牌靠左、其余靠右）。 */
.broca-chat-workspace--mobile .broca-chat-workspace__header {
  display: flex;
  flex-wrap: wrap;
}
.broca-chat-workspace--mobile .broca-chat-workspace__brand {
  margin-right: auto;
}
.broca-chat-workspace__body {
  display: grid;
  grid-template-columns: 17rem minmax(0, 1fr) 17rem;
  gap: var(--broca-space-3);
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  max-width: 96rem;
  margin-inline: auto;
  padding: var(--broca-space-2);
}
.broca-chat-workspace__side,
.broca-chat-workspace__main {
  min-width: 0;
  min-height: 0;
  padding: var(--broca-space-2);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
}
.broca-chat-workspace__side {
  overflow-y: auto;
}
.broca-chat-workspace__side--left.is-overlay,
.broca-chat-workspace__side--right.is-overlay {
  position: fixed;
  inset-inline: 0;
  top: 57px;
  bottom: 0;
  z-index: 40;
  background: var(--broca-color-bg);
  border-radius: 0;
  border: none;
  padding: var(--broca-space-3);
  box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.1);
}
.broca-chat-workspace__side :deep(h2) {
  margin: 0 0 var(--broca-space-2);
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-semibold);
}
.broca-chat-workspace__side :deep(p) {
  margin: 0;
}
.broca-chat-workspace__main {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  min-height: 0;
}
.broca-chat-workspace__main :deep(.broca-message-list) {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.broca-chat-workspace__main :deep(.broca-chat-input) {
  flex: 0 0 auto;
}
.broca-chat-workspace--mobile .broca-chat-workspace__body {
  grid-template-columns: 1fr;
}
/* 空状态页（`noSession`）：左右侧栏不渲染，三列网格必须退化成单列，
 * 否则正文会被挤在 17rem 的第一列里，「居中提示」的视觉不成立。 */
.broca-chat-workspace--no-session .broca-chat-workspace__body {
  grid-template-columns: minmax(0, 1fr);
}
.broca-chat-workspace--mobile .broca-chat-workspace__side {
  overflow-y: visible;
}
/* 窄屏消息区贴边一点，避免 shell(8px) + main(8px) 与消息列表/卡片内边距层层叠加。 */
@media (max-width: 640px) {
  .broca-chat-workspace--mobile .broca-chat-workspace__body,
  .broca-chat-workspace--mobile .broca-chat-workspace__main {
    padding: 4px;
  }
  .broca-chat-workspace--mobile .broca-chat-workspace__main {
    gap: 4px;
  }
}

/* 满高贴边布局（VS Code webview，`flush`）：
 * 两侧栏贴到窗口左右边缘、上下不留白，三栏之间只用 1px 分隔线，去掉卡片圆角/外边距。
 * 中间列自己撑满剩余宽度并保留内边距（消息列表 + 输入框仍是独立卡片）。
 * 高度也要在这里改成「确定高度」：宿主容器撑满视口后，聊天屏必须是 100% 而不是
 * `min-height: 100%`，否则消息列表拿不到滚动容器（输入框被顶出视口、上拉翻页失效）。 */
.broca-chat-workspace--flush {
  height: 100%;
  min-height: 0;
}
.broca-chat-workspace--flush .broca-chat-workspace__body {
  gap: 0;
  max-width: none;
  margin-inline: 0;
  padding: 0;
}
.broca-chat-workspace--flush .broca-chat-workspace__side,
.broca-chat-workspace--flush .broca-chat-workspace__main {
  border: 0;
  border-radius: 0;
}
/* 移动端侧栏是 `position: fixed` 的整屏浮层，不吃贴边样式。 */
.broca-chat-workspace--flush .broca-chat-workspace__side:not(.is-overlay) {
  padding: var(--broca-space-2) var(--broca-space-3);
  background: var(--broca-color-surface);
}
.broca-chat-workspace--flush .broca-chat-workspace__side--left:not(.is-overlay) {
  border-inline-end: 1px solid var(--broca-color-border);
}
.broca-chat-workspace--flush .broca-chat-workspace__side--right:not(.is-overlay) {
  border-inline-start: 1px solid var(--broca-color-border);
}
.broca-chat-workspace--flush .broca-chat-workspace__main {
  padding: var(--broca-space-2) var(--broca-space-3);
  background: var(--broca-color-bg);
}

/* Loading overlay */
.broca-chat-workspace__loading-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}
.broca-chat-workspace__loading-box {
  background: var(--broca-color-surface);
  padding: var(--broca-space-6);
  border-radius: var(--broca-radius-lg);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
  color: var(--broca-color-fg-muted);
}
.broca-chat-workspace__spinner {
  width: 2rem;
  height: 2rem;
  border: 2px solid var(--broca-color-border);
  border-top-color: var(--broca-color-primary);
  border-radius: 50%;
  animation: broca-spin 0.8s linear infinite;
}
@keyframes broca-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Rich per-tool renderings (host-provided tool-* slots, parity with pre-refactor). */
.broca-tool-ask {
  margin-top: 6px;
  padding: 8px 10px;
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
  background: var(--broca-color-surface-raised);
}
.broca-tool-ask__question {
  font-size: var(--broca-text-sm);
  font-weight: 500;
  margin-bottom: 6px;
}
.broca-tool-ask__options {
  list-style: none;
  margin: 0;
  padding: 0 0 0 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.broca-tool-ask__option {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-size: var(--broca-text-xs);
}
.broca-tool-ask__name {
  font-weight: 500;
}
.broca-tool-ask__desc {
  color: var(--broca-color-fg-muted);
}
/* 用户的回答直接跟在问题下面：answer 来自 tool_call 的 result，可能有多行。 */
.broca-tool-ask__answer {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--broca-color-border);
  font-size: var(--broca-text-sm);
}
.broca-tool-ask__answer-label {
  color: var(--broca-color-fg-muted);
}
.broca-tool-ask__answer-text {
  margin: 0;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  font: inherit;
}
.broca-tool-todo {
  margin-top: 6px;
  padding: 8px 10px;
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
  background: var(--broca-color-surface-raised);
}
.broca-tool-todo__item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 4px;
}
.broca-tool-todo__item:last-child {
  margin-bottom: 0;
}
.broca-tool-todo__name {
  font-size: var(--broca-text-xs);
  word-break: break-word;
}
.broca-tool-diff {
  margin-top: 6px;
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
  max-height: 24rem;
  overflow: auto;
}
.broca-tool-diff__line {
  padding: 0 var(--broca-space-2);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  white-space: pre-wrap;
}
.broca-tool-diff__line--added {
  background: rgba(22, 163, 74, 0.16);
  box-shadow: inset 3px 0 0 var(--broca-color-success);
}
.broca-tool-diff__line--removed {
  background: rgba(220, 38, 38, 0.16);
  box-shadow: inset 3px 0 0 var(--broca-color-danger);
}
/* Dark surfaces swallow the 16% tint: raise the fill so the two sides stay distinct. */
:root[data-broca-theme='dark'] .broca-tool-diff__line--added,
:root[data-broca-theme='vscode-follow'] .broca-tool-diff__line--added {
  background: rgba(52, 211, 153, 0.3);
}
:root[data-broca-theme='dark'] .broca-tool-diff__line--removed,
:root[data-broca-theme='vscode-follow'] .broca-tool-diff__line--removed {
  background: rgba(248, 113, 113, 0.3);
}
.broca-tool-write {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 24rem;
  overflow: auto;
  font-family: var(--broca-font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--broca-color-surface-raised);
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
}

/* 顶栏按钮（明细/简洁、🔍 搜索、设置、侧栏开关）：点击后不再画焦点框。 */
.broca-chat-workspace__header :deep(.ui-button--focus) {
  box-shadow: none;
}
</style>
