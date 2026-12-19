<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useSlots, watch } from 'vue'
import type { Message, MessageFileRef } from '@broca/protocol'
import { compareTurnOrder, isTurnInProgress, turnEndTime } from '../../stores/turnsSlice.ts'
import type { TurnSummary } from '../../stores/turnsSlice.ts'
import type { DisplayMode } from '../../stores/preferences.ts'
import { DEFAULT_TOOL_DISPLAY, DIFF_PREVIEW_LINES, LONG_RESPONSE_LINES, LONG_USER_CHARS } from './messageModel.ts'
import type { MessageAction, ToolDisplayOptions } from './messageModel.ts'
import MessageItem from './MessageItem.vue'
import TurnCard from './TurnCard.vue'

const props = withDefaults(
  defineProps<{
    messages: readonly Message[]
    turns?: readonly TurnSummary[]
    displayMode?: DisplayMode
    loading?: boolean
    hasMore?: boolean
    loadingMore?: boolean
    /** Show the shared redo affordance at the end of the list (after a successful undo). */
    showRedo?: boolean
    maxUserChars?: number
    maxResponseLines?: number
    showActions?: boolean
    actions?: readonly MessageAction[]
    actionsMode?: 'inline' | 'menu'
    actionsVisibility?: 'always' | 'hover' | 'never'
    toolSections?: ToolDisplayOptions
    diffPreviewLines?: number
    /** When true, auto-scroll to bottom is enabled (both hosts). */
    autoScroll?: boolean
    /** Connection state for empty-state messaging. */
    connected?: boolean
    connecting?: boolean
    sessionId?: string
    /** Sender resolution + undo gating context shared by both hosts. */
    agentNames?: Record<string, string>
    currentAgentId?: string
    runnerAlive?: boolean
    isOrchestration?: boolean
  }>(),
  {
    turns: () => [],
    displayMode: 'detail',
    loading: false,
    hasMore: false,
    loadingMore: false,
    showRedo: false,
    maxUserChars: LONG_USER_CHARS,
    maxResponseLines: LONG_RESPONSE_LINES,
    showActions: false,
    actions: () => [],
    actionsMode: 'inline',
    actionsVisibility: 'always',
    toolSections: () => DEFAULT_TOOL_DISPLAY,
    diffPreviewLines: DIFF_PREVIEW_LINES,
    autoScroll: true,
    connected: false,
    connecting: false,
    sessionId: '',
    agentNames: () => ({}),
    currentAgentId: '',
    runnerAlive: true,
    isOrchestration: false,
  },
)

const emit = defineEmits<{
  action: [message: Message, action: string]
  undo: [message: Message, level: 'turn' | 'step']
  undoTurn: [turn: TurnSummary]
  openDiff: [turnId: string, filePath: string]
  loadMore: []
  redo: []
  /** A user-message attachment was clicked; host opens its file preview. */
  previewFile: [file: MessageFileRef]
}>()

const slots = useSlots()
const toolSlotNames = computed(() => Object.keys(slots).filter((name) => name.startsWith('tool-')))
const isConcise = computed(() => props.displayMode === 'concise')

// ====== Detail-mode undo gating: hide undo for messages of a running turn ======
// Concise mode already gates undo on turn status (TurnCard only allows it for
// completed/error turns). Detail mode renders one row per message and has no card
// status to lean on, so it derived undo purely from connection context — a message
// in a still-running turn showed an undo entry even though the turn had not settled.
// Mirror TurnCard's rule: a message is undo-disabled while its owning turn is in
// progress. `turns` (filtered summaries) is passed in every mode, and realtime
// `turn_start` populates an active summary even when only detail history is loaded.
const runningTurnIds = computed(() => {
  const ids = new Set<string>()
  for (const turn of props.turns) {
    if (isTurnInProgress(turn)) ids.add(turn.turnId)
  }
  return ids
})

function isMessageInRunningTurn(message: Message): boolean {
  const turnId = message.turn_id || message.data?.turn_id
  return typeof turnId === 'string' && runningTurnIds.value.has(turnId)
}

// ====== Concise mode timeline (turns + standalone errors/system messages) ======
// 这里必须定义在任何 scroll watch 之前：`itemCount` 以「实际渲染的条目数」为准，
// 简洁模式下独立错误 / 系统消息和 turn 卡片一起进入时间线，缺一就会漏掉滚动触发。
interface TimelineItem {
  type: 'turn' | 'error' | 'system'
  key: string
  turn?: TurnSummary
  message?: Message
}

