// Message list slice: dedupe/merge, streaming chunk merge, history paging, filtering.
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { Message, MessageFileRef } from '@broca/protocol'
import { applyHistoryPageWithLive, applyHistoryPrepend, applyHistoryReload } from '@broca/protocol'
import { useCtx } from './context.ts'

type MessageState = { showParameters: boolean; showResult: boolean; showReasoning: boolean }
export interface SendFiles extends MessageFileRef {
  upload_time?: string
}

export interface MessagesDeps {
  visibleAgentIds(): string[]
  agentsLength(): number
}

export interface MessagesSlice {
  messages: Ref<Message[]>
  filteredMessages: ComputedRef<Message[]>
  messageStates: Ref<Map<string, MessageState>>
  pendingChunks: Ref<Map<string, Message[]>>
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  hasMoreHistory: Ref<boolean>
  historySkip: Ref<number>
  historyTotal: Ref<number>
  /** True once the first page was successfully fetched for the current session. */
  historyLoaded: Ref<boolean>
  messagesContainer: Ref<HTMLElement | undefined>
  processMessage(message: Message, skipStepEvents?: boolean): Message | null
  addMessage(message: Message): void
  addSystemMessage(content: string): void
  mergeAgentResponseChunks(chunks: Message[]): { content: string; reasoning_content: string; index: number }
  loadHistory(id: string, more?: boolean, executionId?: string, options?: LoadHistoryOptions): Promise<void>
  /** Forget paging bookkeeping (session switch) so the next load starts from page 1. */
  resetHistory(): void
}

export interface LoadHistoryOptions {
  /**
   * Keep the live messages already in the list as a merge base.
   *
   * `false` (undo / redo / clear-history reload): the list is cleared before the
   * request, so the server response is the only authority — reverted rows disappear.
   * `true` (mode switch / refresh): the list already holds live socket messages
   * (e.g. streamed chunks received while the concise timeline was shown) that the
   * server response may not contain yet; rows newer than the fetched page survive.
   */
  preserveLive?: boolean
}

function emptyState(): MessageState {
  return { showParameters: false, showResult: false, showReasoning: false }
}

/** Page size requested from `GET /session/{id}/messages` (server default is the same). */
const PAGE_SIZE = 50
/**
 * 单次加载最多连翻几页。
 *
 * 服务端按**原始行**分页，前端却会丢掉两类行：
 *   1. 不可渲染的类型（`step_*` / `turn_*` / `permission_*` … 同样落库）；
 *   2. **被取消勾选的 agent 的行**——侧边栏的 agent 过滤是纯前端的
 *      （`filteredMessages`），服务端并不知道用户勾了谁。
 *
 * 一个长跑的子 agent（explorer）单个 turn 就能落 200~300 行，于是「第 1 页有 50 行、
 * 可见行为 0」。旧实现把「有行被合并进列表」当成进展（`added > 0`），于是明细模式
 * 首屏空白、「加载更多」一次只前进一页（旧上限 3 页还不够跨过一个 explorer turn），
 * 表现就是「点加载更多也没反应」。
 *
 * 现在判据改成**可见行**，并允许一次加载一直往更早翻到出现可见行为止。
 */
const MAX_PAGING_PAGES = 20

