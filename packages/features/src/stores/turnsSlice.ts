// Turn summary slice: C02/C12 terminal-state guard (`isActive` is authoritative).
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { Message, MessageFileRef, TurnSummaryData } from '@broca/protocol'
import { accumulateUserMessage, canUpdateTurnRunningStatus } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'
import { readDisplayMode, writeDisplayMode } from './preferences.ts'
import type { DisplayMode } from './preferences.ts'
import type { LoadHistoryOptions } from './messagesSlice.ts'

export interface TodoItem {
  name: string
  status: 'pending' | 'in_progress' | 'completed'
}
export interface ToolCallStat {
  toolName: string
  count: number
}
export interface ChangedFiles {
  totalAdded: number
  totalDeleted: number
  totalModified: number
  filesAdded: string[]
  filesDeleted: string[]
  filesModified: string[]
}
export type TurnStatus = 'active' | 'thinking' | 'calling_tool' | 'completed' | 'error'
export interface TurnSummary {
  turnId: string
  sequenceNumber: number
  agentId: string
  agentName: string
  userMessage: string | null
  userMessages: string[]
  /** Aligned with `userMessages`: `true` when another agent authored the message. */
  userMessageFromAgent: boolean[]
  status: TurnStatus
  currentTool: string | null
  currentFilePath: string | null
  /** tool_call this 「当前调用」row represents; path only accepts args from this id. */
  currentToolCallId?: string | null
  currentTodoList: TodoItem[]
  totalDuration: number
  totalSteps: number
  toolCallStats: ToolCallStat[]
  finalResponse: string
  reasoningContent: string
  isActive: boolean
  isReverted?: boolean
  startedAt: number
  /**
   * 结束时间（epoch ms）：只有终态卡片才有。
   * 历史页签来自后端 `ended_at`（`started_at` 可能为空，此时不能拿「开始 + 时长」推算），
   * 实时卡片由 `finalizeTurn` 在落终态时写入。
   */
  endedAt?: number | null
  createdAt: string
  lastMessageId: string | null
  changedFiles: ChangedFiles | null
  errorMessage: string | null
  errorSeverity: string | null
  recoveryHint: string | null
  userFiles: MessageFileRef[] | null
}

export interface TurnsDeps {
  sessionId(): string
  executionId(): string | undefined
  visibleAgentIds: () => string[]
  agentName: (id: string) => string
  defaultAgentId: () => string
  /** Whether the detail-mode message history was already fetched for this session. */
  historyLoaded: () => boolean
  loadHistory(id: string, more: boolean, executionId?: string, options?: LoadHistoryOptions): Promise<void>
}

export interface TurnsSlice {
  displayMode: Ref<DisplayMode>
  turnSummaries: Ref<TurnSummary[]>
  filteredTurnSummaries: ComputedRef<TurnSummary[]>
  turnHistorySkip: Ref<number>
  hasMoreTurns: Ref<boolean>
  /** A first-page (or refresh) request is in flight — paging must wait for it. */
  loadingTurns: Ref<boolean>
  loadingMoreTurns: Ref<boolean>
  activeTurnIndex: Ref<number>
  pendingScrollPercentage: Ref<number | null>
  loadTurnHistory(id: string, more?: boolean, executionId?: string, reset?: boolean): Promise<void>
  handleTurnStart(message: Message, agentId?: string): void
  handleTurnEnd(message: Message): void
  /** Reconcile locally active cards against the backend's authoritative turn list. */
  reconcileActiveTurns(options?: { forceTerminal?: boolean }): Promise<void>
  updateTurnSummaryOnMessage(message: Message): void
  updateTurnSummaryOnStepEvent(message: Message): void
  closeDialogsForTurn(turnId?: string): void
  registerDialogCloser(handler: (turnId: string) => void): void
  toggleDisplayMode(): Promise<void>
  setDisplayMode(mode: DisplayMode): Promise<void>
  startDurationTimer(): void
  stopDurationTimer(): void
  reset(): void
}

/**
 * 简洁模式一页拉多少条 turn。
 *
 * 注意：后端默认模式会在这 `limit` 条之外**附加**框架内部 agent（记忆提取 / 技能
 * 进化）的 turn（不占配额），所以响应里的 `turns.length` 可能大于本值 —— 翻页游标
 * 必须用后端返回的 `next_skip`。
 */
export const TURN_PAGE_SIZE = 5