const standaloneErrorMessages = computed(() =>
  props.messages.filter((m) => m.message_type === 'error' || m.message_type === 'agent_error'),
)
const standaloneSystemMessages = computed(() => props.messages.filter((m) => m.message_type === 'agent_system_message'))

function timelineTimestamp(value: string | number | undefined | null): number {
  if (value === undefined || value === null || value === '') return 0
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * 独立错误 / 系统消息归属哪一张卡片：**消息产生时正在跑的那一轮**。
 *
 * 后端 `send_error` / `send_agent_system_message` 不带 `turn_id`（上下文压缩、记忆更新、
 * 中断提示等都是 Agent 级事件），只能按时间推断：
 * 1. 优先取时间区间 `[开始, 结束]` 包含该消息的卡片（进行中的卡片区间视为 `[开始, ∞)`），
 *    重叠时取开始最晚的那条（最内层的那一轮）；
 * 2. 没有卡片覆盖（某一轮结束后、下一轮开始前产生）时，归属到「**结束时间最晚且已结束**」
 *    的那一轮，也就是刚刚结束的那一轮；
 * 3. 都匹配不上（早于所有卡片）返回 undefined，由调用方排到列表最前面。
 */
function findOwningTurn(turns: readonly TurnSummary[], timestamp: number): TurnSummary | undefined {
  let running: TurnSummary | undefined
  let finished: TurnSummary | undefined
  for (const turn of turns) {
    const end = turnEndTime(turn)
    if (turn.startedAt <= timestamp && end >= timestamp) {
      if (!running || turn.startedAt > running.startedAt) running = turn
      continue
    }
    if (end <= timestamp && (!finished || end > turnEndTime(finished))) finished = turn
  }
  return running ?? finished
}

/**
 * 简洁模式时间线：卡片顺序 + 消息跟随。
 *
 * 1. 卡片顺序由 store 的 `compareTurnOrder` 决定（进行中压到最后，其余按结束时间），
 *    视图层不再自己发明一套规则；
 * 2. 独立错误 / 系统消息**永远排在自己那张卡片的下方**，而不是按全局时间戳插队 ——
 *    卡片的位置现在由结束时间决定，纯时间戳排序会让「这一轮还没结束时产生的错误」
 *    跑到卡片上方，读起来像错误发生在这一轮开始之前；
 * 3. 找不到归属的消息（早于所有卡片，或列表里还没有卡片）按时间戳排在最前面。
 */
const timelineItems = computed<TimelineItem[]>(() => {
  if (!isConcise.value) return []
  const turns = [...props.turns].sort(compareTurnOrder)
  const events = [
    ...standaloneErrorMessages.value.map((message) => ({ message, type: 'error' as const })),
    ...standaloneSystemMessages.value.map((message) => ({ message, type: 'system' as const })),
  ].sort((a, b) => timelineTimestamp(a.message.timestamp) - timelineTimestamp(b.message.timestamp))

  const ownedMessages = new Map<string, TimelineItem[]>()
  const orphanMessages: TimelineItem[] = []
  for (const { message, type } of events) {
    const item: TimelineItem = { type, key: `${type}-${message.message_id}`, message }
    const owner = findOwningTurn(turns, timelineTimestamp(message.timestamp))
    if (!owner) {
      orphanMessages.push(item)
      continue
    }
    const list = ownedMessages.get(owner.turnId)
    if (list) list.push(item)
    else ownedMessages.set(owner.turnId, [item])
  }

  const items: TimelineItem[] = [...orphanMessages]
  for (const turn of turns) {
    items.push({ type: 'turn', key: `turn-${turn.turnId}`, turn })
    items.push(...(ownedMessages.get(turn.turnId) ?? []))
  }
  return items
})

function isConsecutiveAgentTurn(items: TimelineItem[], idx: number): boolean {
  const curr = items[idx]
  if (!curr?.turn) return false
  // 卡片之间可能夹着它自己的错误 / 系统消息：往上找最近的一张卡片来比，
  // 否则「同 Agent 的连续两轮」会因为中间那条提示而失去紧凑间距。
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = items[i]
    if (!prev?.turn) continue
    return curr.turn.agentId === prev.turn.agentId
  }
  return false
}