export function createMessagesSlice(deps: MessagesDeps): MessagesSlice {
  const ctx = useCtx()
  const messages = ref<Message[]>([])
  const messageStates = ref(new Map<string, MessageState>())
  const pendingChunks = ref(new Map<string, Message[]>())
  const loading = ref(false)
  const loadingMore = ref(false)
  // 分页「代号」：每次整页重载（skip=0）与 resetHistory（切会话）都会 +1。
  // 响应回来时代号已变 ⇒ 它属于已经不在屏幕上的列表，必须丢弃。
  let loadGeneration = 0
  // Start "empty": a freshly opened session must not show a stray "Load more".
  // The value is recomputed after the first load (skip < total).
  const hasMoreHistory = ref(false)
  const historySkip = ref(0)
  const historyTotal = ref(0)
  const historyLoaded = ref(false)
  const messagesContainer = ref<HTMLElement>()

  const filteredMessages = computed(() => {
    const visible = deps.visibleAgentIds()
    if (!visible.length) return messages.value
    const allSelected = deps.agentsLength() > 0 && visible.length >= deps.agentsLength()
    return messages.value.filter((m) => isMessageVisible(m, visible, allSelected))
  })

  /**
   * 单条消息在当前 agent 勾选下是否可见。
   *
   * 必须与 `filteredMessages` 共用同一份判据：分页循环要按「可见行」判断有没有进展，
   * 两套判据一旦分叉，就会重新出现「服务端有行、列表空白、加载更多不动」的死角。
   */
  function isMessageVisible(message: Message, visible: string[], allSelected: boolean): boolean {
    if (message.role === 'user') {
      if (message.receiver_id) return visible.includes(message.receiver_id)
      if (message.agent_id) return visible.includes(message.agent_id)
      return allSelected
    }
    if (message.role === 'system' || message.message_type === 'system_message') return true
    if (message.message_type === 'error' || message.message_type === 'agent_error') return true
    return Boolean(
      (message.sender_id && visible.includes(message.sender_id)) ||
      (message.agent_id && visible.includes(message.agent_id)),
    )
  }

  /** `visibleAgentIds` 为空表示「不做 agent 过滤」（首屏 agent 列表还没落地时）——与 `filteredMessages` 一致。 */
  function visibilityFilter(): (message: Message) => boolean {
    const visible = deps.visibleAgentIds()
    if (!visible.length) return () => true
    const allSelected = deps.agentsLength() > 0 && visible.length >= deps.agentsLength()
    return (message) => isMessageVisible(message, visible, allSelected)
  }

  /** Streaming chunk ordinal (fallback 0) — used to keep re-delivered chunks idempotent. */
  function chunkIndex(message: Message): number {
    try {
      const parsed = JSON.parse(String(message.data?.content ?? '{}')) as { index?: unknown }
      return typeof parsed.index === 'number' ? parsed.index : 0
    } catch {
      return 0
    }
  }

  function mergeAgentResponseChunks(chunks: Message[]): { content: string; reasoning_content: string; index: number } {
    const parsed = chunks
      .map((chunk) => {
        try {
          const data = JSON.parse(chunk.data?.content || '{}') as {
            content?: string
            reasoning_content?: string
            index?: number
          }
          return {
            content: data.content || '',
            reasoning_content: data.reasoning_content || '',
            index: data.index || 0,
          }
        } catch {
          return { content: '', reasoning_content: '', index: 0 }
        }
      })
      .filter((chunk) => chunk.content || chunk.reasoning_content)
    parsed.sort((a, b) => a.index - b.index)
    return {
      content: parsed.map((chunk) => chunk.content).join(''),
      reasoning_content: parsed.map((chunk) => chunk.reasoning_content).join(''),
      index: 0,
    }
  }

  const filteredTypes = new Set([
    'command',
    'permission_request',
    'permission_response',
    'agent_query',
    'user_answer',
    'request_resolved',
    'subscribe',
    'unsubscribe',
    'connect',
    'disconnect',
    'ping',
    'pong',
    'task_start',
    'task_complete',
    'task_error',
  ])

  function processMessage(message: Message, skipStepEvents = false): Message | null {
    if (message.message_type === 'step_start' || message.message_type === 'step_end') {
      void skipStepEvents
      return null
    }
    if (message.message_type === 'turn_start' || message.message_type === 'turn_end') return null
    if (filteredTypes.has(message.message_type) || (message as Message & { reverted?: boolean }).reverted) return null
    if (message.message_type === 'user_message' && message.data?.from_agent && !message.data?.task_id) return null
    const content = message.data?.content
    if (message.message_type === 'agent_response' && typeof content === 'string') {
      try {
        const parsed = JSON.parse(content) as { content?: unknown; reasoning_content?: unknown }
        if (!parsed.content && !parsed.reasoning_content) return null
      } catch {
        return null
      }
    }
    if (
      typeof content === 'string' &&
      (content.toLowerCase().includes('connected to') || content.toLowerCase().includes('subscribed to'))
    ) {
      return null
    }
    return message
  }

  function addMessageToList(message: Message): Message {
    const type = message.message_type
    const toolCallId = message.data?.tool_call_id
    if (type === 'tool_call' && toolCallId) {
      const index = messages.value.findIndex(
        (m) => m.message_type === 'tool_call' && m.data?.tool_call_id === toolCallId,
      )
      if (index !== -1) {
        const existing = messages.value[index]!
        existing.data = { ...existing.data, ...message.data }
        existing.timestamp = message.timestamp
        existing.message_id = message.message_id
        return existing
      }
    } else if (type === 'agent_response') {
      // Dedupe by (message_id, index): transport replays / re-bound listeners may
      // deliver the same chunk twice, which would otherwise duplicate the text.
      const chunks = pendingChunks.value.get(message.message_id) ?? []
      const incomingIndex = chunkIndex(message)
      const seenAt = chunks.findIndex((chunk) => chunkIndex(chunk) === incomingIndex)
      if (seenAt === -1) chunks.push(message)
      else chunks[seenAt] = message
      pendingChunks.value.set(message.message_id, chunks)
      const merged = mergeAgentResponseChunks(chunks)
      const index = messages.value.findIndex(
        (m) => m.message_type === 'agent_response' && m.message_id === message.message_id,
      )
      if (index !== -1) {
        const existing = messages.value[index]!
        existing.data = { ...existing.data, content: JSON.stringify(merged) }
        existing.timestamp = message.timestamp
        return existing
      }
      messages.value.push({ ...message, data: { ...message.data, content: JSON.stringify(merged) } })
      messageStates.value.set(message.message_id, emptyState())
      return message
    } else if (type === 'user_message') {
      const index = messages.value.findIndex(
        (m) => m.message_type === 'user_message' && m.message_id === message.message_id,
      )
      if (index !== -1) {
        const existing = messages.value[index]!
        existing.data = { ...existing.data, ...message.data }
        existing.turn_id = message.turn_id || existing.turn_id
        existing.agent_id = message.agent_id || existing.agent_id
        existing.timestamp = message.timestamp
        return existing
      }
    } else {
      const index = messages.value.findIndex((m) => m.message_id === message.message_id)
      if (index !== -1) {
        const existing = messages.value[index]!
        existing.data = { ...existing.data, ...message.data }
        existing.timestamp = message.timestamp
        return existing
      }
    }
    messages.value.push(message)
    messageStates.value.set(message.message_id, emptyState())
    return message
  }

  function addMessage(message: Message): void {
    const processed = processMessage(message)
    if (processed) addMessageToList(processed)
  }

  function addSystemMessage(content: string): void {
    addMessageToList({
      message_id: `system_${Date.now()}`,
      message_type: 'system_message',
      timestamp: new Date().toISOString(),
      role: 'system',
      sender_id: 'system',
      data: { content },
    })
  }

  async function loadHistory(
    id: string,
    more = false,
    executionId?: string,
    options: LoadHistoryOptions = {},
  ): Promise<void> {
    if (more) {
      // 首屏（或重载）还在飞行中时不能翻页：已加载范围还没确定，重拉第一页毫无意义，
      // 而且乐观的 `hasMoreHistory` 会让顶部按钮在此时就能点。
      if (loadingMore.value || loading.value || !hasMoreHistory.value) return
      loadingMore.value = true
    } else {
      // 整页重载取代一切：先把翻页标记复位，避免在飞的翻页响应收尾时把新加载的
      // 标志位提前灭掉（骨架屏闪一下、滚动守卫提前放开）。
      loadGeneration += 1
      loading.value = true
      loadingMore.value = false
      historySkip.value = 0
      historyLoaded.value = false
      // Optimistic during the initial fetch so a still-unknown page count shows the
      // control; settles to `skip < total` (false for an empty session) once it resolves.
      hasMoreHistory.value = true
      // Mode switch / refresh keeps the live messages received so far (they may not be
      // persisted yet); reload paths (undo/redo) drop them so reverted rows disappear.
      if (!options.preserveLive) messages.value = []
    }
    const generation = loadGeneration
    try {
      // 一次加载可能要连翻几页：服务端有行、但全被列表过滤掉（权限请求 / step 事件 /
      // 被隐藏的 explorer 行都会落库）时不能原地干等下一次点击。判据是**可见行**——
      // 「有 50 行被合并」不等于用户看得见任何东西。
      for (let page = 0; page < MAX_PAGING_PAGES; page += 1) {
        // 第一页之后一律按「向上翻页」处理：整页重载（首屏 / 撤销后重载）一旦确认
        // 这一页渲染不出可见行，也要继续往更早的页走，直到翻出可见行为止。
        const prepending = more || page > 0
        const result = await fetchPage({ id, more: prepending, executionId, generation, limit: PAGE_SIZE, options })
        // `null`：会话已切换 / 整页重载已取代本次请求，响应被丢弃，直接收手。
        if (!result) break
        // 翻出了新的可见行 ⇒ 有进展。
        if (result.visibleAdded > 0) break
        // 首屏/重载：列表里本来就有可见行（例如还没落库的实时消息）⇒ 屏幕不是空的。
        // 翻页（Load more）不能套用这条，否则「这一页什么也没加」会被误判成收敛。
        if (!prepending && result.visibleRows > 0) break
        if (!hasMoreHistory.value) break
      }
    } catch (err) {
      if (generation === loadGeneration && !more) ctx.feedback.error('加载消息历史失败，请刷新页面重试')
      void err
    } finally {
      // 只有「当前这一代」的请求才拥有标志位：被取代的响应收尾时不能把新一轮加载的
      // `loading` 提前灭掉。
      if (generation === loadGeneration) {
        if (more) loadingMore.value = false
        else loading.value = false
      }
    }
  }

  /**
   * 取一页消息历史并合并进列表。
   *
   * 返回 `null` 表示响应已过期（切会话 / 被整页重载取代）必须丢弃；否则回报这一页的
   * 进展口径——**可见行**才是用户能感知的进展，`processMessage` 之后的「可渲染行」
   * 数量不足以判断（被取消勾选的 agent 的行全都可渲染，但一条都不显示）。
   */
  async function fetchPage(request: {
    id: string
    more: boolean
    executionId?: string
    generation: number
    limit: number
    options: LoadHistoryOptions
  }): Promise<{ visibleAdded: number; visibleRows: number } | null> {
    const { id, more, executionId, generation, limit, options } = request
    const skip = more ? historySkip.value : 0
    const params = { session_id: id, skip, limit, execution_id: executionId }
    const response = await ctx.apiClient.call('getSessionMessages', params)
    // 切会话后迟到的响应不能被合并进来：旧逻辑会把上一个会话的消息灌进新列表，并把
    // `skip` / `total` / `historyLoaded` 覆盖成过期值。撤销后的整页重载同理（在飞的
    // 翻页响应会把刚被撤销的旧行重新插回来）。
    if (generation !== loadGeneration) return null
    historyTotal.value = response.total
    const history = response.messages.map((m) => processMessage(m, true)).filter((m): m is Message => m !== null)
    const known = new Set(messages.value.map((m) => m.message_id))
    const next = more
      ? applyHistoryPrepend({ apiMessages: history, existing: messages.value })
      : options.preserveLive
        ? applyHistoryPageWithLive({ apiMessages: history, liveMessages: messages.value })
        : applyHistoryReload({ apiMessages: history, liveMessages: messages.value })
    messages.value.splice(0, messages.value.length, ...next)
    // 只保留列表里还有的行的折叠状态：翻页（追加更早的一页）不会把已展开的
    // 工具参数 / 结果 / 推理重新折叠，被撤销的行则自动清掉。
    const states = new Map<string, MessageState>()
    for (const msg of next) states.set(msg.message_id, messageStates.value.get(msg.message_id) ?? emptyState())
    messageStates.value = states
    historySkip.value = skip + limit
    historyLoaded.value = true
    hasMoreHistory.value = historySkip.value < historyTotal.value
    const isVisible = visibilityFilter()
    let visibleAdded = 0
    let visibleRows = 0
    for (const msg of next) {
      if (!isVisible(msg)) continue
      visibleRows += 1
      if (!known.has(msg.message_id)) visibleAdded += 1
    }
    return { visibleAdded, visibleRows }
  }

  function resetHistory(): void {
    // 会话切换：让在飞的响应过期，否则旧会话的消息会被并进新列表。
    loadGeneration += 1
    historySkip.value = 0
    historyTotal.value = 0
    historyLoaded.value = false
    hasMoreHistory.value = false
    loading.value = false
    loadingMore.value = false
  }

  return {
    messages,
    filteredMessages,
    messageStates,
    pendingChunks,
    loading,
    loadingMore,
    hasMoreHistory,
    historySkip,
    historyTotal,
    historyLoaded,
    messagesContainer,
    processMessage,
    addMessage,
    addSystemMessage,
    mergeAgentResponseChunks,
    loadHistory,
    resetHistory,
  }
}

export type { MessageFileRef }