/**
 * 单次加载最多连翻几页。
 *
 * 一页只有 `TURN_PAGE_SIZE = 5` 条，而侧边栏的 agent 过滤是纯前端的
 * （`filteredTurnSummaries`）：用户取消勾选某个 agent 后，一页可能整页都是它的
 * turn，渲染出来是空的。旧实现把「有 turn 被合并进列表」当成进展（`added > 0`），
 * 于是「加载更多」点一次只前进一页，用户得连点很多次才看得见东西。
 *
 * 现在判据改成**可见 turn**，与 `messagesSlice.MAX_PAGING_PAGES` 同源。
 */
const MAX_TURN_PAGING_PAGES = 20

/**
 * 「进行中」的唯一判据：卡片上那个状态徽标（`TurnCard.simplifiedStatus`）用的是同一套
 * 规则 —— 只有 `completed` / `error` 是终态，其余（active / thinking / calling_tool）
 * 都算进行中。`isActive` 是实时归并的权威标记，但历史页签没有它的时候只靠 `status`。
 */
export function isTurnInProgress(turn: TurnSummary): boolean {
  return turn.isActive || (turn.status !== 'completed' && turn.status !== 'error')
}

/**
 * 终态卡片的结束时间（ms）。
 *
 * 取值优先级：
 * 1. 后端 `ended_at`（历史页签）——最权威，且 `started_at` 缺失时也能用；
 * 2. 开始 + 时长：实时卡片由 `finalizeTurn` 写成 `(now - startedAt)/1000`，
 *    历史页签来自后端 `duration_seconds`（= `ended_at - started_at`），同一语义；
 * 3. 都没有时退回创建时间，至少保证排序确定（旧数据 / 统计缺失）。
 *
 * 进行中的卡片没有结束时间（时长还在累加），这里是 `+∞`，交给 `compareTurnOrder` 压到最末。
 */
export function turnEndTime(turn: TurnSummary): number {
  if (isTurnInProgress(turn)) return Number.POSITIVE_INFINITY
  if (typeof turn.endedAt === 'number' && Number.isFinite(turn.endedAt)) return turn.endedAt
  if (turn.totalDuration > 0 && Number.isFinite(turn.startedAt)) {
    return turn.startedAt + turn.totalDuration * 1000
  }
  return parseISODate(turn.createdAt) ?? turn.startedAt
}

/**
 * Timeline order: in-progress cards always sit at the very end (the user's "current
 * work" anchor), terminal cards are ordered by **end** time.
 *
 * 为什么不是 `sequenceNumber`：序号反映的是「创建顺序」，在多 Agent 并发 / 非阻塞注入
 * 的情况下，先创建的那一轮可能后结束；用户扫列表时看的是「什么时候做完的」，所以
 * 终态卡片按结束时间排。序号只作为同时结束时的稳定 tie-break。
 */
export function compareTurnOrder(a: TurnSummary, b: TurnSummary): number {
  const aInProgress = isTurnInProgress(a)
  const bInProgress = isTurnInProgress(b)
  if (aInProgress !== bInProgress) return aInProgress ? 1 : -1
  if (aInProgress) {
    // 多个进行中（编排 / 多 Agent 并发）：先开始的在上面，序号兜底保证确定性。
    return a.startedAt - b.startedAt || a.sequenceNumber - b.sequenceNumber
  }
  return turnEndTime(a) - turnEndTime(b) || a.sequenceNumber - b.sequenceNumber
}