/** Number of rows actually rendered by the active mode. */
const itemCount = computed(() => (isConcise.value ? timelineItems.value.length : props.messages.length))

// ====== Scroll management ======
// 只有两种动作：跟到底部（有新内容 / 首屏 / 切模式），以及上拉翻页。
//
// 翻页必须保留滚动位置：更早的一页被插到列表**最前面**，浏览器保持 `scrollTop`
// 数值不变 ⇒ 屏幕上看到的内容整体往上「跳」了一大截。标准做法是插入前记下
// `scrollHeight`，插入后把高度差补进 `scrollTop`（scroll anchoring），用户原来
// 盯着的那条消息就停在原地。
const containerRef = ref<HTMLElement>()
/** 列表条目容器（简洁 / 明细共用同一个 class，二者互斥渲染）。 */
const itemsRef = ref<HTMLElement>()

// Debounce timers
let loadMoreTimer: ReturnType<typeof setTimeout> | null = null
let contentScrollTimer: ReturnType<typeof setTimeout> | null = null

/** 上拉翻页在途：从 `emit('loadMore')` 到 `loadingMore` 落回 false。 */
let olderPagePending = false
/**
 * 头部插入前的滚动快照（DOM 更新前采集）。
 * `firstNode` 用来区分「头部插入更早一页」与「尾部追加流式新消息」——后者不该补偿。
 */
let prependAnchor: { scrollTop: number; scrollHeight: number; firstNode: Element | null } | null = null
/** 上次锚定补偿的时间戳：补偿本身会触发 scroll 事件，不能让它立刻再翻一页。 */
let anchorRestoredAt = 0
const ANCHOR_SCROLL_GUARD_MS = 400
/** 本轮增长前是否「贴近底部」（pre-flush 采样，post-flush 消费一次）。 */
let followBottomAfterRender = false
/** 本轮内容更新前是否「贴近底部」（同上，专门给流式内容用）。 */
let followBottomAfterContent = false
/** 上次程序化贴底的落点：用它区分「我们自己滚的」和「用户自己滚的」滚动事件。 */
let expectedScrollTop = -1
/** 上次程序化贴底的时间戳（与落点配合，覆盖浏览器把越界值夹回上限的情况）。 */
let lastJumpAt = 0
const JUMP_SCROLL_GUARD_MS = 120
/** 上次观察到的 `scrollTop`：用来判断用户是不是在「往上滚」（远离底部）。 */
let lastObservedScrollTop = 0
/**
 * 用户主动往上滚去看历史时置位，立刻停掉自动贴底。
 *
 * 不能只靠 `isNearBottom()`（150px 阈值）来门控：移动端触摸滚动是连续的，思考 / 流式
 * 输出期间内容每几十毫秒长一次，用户刚往上挪几十像素就又被 `jumpToBottom` 拽回底部，
 * 永远逃不出 150px 的「贴近底部」窗口 —— 表现就是「滚不上去」（简洁 / 明细共用同一份
 * 逻辑，所以两种模式都会复现）。所以一旦检测到用户向上滚动就立刻停跟，直到用户自己
 * 滚回底部再恢复。
 */
let userScrolledAway = false

/**
 * 切模式后的「贴底窗口」。
 *
 * 切换会把整个数据源换掉（turn 卡片 ⇄ 消息行），而且两边都要重新取数（简洁模式补拉
 * turn、明细模式补拉第一页消息）。一次性把 `scrollTop` 写到 `scrollHeight` 只是
 * 「此刻」的最底部：数据还在路上、实时消息还在刷的时候列表会继续长高，若每一步都
 * 重新判断「是否贴近底部」，**一次大块更新**（长响应 / 推理 / 工具输出一次落几百像素）
 * 就能让跟随断掉，视口停在半空 —— 用户看到的就是「切过去了，但没到最后」。
 * 所以窗口期内无条件贴底，直到用户自己滚动或窗口到期。
 */
const MODE_SWITCH_STICK_MS = 1200
let stickToNewestUntil = 0

/** 上拉翻页的唯一入口（滚动触底 + header 的 Load more 按钮共用）。 */
function requestLoadMore(): void {
  if (props.loadingMore || props.loading) return
  olderPagePending = true
  emit('loadMore')
}

/**
 * 把插入前后 `scrollHeight` 的差值补进 `scrollTop`：视口内容不位移。
 * 返回是否真的做了补偿（没补偿说明本轮只是尾部追加，仍可走「跟到底部」）。
 */
function restorePrependAnchor(): boolean {
  const anchor = prependAnchor
  prependAnchor = null
  const el = containerRef.value
  if (!anchor || !el) return false
  // 首条节点还是原来那个 ⇒ 这一轮只是尾部追加，内容没在视口上方生长，无需补偿。
  if (anchor.firstNode && itemsRef.value?.firstElementChild === anchor.firstNode) return false
  const delta = el.scrollHeight - anchor.scrollHeight
  if (delta <= 0) return false
  el.scrollTop = anchor.scrollTop + delta
  expectedScrollTop = el.scrollTop
  lastObservedScrollTop = el.scrollTop
  anchorRestoredAt = Date.now()
  return true
}

/** Whether the user is within 150px of the bottom. */
function isNearBottom(): boolean {
  if (!containerRef.value) return true
  const el = containerRef.value
  return el.scrollHeight - el.scrollTop - el.clientHeight < 150
}

/** 立刻跳到列表底部（视口已 patched，直接写，不再等 nextTick）。 */
function jumpToBottom(): void {
  const el = containerRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  // 读回来的值才是真落点：浏览器会把越界的 `scrollHeight` 夹到可滚动上限。
  expectedScrollTop = el.scrollTop
  lastJumpAt = Date.now()
  // 程序化落到底后同步「上次观察位置」，否则下一次用户往上滚会被误判成从更靠上的
  // 位置往下滚（方向判断失效）。
  lastObservedScrollTop = el.scrollTop
}

/**
 * 这次 scroll 事件是不是我们自己写的？
 *
 * 不能用「距上次跳转多久」单独判断：流式会话里跳转会一直刷新时间戳，用户这时往上滚
 * 就会被误判成「我们滚的」，随后继续被拽回底部。落点比对是确定的判据 —— 用户把滚动条
 * 挪开之后，`scrollTop` 就不再等于我们写进去的值。
 */
function isOwnScrollEvent(el: HTMLElement): boolean {
  if (expectedScrollTop < 0) return false
  if (Math.abs(el.scrollTop - expectedScrollTop) > 2) return false
  return Date.now() - lastJumpAt <= JUMP_SCROLL_GUARD_MS
}

/** 窗口期内是否处于「强制贴底」状态（切模式 / 首屏后的短暂时段）。 */
function isStickingToNewest(): boolean {
  return Date.now() < stickToNewestUntil
}

/**
 * 盯住内容盒高度：列表长高的原因不止「流式正文」。
 *
 * 工具调用逐条冒出、待办列表、思考区展开、代码块 / 图片 / 字体在下一帧才排版……
 * 这些都**不会**改变 `contentSignature`（它是按字段拼的，只为节流跳转），却能把列表
 * 顶高几十上百像素。用真实会话复现时，切到简洁后 700ms 卡片长高 68px、跟随就断了 ——
 * 视口永远差一点点到底。所以直接观察内容盒尺寸：
 *   - 贴底窗口期内：无条件贴底；
 *   - 其余时间：只有原本就在底部（`isNearBottom`）且用户没主动往上滚（`userScrolledAway`）
 *     才跟，用户在看历史时一动不动；
 *   - 翻页插入更早一页时交给 `restorePrependAnchor` 的锚定补偿，这里不插手。
 */
let contentObserver: ResizeObserver | null = null

function attachContentObserver(): void {
  if (typeof ResizeObserver === 'undefined') return
  const content = itemsRef.value
  if (!content) return
  contentObserver?.disconnect()
  contentObserver = new ResizeObserver(() => {
    if (olderPagePending || prependAnchor) return
    if (!isStickingToNewest() && (userScrolledAway || !isNearBottom())) return
    jumpToBottom()
  })
  contentObserver.observe(content)
}

function stopContentObserver(): void {
  contentObserver?.disconnect()
  contentObserver = null
}

/**
 * 强制落到最新一条，并在随后的一小段时间里继续贴底。
 *
 * 用于「显示模式切换」这种**数据源整体换掉**的动作：旧滚动位置对新列表没有意义，
 * 而新列表的数据往往还在异步路上，实时内容也还在更新。同步一次 + patch 之后一次 +
 * 下一帧一次，覆盖「首屏数据到达 → 卡片高度稳定」的各个时间点，之后由内容观察器接管。
 */