function parseISODate(iso: string | null | undefined): number | null {
  if (!iso) return null
  /**
   * 只有**真正没有时区**的时间才补 `Z`。旧判据 `/[Z+-]\d{2}:\d{2}$/` 只看「偏移量」，
   * 认不出以 `Z` 结尾的时间（浏览器 / `toISOString()` / 测试夹具最常见的形式），于是把
   * `2025-01-01T00:00:00Z` 拼成 `...ZZ` → `Invalid Date` → 调用方退回 `Date.now()`。
   * 后果不只是显示：`startedAt` 变成「解析时刻」，按**结束时间**排序时更早的一页反而
   * 排在更晚的一页后面（分页翻页会出现顺序错乱，且随时序漂移偶发）。
   */
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`
  const ms = new Date(normalized).getTime()
  return Number.isNaN(ms) ? null : ms
}

function toChangedFiles(cf: TurnSummaryData['changed_files'] | null | undefined): ChangedFiles | null {
  if (!cf) return null
  return {
    totalAdded: cf.total_added || 0,
    totalDeleted: cf.total_deleted || 0,
    totalModified: cf.total_modified || 0,
    filesAdded: cf.files_added || [],
    filesDeleted: cf.files_deleted || [],
    filesModified: cf.files_modified || [],
  }
}

export function createTurnsSlice(deps: TurnsDeps): TurnsSlice {
  const ctx = useCtx()
  const displayMode = ref<DisplayMode>('concise')
  const turnSummaries = ref<TurnSummary[]>([])
  const turnHistorySkip = ref(0)
  // Start "empty" so a freshly opened (or runner-not-running) session does not show a
  // stray "Load more"; recomputed to skip < total after the first history load.
  const hasMoreTurns = ref(false)
  const loadingTurns = ref(false)
  const loadingMoreTurns = ref(false)
  const activeTurnIndex = ref(-1)
  const pendingScrollPercentage = ref<number | null>(null)
  const dialogClosers: Array<(turnId: string) => void> = []
  /** 最近一次「拥有」卡片状态的响应来源（user_message / tool_call / agent_response）。 */
  const lastResponseIds = new Map<string, string>()
  /** 卡片正文当前展示的是哪一次 LLM 调用（`message_id`）——决定拼接还是覆盖。 */
  const contentIds = new Map<string, string>()
  const seenToolIds = new Map<string, Set<string>>()
  const seenUserIds = new Map<string, Set<string>>()
  /** `${message_id}:${index}` of streamed chunks already folded into the summary. */
  const seenChunkKeys = new Map<string, Set<string>>()
  /** `step_id` already counted into `totalSteps` — 计数器对重复投递必须幂等。 */
  const seenStepIds = new Map<string, Set<string>>()
  let timer: ReturnType<typeof setInterval> | null = null
  /** Session whose paging cursor (`turnHistorySkip`) currently applies. */
  let loadedSessionId: string | null = null
  let toggling = false
  /** Invalidates in-flight reconciles on session switch / store reset. */
  let reconcileGeneration = 0

  const filteredTurnSummaries = computed(() => {
    const visible = deps.visibleAgentIds()
    return visible.length === 0 ? turnSummaries.value : turnSummaries.value.filter((t) => isTurnVisible(t, visible))
  })

  /**
   * 单张 turn 卡片在当前 agent 勾选下是否可见。
   *
   * 必须与 `filteredTurnSummaries` 共用同一份判据：分页循环要按「可见 turn」判断
   * 有没有进展，两套判据一旦分叉就会重新出现「服务端有 turn、列表空白、加载更多
   * 点不动」的死角（`messagesSlice` 修过同一个 bug）。
   */
  function isTurnVisible(turn: TurnSummary, visible: string[]): boolean {
    return visible.includes(turn.agentId)
  }

  /** `visibleAgentIds` 为空表示「不做 agent 过滤」——与 `filteredTurnSummaries` 一致。 */
  function turnVisibilityFilter(): (turn: TurnSummary) => boolean {
    const visible = deps.visibleAgentIds()
    if (!visible.length) return () => true
    return (turn) => isTurnVisible(turn, visible)
  }

  function clearTurnTrackers(): void {
    lastResponseIds.clear()
    contentIds.clear()
    seenToolIds.clear()
    seenUserIds.clear()
    seenChunkKeys.clear()
    seenStepIds.clear()
  }

  /**
   * 丢掉已经不存在的 turn 的实时归并状态。
   *
   * 同会话刷新（`loadTurnHistory` 第一页 / 切回精简模式）会保留本地实时卡片，
   * 此时它们的 tracker **必须保留**：正文仍是同一次调用的增量，清掉就会把「拼接」
   * 变成「覆盖」，正在流式输出的正文会被后半段截断。
   */
  function pruneTurnTrackers(): void {
    const alive = new Set(turnSummaries.value.map((t) => t.turnId))
    for (const map of [lastResponseIds, contentIds, seenToolIds, seenUserIds, seenChunkKeys, seenStepIds]) {
      for (const turnId of [...map.keys()]) {
        if (!alive.has(turnId)) map.delete(turnId)
      }
    }
  }

  function stopDurationTimer(): void {
    if (timer) clearInterval(timer)
    timer = null
  }

  function startDurationTimer(): void {
    stopDurationTimer()
    timer = setInterval(() => {
      let hasActive = false
      for (const turn of turnSummaries.value) {
        if (turn.isActive) {
          turn.totalDuration = (Date.now() - turn.startedAt) / 1000
          hasActive = true
        }
      }
      if (!hasActive) stopDurationTimer()
    }, 500)
  }

  function registerDialogCloser(handler: (turnId: string) => void): void {
    dialogClosers.push(handler)
  }

  function closeDialogsForTurn(turnId?: string): void {
    if (!turnId) return
    for (const closer of dialogClosers) closer(turnId)
  }

  function updateTurnSummaryOnStepEvent(message: Message): void {
    const turn = turnSummaries.value.find((t) => t.turnId === message.turn_id)
    if (!turn) return
    if (message.message_type === 'step_start') {
      // 计数器对重复投递幂等（与 chunk / tool_call 的去重同一套纪律）：`totalSteps`
      // 是派生状态，任何一条 `step_start` 被处理两遍都会让「步骤」直接翻倍，而
      // 消息列表按 id 去重、看不出这类问题。`step_id` 缺失时退化为「照单全收」，
      // 宁可多算一步也不要永远停在 0。
      const stepId = message.data?.step_id
      if (typeof stepId === 'string' && stepId) {
        const seen = seenStepIds.get(turn.turnId) ?? new Set<string>()
        if (seen.has(stepId)) return
        seen.add(stepId)
        seenStepIds.set(turn.turnId, seen)
      }
      turn.totalSteps += 1
    } else {
      // 「当前调用」属于上一个 step：工具名、代表调用 id 与路径必须一起清掉，
      // 否则下一步的预览消息（不带 arguments）会挂上上一步残留的路径。
      turn.currentTool = null
      turn.currentToolCallId = null
      turn.currentFilePath = null
    }
  }

  /**
   * 把一段正文（`agent_response` 的 `content`）折进卡片的实时正文。
   *
   * 卡片只展示**当前这一次 LLM 调用**的输出：
   * - 同一 `message_id`（同一次调用的后续增量）→ 拼接；
   * - 不同 / 未知 `message_id`（新调用；或刷新后卡片正文来自历史快照）→ **覆盖**。
   *
   * 旧实现把「未知」也当成拼接，于是同会话刷新（`loadTurnHistory` 清了 tracker）、
   * 或刷新页面后卡片正文来自后端快照时，新调用的正文会接在上一次调用后面 ——
   * 这就是「预期覆盖、有时却累加」的来源。
   */
  function foldResponseText(turn: TurnSummary, turnId: string, messageId: string, text: string): void {
    const current = contentIds.get(turnId)
    turn.finalResponse = current !== undefined && current === messageId ? turn.finalResponse + text : text
    contentIds.set(turnId, messageId)
  }

  function updateTurnSummaryOnMessage(message: Message): void {
    const turnId = message.turn_id || message.data?.turn_id
    const turn = turnSummaries.value.find((t) => t.turnId === turnId)
    if (!turn || !turnId) return
    const data = message.data

    if (message.message_type === 'user_message') {
      // Shared aggregation: dedupe by id, skip tool-injected payloads, keep the
      // human/agent author flag and accumulate files (see @broca/protocol logic).
      const seen = seenUserIds.get(turnId) ?? new Set<string>()
      const added = accumulateUserMessage(turn, message.message_id, data, seen)
      seenUserIds.set(turnId, seen)
      if (added) lastResponseIds.set(turnId, message.message_id)
      return
    }

    if (message.message_type === 'tool_call') {
      const toolName = data.tool_name
      if (!toolName) return
      const rawId = data.tool_call_id
      // 一轮的「当前调用」以首个 tool_call 为代表；后续并行/连续调用的 path
      // 不能覆盖它。无 id 的旧消息用工具名做哨兵，避免和别的调用串味。
      const callId = typeof rawId === 'string' && rawId ? rawId : `anonymous:${toolName}`
      let first = true
      if (rawId && typeof rawId === 'string') {
        const seen = seenToolIds.get(turnId) ?? new Set<string>()
        first = !seen.has(rawId)
        seen.add(rawId)
        seenToolIds.set(turnId, seen)
      }
      if (!turn.currentTool) {
        turn.currentTool = toolName
        turn.currentToolCallId = callId
      }
      if (first) {
        const stat = turn.toolCallStats.find((s) => s.toolName === toolName)
        if (stat) stat.count += 1
        else turn.toolCallStats.push({ toolName, count: 1 })
      }
      // 只有代表当前调用的这条消息才允许写路径；同一 id 的预览→正式消息
      // 会先后到达，正式消息补上 arguments.path。
      if (
        turn.currentToolCallId === callId &&
        ['read_file', 'edit_file', 'write_file'].includes(toolName) &&
        data.arguments
      ) {
        let args: Record<string, unknown> = {}
        try {
          args =
            typeof data.arguments === 'string'
              ? (JSON.parse(data.arguments) as Record<string, unknown>)
              : data.arguments
        } catch {
          args = {}
        }
        turn.currentFilePath = typeof args.path === 'string' ? args.path : null
      }
      if (toolName === 'todo_management' && data.status === 'success' && data.arguments) {
        try {
          const args =
            typeof data.arguments === 'string'
              ? (JSON.parse(data.arguments) as { todos?: TodoItem[] })
              : (data.arguments as { todos?: TodoItem[] })
          if (args.todos) turn.currentTodoList = args.todos
        } catch {
          /* ignore malformed todo payload */
        }
      }
      turn.reasoningContent = ''
      if (canUpdateTurnRunningStatus(turn)) turn.status = 'calling_tool'
      lastResponseIds.set(turnId, message.message_id)
      return
    }

    if (message.message_type === 'agent_response') {
      const content = data.content
      if (typeof content === 'string') {
        try {
          const parsed = JSON.parse(content) as { content?: string; reasoning_content?: string; index?: number }
          // Idempotent chunk fold: replays must not append the same text twice.
          const chunkKey = `${message.message_id}:${typeof parsed.index === 'number' ? parsed.index : 0}`
          const seen = seenChunkKeys.get(turnId) ?? new Set<string>()
          if (seen.has(chunkKey)) return
          seen.add(chunkKey)
          seenChunkKeys.set(turnId, seen)
          const isNew = lastResponseIds.get(turnId) !== message.message_id
          if (parsed.content) foldResponseText(turn, turnId, message.message_id, parsed.content)
          if (parsed.reasoning_content) {
            turn.reasoningContent = isNew ? parsed.reasoning_content : turn.reasoningContent + parsed.reasoning_content
          }
          if (parsed.content && turn.reasoningContent.length > 0) turn.reasoningContent = ''
          // Own the stream: later chunks of this LLM call append instead of restarting.
          // (Main parity — without this the tracker stays on the previous `tool_call` /
          // `user_message` id, every chunk looks like a new response and only the last
          // reasoning fragment survives.)
          lastResponseIds.set(turnId, message.message_id)
        } catch {
          foldResponseText(turn, turnId, message.message_id, content)
        }
      }
      if (canUpdateTurnRunningStatus(turn)) turn.status = 'thinking'
      return
    }

    if (message.message_type === 'error' || message.message_type === 'agent_error') {
      // Retryable errors are not terminal; only turn_end ends a turn (C12).
      turn.errorMessage = data.content || data.message || 'Unknown error'
      turn.errorSeverity = data.severity || null
      turn.recoveryHint = data.recovery_hint || null
    }
  }

  function handleTurnStart(message: Message, agentId?: string): void {
    const turnId = message.data?.turn_id || message.turn_id
    if (!turnId || turnSummaries.value.some((t) => t.turnId === turnId)) return
    const id = agentId || message.sender_id || deps.defaultAgentId()
    turnSummaries.value.push({
      turnId,
      sequenceNumber: Math.max(0, ...turnSummaries.value.map((t) => t.sequenceNumber)) + 1,
      agentId: id,
      agentName: deps.agentName(id),
      userMessage: null,
      userMessages: [],
      userMessageFromAgent: [],
      status: 'active',
      currentTool: null,
      currentFilePath: null,
      currentToolCallId: null,
      currentTodoList: [],
      totalDuration: 0,
      totalSteps: 0,
      toolCallStats: [],
      finalResponse: '',
      reasoningContent: '',
      isActive: true,
      startedAt: Date.now(),
      endedAt: null,
      createdAt: new Date().toISOString(),
      lastMessageId: null,
      changedFiles: null,
      errorMessage: null,
      errorSeverity: null,
      recoveryHint: null,
      userFiles: null,
    })
    turnSummaries.value.sort(compareTurnOrder)
    activeTurnIndex.value = turnSummaries.value.findIndex((t) => t.turnId === turnId)
    startDurationTimer()
  }

  /**
   * Single terminal-state transition used by both `turn_end` and reconciliation.
   * Re-finalizing a terminal card is a no-op: duplicate broadcasts must not reset
   * its duration or status (`canUpdateTurnRunningStatus` already guards live messages).
   */
  function finalizeTurn(
    turnId: string,
    status: TurnStatus,
    messageId?: string | null,
    changedFiles?: TurnSummaryData['changed_files'] | null,
  ): void {
    const index = turnSummaries.value.findIndex((t) => t.turnId === turnId)
    if (index === -1) return
    const turn = turnSummaries.value[index]!
    if (!turn.isActive) return
    turn.isActive = false
    turn.status = status
    turn.endedAt = Date.now()
    turn.totalDuration = (turn.endedAt - turn.startedAt) / 1000
    if (messageId != null) turn.lastMessageId = messageId
    if (changedFiles !== undefined) turn.changedFiles = toChangedFiles(changedFiles)
    // 终态卡片按结束时间回到时间线位置；进行中的卡片仍保持在末尾。
    turnSummaries.value.sort(compareTurnOrder)
    activeTurnIndex.value = turnSummaries.value.findIndex((t) => t.isActive)
    if (activeTurnIndex.value === -1) stopDurationTimer()
    lastResponseIds.delete(turnId)
    contentIds.delete(turnId)
    seenToolIds.delete(turnId)
    seenUserIds.delete(turnId)
    seenChunkKeys.delete(turnId)
    closeDialogsForTurn(turnId)
  }

  function handleTurnEnd(message: Message): void {
    const turnId = message.turn_id || message.data?.turn_id
    if (!turnId) return
    const status: TurnStatus =
      message.data?.status === 'error' || message.data?.status === 'aborted' ? 'error' : 'completed'
    finalizeTurn(turnId, status, message.message_id, message.data?.changed_files as TurnSummaryData['changed_files'])
  }

  /**
   * Correct locally active cards from the backend's authoritative answer, without
   * touching normal `turn_end` handling or rewriting healthy live turns. Reconcile
   * is read-only (one `getSessionTurns` call) — it never emits messages or writes DB.
   */
  async function reconcileActiveTurns(options: { forceTerminal?: boolean } = {}): Promise<void> {
    const sessionId = deps.sessionId()
    if (!sessionId) return
    const activeIds = turnSummaries.value.filter((t) => t.isActive).map((t) => t.turnId)
    if (!activeIds.length) return
    const generation = reconcileGeneration
    let response: { turns: TurnSummaryData[] }
    try {
      const params = {
        session_id: sessionId,
        skip: 0,
        limit: Math.max(5, activeIds.length),
        execution_id: deps.executionId(),
      }
      response = await ctx.apiClient.call('getSessionTurns', params)
    } catch {
      // Best effort: a failed reconcile must not break connect / runner polling.
      return
    }
    if (generation !== reconcileGeneration || deps.sessionId() !== sessionId) return
    const backend = new Map<string, TurnSummaryData & { is_active?: boolean }>()
    for (const turn of response?.turns ?? []) backend.set(turn.turn_id, turn)
    for (const turnId of activeIds) {
      // Re-check: a live turn may have ended while the request was in flight.
      if (!turnSummaries.value.some((t) => t.turnId === turnId && t.isActive)) continue
      const remote = backend.get(turnId)
      if (!remote) {
        // Missing from the first page usually means "still older than the page";
        // only forceTerminal (runner known dead) may treat it as an orphan.
        if (options.forceTerminal) finalizeTurn(turnId, 'error')
        continue
      }
      const ended = remote.is_active === false || Boolean(remote.ended_at)
      if (!ended) continue
      finalizeTurn(turnId, remote.status === 'error' ? 'error' : 'completed', remote.last_message_id)
    }
  }

  function reset(): void {
    stopDurationTimer()
    reconcileGeneration += 1
    turnSummaries.value = []
    activeTurnIndex.value = -1
    turnHistorySkip.value = 0
    hasMoreTurns.value = false
    loadingTurns.value = false
    loadingMoreTurns.value = false
    loadedSessionId = null
    displayMode.value = 'concise'
    clearTurnTrackers()
  }

  async function loadTurnHistory(id: string, more = false, executionId?: string, resetExisting = false): Promise<void> {
    if (more) {
      // 首屏还在路上时不能翻页：此刻已加载范围还没确定，并发请求会算出错误的
      // skip，导致中间一页 turn 被永远跳过（列表出现缺口）。
      if (loadingMoreTurns.value || loadingTurns.value || !hasMoreTurns.value) return
      loadingMoreTurns.value = true
    } else {
      // 只在**卡片被丢掉**（`resetExisting`：undo/redo / clear_history）时清实时归并
      // 状态。同会话刷新会保留本地实时卡片（见 `fetchTurnPage` 的合并规则），它们的
      // tracker 仍然有效 —— 清掉会把正在流式输出的那次调用误判成「新调用」，正文被
      // 后半段覆盖截断；会话切换 / 首屏加载留下的陈旧条目由 `pruneTurnTrackers` 收尾。
      if (resetExisting) {
        turnSummaries.value = []
        clearTurnTrackers()
      }
      // 只有换会话 / 显式重置才把游标归零。同一会话内的刷新（例如从明细模式切回
      // 精简模式）必须保留翻页进度，否则列表里已有的 turn 比游标多，下一次
      // 「加载更多」会拉到已渲染的一页（看起来点了没反应）。
      if (resetExisting || loadedSessionId !== id) turnHistorySkip.value = 0
      if (loadedSessionId !== id) reconcileGeneration += 1
      loadedSessionId = id
      loadingTurns.value = true
      // Optimistic during the initial fetch; settles to `skip < total` (false for an
      // empty session) once it resolves, and stays true on failure so a retry is offered.
      hasMoreTurns.value = true
      activeTurnIndex.value = -1
    }
    try {
      // 一次加载可能要连翻几页：整页都是已撤销 / 已渲染 / 被取消勾选的 agent 的 turn 时
      // 不能停在原地干等下一次点击。判据是**可见 turn**——「有 5 条被合并」不等于用户
      // 看得见任何东西。每轮都会推进游标，所以最多翻到出现可见 turn 为止。
      for (let page = 0; page < MAX_TURN_PAGING_PAGES; page += 1) {
        const result = await fetchTurnPage(id, executionId)
        // `null` 表示会话已切换（响应过期），直接收手。
        if (!result) break
        // 翻出了新的可见 turn ⇒ 有进展。
        if (result.visibleAdded > 0) break
        // 首屏：时间线里本来就有可见 turn（例如实时卡片）⇒ 屏幕不是空的。
        // 翻页（Load more）不能套用这条，否则「这一页什么也没加」会被误判成收敛。
        if (!more && result.visibleRows > 0) break
        if (!hasMoreTurns.value) break
      }
      if (!more) {
        const activeIdx = turnSummaries.value.findIndex((t) => t.isActive)
        if (activeIdx >= 0) {
          activeTurnIndex.value = activeIdx
          startDurationTimer()
        }
      }
    } catch (err) {
      ctx.feedback.warn(errorText(err, '加载 turn 历史失败'))
    } finally {
      loadingMoreTurns.value = false
      loadingTurns.value = false
    }
  }

  /**
   * 取一页 turn 历史并合并进时间线。
   *
   * 返回 `null` 表示会话已切换、响应被丢弃；否则回报这一页的进展口径——**可见 turn**
   * 才是用户能感知的进展（被取消勾选的 agent 的 turn 一样会被合并进列表）。
   */
  async function fetchTurnPage(
    id: string,
    executionId?: string,
  ): Promise<{ visibleAdded: number; visibleRows: number } | null> {
    const skip = turnHistorySkip.value
    const limit = TURN_PAGE_SIZE
    const params = { session_id: id, skip, limit, execution_id: executionId }
    const response = await ctx.apiClient.call('getSessionTurns', params)
    // 切换会话后迟到的响应不能被合并进来（旧逻辑会把上一个会话的 turn 灌进新列表）。
    if (deps.sessionId() !== id) return null
    const incoming: TurnSummary[] = response.turns
      .filter((t) => !t.is_reverted)
      .map((t) => ({
        turnId: t.turn_id,
        sequenceNumber: t.sequence_number,
        agentId: t.agent_id,
        agentName: t.agent_name || 'Unknown',
        userMessage: t.user_message,
        userMessages: t.user_messages || (t.user_message ? [t.user_message] : []),
        userMessageFromAgent: t.user_messages_from_agent ?? (t.user_messages || []).map(() => false),
        status: t.status === 'error' ? 'error' : !t.ended_at ? 'active' : 'completed',
        currentTool: null,
        currentFilePath: t.current_file_path,
        currentToolCallId: null,
        currentTodoList: (t.current_todo_list || []) as TodoItem[],
        totalDuration: t.duration_seconds || 0,
        totalSteps: t.total_steps || 0,
        toolCallStats: (t.tool_call_stats || []).map((s) => ({ toolName: s.tool_name, count: s.count })),
        finalResponse: t.final_response || '',
        reasoningContent: '',
        isActive: (t as { is_active?: boolean }).is_active ?? !t.ended_at,
        startedAt: parseISODate(t.started_at) ?? Date.now(),
        // 结束时间是排序的权威依据：`started_at` 为空（早期 turn）时只能靠 `ended_at`，
        // 而 `duration_seconds` 又可能为 null。
        endedAt: parseISODate(t.ended_at),
        createdAt: t.created_at || '',
        lastMessageId: t.last_message_id || null,
        errorMessage: null,
        errorSeverity: null,
        recoveryHint: null,
        userFiles: (t.user_files as MessageFileRef[] | null) || null,
        changedFiles: toChangedFiles(t.changed_files),
      }))
    // 已渲染的列表始终是合并基准：分页加载（`more`）取回的是**更早**的一页（后端按
    // sequence_number desc 分页后反转），只能与现有列表合并，不能替换 —— 否则上拉
    // 加载后原有 turn 会整批消失。同名 turn 以本地实时状态为准（它带着流式内容、
    // reasoning、进行中的时长/工具/待办，而接口只返回落库后的快照）。
    const existing = turnSummaries.value
    const known = new Set(existing.map((t) => t.turnId))
    const unique = new Map<string, TurnSummary>()
    for (const turn of [...incoming, ...existing]) unique.set(turn.turnId, turn)
    turnSummaries.value = [...unique.values()].sort(compareTurnOrder)
    // 合并后清掉已消失 turn 的实时归并状态（同会话刷新时**保留**存活 turn 的 tracker，
    // 否则正在流式输出的调用会被当成新调用）。
    pruneTurnTrackers()
    // 游标只能按「消耗分页配额的行数」前进，用后端给的 `next_skip`：默认模式下内部
    // 子 agent 的 turn 会附加在每页结果里但不占 limit 配额，若按 `response.turns.length`
    // 前进，每个附加行都会多推进一格 → 每翻一页就整页跳过主 agent 的 turn
    // （session_14b7783a31cb490b 曾出现 73 个主 agent turn 只翻出 15 个）。
    // 旧后端没有 `next_skip` 时退回 `skip + limit`：offset 只作用在占配额的行上。
    const nextSkip =
      typeof response.next_skip === 'number' && Number.isFinite(response.next_skip) ? response.next_skip : skip + limit
    // 游标必须单调前进：后端异常（如 next_skip <= skip 且本页无新增）会让「加载更多」
    // 变成死循环点击，这里至少保证每次请求推进一格。
    turnHistorySkip.value = Math.max(nextSkip, skip + (response.turns.length > 0 ? 1 : 0))
    hasMoreTurns.value = turnHistorySkip.value < response.total
    const isVisible = turnVisibilityFilter()
    let visibleAdded = 0
    let visibleRows = 0
    for (const turn of turnSummaries.value) {
      if (!isVisible(turn)) continue
      visibleRows += 1
      if (!known.has(turn.turnId)) visibleAdded += 1
    }
    return { visibleAdded, visibleRows }
  }

  /**
   * 设定显示模式并持久化（设置页「客户端」保存时调用，聊天页的切换按钮也复用它）。
   * 两种模式加载的数据不同，所以切换后要补齐对应视图的数据。
   */
  async function setDisplayMode(next: DisplayMode): Promise<void> {
    if (displayMode.value === next) return
    displayMode.value = next
    writeDisplayMode(ctx, deps.sessionId(), next)
    // 设置页可能在没有任何会话时保存：只持久化偏好，避免用空 session_id 发请求。
    if (!deps.sessionId()) return
    if (next === 'concise') {
      await loadTurnHistory(deps.sessionId(), false, deps.executionId())
      startDurationTimer()
    } else {
      stopDurationTimer()
      // 明细模式的消息和精简模式的 turn 是两套数据源：精简模式下 `messages` 里只累积了
      // 实时 socket 推送（流式 chunk 等），历史仍在服务端。切到明细时必须补拉第一页，
      // 否则只能看到最近几条流式消息，且 `hasMoreHistory` 还是初始的 false（页面显示
      // “没有更多历史消息了”）。拉取时保留已收到的实时消息，它们可能还没落库。
      if (!deps.historyLoaded()) {
        await deps.loadHistory(deps.sessionId(), false, deps.executionId(), { preserveLive: true })
      }
    }
  }

  async function toggleDisplayMode(): Promise<void> {
    if (toggling) return
    toggling = true
    try {
      await setDisplayMode(displayMode.value === 'detail' ? 'concise' : 'detail')
    } finally {
      toggling = false
    }
  }

  return {
    displayMode,
    turnSummaries,
    filteredTurnSummaries,
    turnHistorySkip,
    hasMoreTurns,
    loadingTurns,
    loadingMoreTurns,
    activeTurnIndex,
    pendingScrollPercentage,
    loadTurnHistory,
    handleTurnStart,
    handleTurnEnd,
    reconcileActiveTurns,
    updateTurnSummaryOnMessage,
    updateTurnSummaryOnStepEvent,
    closeDialogsForTurn,
    registerDialogCloser,
    toggleDisplayMode,
    setDisplayMode,
    startDurationTimer,
    stopDurationTimer,
    reset,
  }
}

/** Exposed for host adapters/tests: read the pre-upgrade preference via StoragePort. */
export function readStoredDisplayMode(ctx: ReturnType<typeof useCtx>, sessionId: string): DisplayMode {
  return readDisplayMode(ctx, sessionId)
}