function stickToNewest(): void {
  stickToNewestUntil = Date.now() + MODE_SWITCH_STICK_MS
  // 切换丢弃翻页锚定：那是给「头部插入更早一页」用的，会把视口拉回旧位置。
  olderPagePending = false
  prependAnchor = null
  followBottomAfterRender = false
  followBottomAfterContent = false
  // 切模式就是要落到最新一条：清掉「用户滚离底部」的抑制标记。
  userScrolledAway = false
  jumpToBottom()
  nextTick(() => {
    jumpToBottom()
    // 条目容器随模式一起重建：等 patch 之后再观察新的那个。
    attachContentObserver()
  })
  // 卡片 / markdown 的高度可能要等下一帧才稳定（图片、代码高亮、字体），再补一次。
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => jumpToBottom())
}

function scheduleBottomJump(): void {
  if (contentScrollTimer) clearTimeout(contentScrollTimer)
  contentScrollTimer = setTimeout(() => {
    contentScrollTimer = null
    jumpToBottom()
  }, 50)
}

/** Initial mount (e.g. returning to the chat view) must show the latest items. */
function forceScrollToBottom(): void {
  nextTick(jumpToBottom)
}

// Display-mode switch swaps the entire data source (turn cards ⇄ message rows), so the
// old scroll offset means nothing for the new list: land on the latest item and stay
// there until the new list settles (see `stickToNewest`).
watch(
  () => props.displayMode,
  (next, previous) => {
    if (next !== previous) stickToNewest()
  },
)

// 切会话后旧的滚动意图对新列表没有意义：清掉「用户滚离底部」的抑制，避免上一个会话
// 遗留的状态把新会话的自动贴底卡住。
watch(
  () => props.sessionId,
  (next, previous) => {
    if (next !== previous) userScrolledAway = false
  },
)

// ====== Auto-scroll: message list (detail) / turn cards (concise) ======
// 1) 增长之前（pre-flush，DOM 还没 patch）采样：
//    · 翻页 → 记下 scrollTop / scrollHeight / 首条节点，等 patch 完做锚定补偿；
//    · 普通增长 → 记下「此刻是否该跟到底部」。
//    判断必须在 patch **之前**做：刷新时列表从空变满，patch 前是空列表（天然算在最底部），
//    若放到 patch 之后判断，就会因为「列表刚变高、scrollTop 还是 0」而误判成用户在看历史，
//    刷新后停在顶部。
watch(
  itemCount,
  (next, previous) => {
    if (next <= previous) return
    const el = containerRef.value
    if (!el) return
    if (olderPagePending) {
      prependAnchor = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        firstNode: itemsRef.value?.firstElementChild ?? null,
      }
      return
    }
    // 原本就是空列表（首屏 / 刷新 / 切会话）⇒ 一定要落到最新一条，并清掉上一个会话
    // 可能遗留的「用户滚离底部」抑制。
    if (previous === 0) userScrolledAway = false
    followBottomAfterRender = previous === 0 || (!userScrolledAway && isNearBottom())
  },
  { flush: 'pre' },
)

// 2) DOM 更新之后：翻页只做锚定补偿；其余按上面的采样决定是否跟到底部。
//    贴底窗口期内**无条件**贴底（`autoScroll` / `loadingMore` 都不参与判断）：这是
//    用户刚点完「切模式」后的期望，也是数据/内容还在陆续到达时唯一稳定的落点。
watch(
  itemCount,
  () => {
    if (prependAnchor && restorePrependAnchor()) return
    const stick = isStickingToNewest()
    const follow = stick || followBottomAfterRender
    followBottomAfterRender = false
    if (!follow) return
    if (!stick && (props.loadingMore || !props.autoScroll || userScrolledAway)) return
    jumpToBottom()
  },
  { flush: 'post' },
)

// 3) 翻页请求没带回任何新行（整页都被过滤掉）时不会有 itemCount 变化：收尾时清掉
//    标记，否则下一次普通追加会被误判成翻页而不跟到底部。
watch(
  () => props.loadingMore,
  (loading) => {
    if (loading) return
    olderPagePending = false
    prependAnchor = null
    followBottomAfterRender = false
  },
  { flush: 'post' },
)

// Streaming updates (throttled) must not fight with history restoration. Only the
// active mode's data participates, so a hidden view cannot trigger scroll work.
const contentSignature = computed(() =>
  isConcise.value
    ? [
        ...props.turns.map((t) => `${t.finalResponse}|${t.reasoningContent}|${t.status}`),
        // 独立错误 / 系统消息在简洁时间线里同样可见：内容被更新（例如错误补全）也要跟到底部。
        ...standaloneErrorMessages.value.map((m) => `error:${String(m.data?.content ?? '')}`),
        ...standaloneSystemMessages.value.map((m) => `system:${String(m.data?.content ?? '')}`),
      ].join('---')
    : props.messages.map((m) => (m.data as Record<string, unknown>)?.content as string).join(''),
)

// 「要不要跟」必须在 patch **之前**采样：大块内容（长响应 / 推理 / 工具输出）能在
// 一次更新里把列表长高几百像素，若按更新后的位置判断，跟随会当场断掉 —— 用真实
// session 复现过「一直在刷，但视口停在半空」。所以 pre-flush 记下意图，post-flush
// 落地跳转，1 秒内的连续更新靠 50ms 定时器合并。
watch(
  contentSignature,
  () => {
    followBottomAfterContent = isStickingToNewest() || (props.autoScroll && !userScrolledAway && isNearBottom())
  },
  { flush: 'pre' },
)
watch(
  contentSignature,
  () => {
    if (!followBottomAfterContent) return
    followBottomAfterContent = false
    scheduleBottomJump()
  },
  { flush: 'post' },
)

// ====== Infinite scroll: load more when scrolled to top ======
function handleScroll(event: Event): void {
  const target = event.target as HTMLElement
  // 用户自己滚动（不是我们刚写的程序化贴底）⇒ 关掉贴底窗口，别跟用户抢滚动条。
  // 内容观察器不用拆：它本身以 `isNearBottom()` 为门控，用户在看历史时不会动手。
  if (!isOwnScrollEvent(target)) {
    stickToNewestUntil = 0
    // 用户往上滚（scrollTop 变小 = 远离底部）⇒ 立刻停掉自动贴底，即便此刻还落在
    // 150px 的「贴近底部」窗口里。移动端触摸滚动是连续的：思考 / 流式输出时内容每
    // 几十毫秒长一次，用户刚往上挪几十像素就被 `jumpToBottom` 拽回底部，永远逃不出
    // 150px —— 表现就是「滚不上去」。一旦滚回底部再恢复跟随。
    if (target.scrollTop < lastObservedScrollTop - 1) {
      userScrolledAway = true
    } else if (isNearBottom()) {
      userScrolledAway = false
    }
  }
  lastObservedScrollTop = target.scrollTop
  if (loadMoreTimer) clearTimeout(loadMoreTimer)
  loadMoreTimer = setTimeout(() => {
    // 首屏（或刷新）还在加载时不要触发翻页：此时已加载范围未定，翻页请求会被忽略。
    if (target.scrollTop >= 50 || !props.hasMore || props.loadingMore || props.loading) return
    // 刚做完锚定补偿：这次 scroll 是补偿自己引起的，别在原地继续翻页。
    if (Date.now() - anchorRestoredAt < ANCHOR_SCROLL_GUARD_MS) return
    requestLoadMore()
  }, 200)
}

/** Anchor focus on the list so VS Code's webview does not yank it back to the textarea
 *  when the user selects text (Cmd+C would otherwise copy an empty input). */
function anchorFocus(): void {
  if (containerRef.value && document.activeElement !== containerRef.value) {
    containerRef.value.focus({ preventScroll: true })
  }
}

// ====== Empty state ======
const hasContent = computed(() => {
  if (isConcise.value) {
    return (
      props.turns.length > 0 || standaloneErrorMessages.value.length > 0 || standaloneSystemMessages.value.length > 0
    )
  }
  return props.messages.length > 0
})

const emptyStateMessage = computed(() => {
  if (props.sessionId && !props.connected) return '正在自动连接...'
  if (props.sessionId && props.connected) {
    return isConcise.value ? '暂无轮次数据，请先发送消息' : '已连接，等待消息...'
  }
  return '还没有会话，请先创建或选择一个会话。'
})
const emptyIcon = computed(() => (isConcise.value ? '📋' : '💬'))

function onMessageUndo(message: Message, level: 'turn' | 'step'): void {
  emit('undo', message, level)
}

function onTurnUndo(turn: TurnSummary): void {
  emit('undoTurn', turn)
}

onMounted(() => {
  forceScrollToBottom()
  nextTick(attachContentObserver)
})

onUnmounted(() => {
  if (loadMoreTimer) clearTimeout(loadMoreTimer)
  if (contentScrollTimer) clearTimeout(contentScrollTimer)
  stopContentObserver()
})
</script>

<template>
  <div
    ref="containerRef"
    class="broca-message-list"
    :class="{ 'broca-message-list--concise': isConcise }"
    role="log"
    aria-live="polite"
    tabindex="0"
    data-testid="message-list"
    @scroll="handleScroll"
    @mousedown="anchorFocus"
  >
    <!-- List header: load-more indicator + explicit button (for hosts without scroll).
         Only shown once there is content, so an empty list renders just the empty state. -->
    <div
      v-if="loadingMore || (hasMore && !loading) || hasContent"
      class="broca-message-list__header"
      data-testid="list-header"
    >
      <span v-if="loadingMore" class="broca-message-list__loading-text" role="status">加载中...</span>
      <button v-else-if="hasMore" type="button" data-testid="load-more" @click="requestLoadMore()">Load more</button>
      <span v-else class="broca-message-list__no-more">
        {{ isConcise ? '没有更多历史轮次了' : '没有更多历史消息了' }}
      </span>
    </div>

    <!-- ====== Concise mode: timeline-merged rendering ====== -->
    <template v-if="isConcise">
      <div v-if="!timelineItems.length" class="broca-message-list__empty" data-testid="message-list-empty">
        <div class="broca-message-list__empty-icon" aria-hidden="true">{{ emptyIcon }}</div>
        <p class="broca-message-list__empty-text">{{ emptyStateMessage }}</p>
      </div>

      <div ref="itemsRef" class="broca-message-list__items">
        <template v-for="(item, idx) in timelineItems" :key="item.key">
          <TurnCard
            v-if="item.type === 'turn' && item.turn"
            :turn="item.turn"
            :max-user-chars="maxUserChars"
            :max-response-lines="maxResponseLines"
            :consecutive-agent="isConsecutiveAgentTurn(timelineItems, idx)"
            :connected="connected"
            :runner-alive="runnerAlive"
            :session-id="sessionId"
            :is-orchestration="isOrchestration"
            @open-diff="(id, path) => emit('openDiff', id, path)"
            @undo="onTurnUndo"
          >
            <template v-if="$slots['diff-viewer']" #diff-viewer="scope"
              ><slot name="diff-viewer" v-bind="scope"
            /></template>
            <template v-if="$slots['turn-footer']" #turn-footer="scope"
              ><slot name="turn-footer" v-bind="scope"
            /></template>
          </TurnCard>
          <MessageItem
            v-else-if="(item.type === 'error' || item.type === 'system') && item.message"
            :message="item.message"
            :display-mode="displayMode"
            :max-user-chars="maxUserChars"
            :agent-names="agentNames"
            :current-agent-id="currentAgentId"
            :connected="connected"
            :runner-alive="runnerAlive"
            :session-id="sessionId"
            :is-orchestration="isOrchestration"
            @action="(msg, action) => emit('action', msg, action)"
            @undo="onMessageUndo"
            @preview-file="(file) => emit('previewFile', file)"
          >
            <template v-if="$slots['diff-viewer']" #diff-viewer="scope"
              ><slot name="diff-viewer" v-bind="scope"
            /></template>
          </MessageItem>
        </template>
      </div>
    </template>

    <!-- ====== Detail mode: flat message list (turns render only in concise mode,
         so a turn is never shown both as a card and as its individual messages) ====== -->
    <template v-else>
      <div v-if="!messages.length" class="broca-message-list__empty" data-testid="message-list-empty">
        <div class="broca-message-list__empty-icon" aria-hidden="true">{{ emptyIcon }}</div>
        <p class="broca-message-list__empty-text">{{ emptyStateMessage }}</p>
      </div>

      <div ref="itemsRef" class="broca-message-list__items">
        <MessageItem
          v-for="message in messages"
          :key="message.message_id"
          :message="message"
          :display-mode="displayMode"
          :max-user-chars="maxUserChars"
          :show-actions="showActions"
          :actions="actions"
          :actions-mode="actionsMode"
          :actions-visibility="actionsVisibility"
          :tool-sections="toolSections"
          :diff-preview-lines="diffPreviewLines"
          :agent-names="agentNames"
          :current-agent-id="currentAgentId"
          :connected="connected"
          :runner-alive="runnerAlive"
          :session-id="sessionId"
          :is-orchestration="isOrchestration"
          :undo-disabled="isMessageInRunningTurn(message)"
          @action="(msg, action) => emit('action', msg, action)"
          @undo="onMessageUndo"
          @preview-file="(file) => emit('previewFile', file)"
        >
          <template v-if="$slots['message-actions']" #message-actions="scope"
            ><slot name="message-actions" v-bind="scope"
          /></template>
          <template v-if="$slots['diff-viewer']" #diff-viewer="scope"
            ><slot name="diff-viewer" v-bind="scope"
          /></template>
          <template v-for="slotName in toolSlotNames" #[slotName]="scope">
            <slot :name="slotName" v-bind="scope" />
          </template>
        </MessageItem>
      </div>
    </template>

    <!-- concise 模式的加载态由 header / 工作区遮罩负责，这里只提示明细消息 -->
    <p v-if="loading && !isConcise" class="broca-message-list__loading" role="status">Loading messages…</p>

    <div v-if="showRedo" class="broca-message-list__redo">
      <button type="button" data-testid="redo-button" @click="emit('redo')">↩️ Redo</button>
    </div>

    <div v-if="$slots['list-footer']" class="broca-message-list__footer" data-testid="list-footer">
      <slot name="list-footer" :has-more="hasMore" :loading-more="loadingMore" />
    </div>
  </div>
</template>

<style scoped>
.broca-message-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  /* 关闭浏览器自带的滚动锚定：列表的定位/锚定全部由这份组件自己算（翻页补偿 +
   * 贴底窗口）。原生锚定会在内容替换时偷偷改写 `scrollTop`，把「切模式落到最新」
   * 又拽回旧位置 —— 两套机制互相打架时表现就是「切了模式没到最后」。 */
  overflow-anchor: none;
  padding: 16px;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: 8px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
  outline: none;
}
/* 窄屏收紧左右留白：外层 shell/main 各 4px + 这里 6px + 卡片内 10px，
 * 单侧合计约 20px（原来是 8+8+16+14≈46px），给消息正文多留一截宽度。 */
@media (max-width: 640px) {
  .broca-message-list {
    gap: 8px;
    padding: 8px 6px;
  }
}
.broca-message-list__header {
  color: var(--broca-color-fg-muted);
  text-align: center;
  font-size: var(--broca-text-xs);
  /* 固定高度：`Load more` ↔ `加载中...` ↔ `没有更多历史` 三种文案高度不同，
     切换时会顶动整列内容，看起来像翻页后又抖了一下。 */
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 2.25rem;
  padding: 8px 0;
}

.broca-message-list__loading-text,
.broca-message-list__loading {
  color: var(--broca-color-fg-muted);
}
.broca-message-list__no-more {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-message-list__items {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.broca-message-list__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-8) 0;
  color: var(--broca-color-fg-muted);
}
.broca-message-list__empty-icon {
  font-size: 2.5rem;
  opacity: 0.5;
}
.broca-message-list__empty-text {
  margin: 0;
  font-size: var(--broca-text-base);
}
.broca-message-list__footer {
  color: var(--broca-color-fg-muted);
}
.broca-message-list__redo {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}
.broca-message-list__redo button {
  border: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  border-radius: 12px;
  padding: 4px 16px;
  font-size: 12px;
  cursor: pointer;
}

/* Scrollbar styling */
.broca-message-list::-webkit-scrollbar {
  width: 8px;
}
.broca-message-list::-webkit-scrollbar-track {
  background: #f1f1f1;
  border-radius: 4px;
}
.broca-message-list::-webkit-scrollbar-thumb {
  background: #c1c1c1;
  border-radius: 4px;
}
.broca-message-list::-webkit-scrollbar-thumb:hover {
  background: #a8a8a8;
}
</style>
