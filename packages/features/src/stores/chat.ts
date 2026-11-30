// Chat store: thin composition of the message/turn/permission/runner/realtime slices.
// Field names (`input`, `runnerAlive`, ...) are the Web-compatible names; VS Code
// adapters map `inputText`/action aliases without a second state implementation.
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { Message, MessageFileRef } from '@broca/protocol'
import {
  messageEvent,
  requestResolvedEvent,
  toolCallEvent,
  permissionRequestEvent,
  socketLifecycleEvents,
  socketMessageEvents,
  webViewToExtensionChannels,
} from '@broca/protocol'
import { currentRouteSessionId, onViewportResize, useCtx, viewportWidth } from './context.ts'
import { createMessagesSlice } from './messagesSlice.ts'
import { createTurnsSlice } from './turnsSlice.ts'
import type { TurnSummary } from './turnsSlice.ts'
import { createPermissionSlice } from './permissionSlice.ts'
import { createRunnerSlice } from './runnerSlice.ts'
import { useAgentStore } from './agent.ts'
import { useRealtimeStore } from './realtime.ts'
import type { Subscription } from './realtimeSlice.ts'
import { readDisplayMode } from './preferences.ts'

const AGENT_QUERY = socketMessageEvents.agent_query.name
const TURN_START = socketMessageEvents.turn_start.name
const TURN_END = socketMessageEvents.turn_end.name
const COMMAND_RESULT = socketMessageEvents.command_result.name
const AGENT_RESPONSE = socketMessageEvents.agent_response.name
const CONNECT = socketLifecycleEvents.connect.name
const DISCONNECT = socketLifecycleEvents.disconnect.name

type ToggleKey = 'showParameters' | 'showResult' | 'showReasoning'

export const useChatStore = defineStore('chat', () => {
  const agentStore = useAgentStore()
  const realtime = useRealtimeStore()
  const ctx = useCtx()
  const sessionId = ref('')
  const input = ref('')
  const connectingSession = ref(false)
  const executionId = ref<string | undefined>()
  // 首屏就按真实视口初始化：移动端两侧栏是整屏浮层，若在 onMounted 的
  // checkMobile() 才收起，首帧会先闪出两个侧栏。导航钩子在宿主挂载 store
  // 之前就已注入（Web / VS Code 均如此）。
  const isMobile = ref(viewportWidth() < 1024)
  const showLeftSidebar = ref(!isMobile.value)
  const showRightSidebar = ref(!isMobile.value)
  const cleanupHandlers: Array<() => void> = []
  let preDisconnectStatuses = new Map<string, string>()
  let agentRefreshTimer: ReturnType<typeof setInterval> | null = null
  // 当前 session 的订阅句柄。切换会话时必须显式释放，否则旧 session 会一直
  // 留在 realtime 的引用计数表里，重连时还会被重新订阅。
  let sessionSubscription: Subscription | null = null
  // 快速连续切换时，上一轮 bootstrap 的异步结果（尤其是 subscribe）必须作废。
  let bootstrapGeneration = 0

  async function releaseSessionSubscription(): Promise<void> {
    const subscription = sessionSubscription
    sessionSubscription = null
    await subscription?.unsubscribe()
  }

  /** Periodic agent refresh (10 s): keeps status accurate during long tool calls. */
  function startAgentRefresh(): void {
    stopAgentRefresh()
    agentRefreshTimer = setInterval(() => {
      if (sessionId.value) {
        void agentStore.fetchAgents(sessionId.value, { preserveRunning: true })
      }
    }, 10_000)
  }
  function stopAgentRefresh(): void {
    if (agentRefreshTimer) {
      clearInterval(agentRefreshTimer)
      agentRefreshTimer = null
    }
  }

  const messages = createMessagesSlice({
    visibleAgentIds: () => agentStore.visibleAgentIds,
    agentsLength: () => agentStore.agents.length,
  })
  const runner = createRunnerSlice(() => sessionId.value)
  const turns = createTurnsSlice({
    sessionId: () => sessionId.value,
    executionId: () => executionId.value,
    visibleAgentIds: () => agentStore.visibleAgentIds,
    agentName: (id) => agentStore.agents.find((a) => a.agent_id === id)?.name || id,
    defaultAgentId: () => agentStore.currentAgentId,
    historyLoaded: () => messages.historyLoaded.value,
    loadHistory: messages.loadHistory,
  })
  const permission = createPermissionSlice({ realtime, sessionId: () => sessionId.value })
  turns.registerDialogCloser((id) => permission.closeDialogsForTurn(id))

  /**
   * Reconciliation doesn't go through a `turn_end` broadcast, so the normal agent
   * status fan-out in `handleIncomingMessage` never runs. Park agents whose last
   * active turn was finalized (and only those — a still-active turn keeps them busy).
   */
  async function reconcileWithAgentStatus(options: { forceTerminal?: boolean }): Promise<void> {
    const beforeAgents = new Set(turns.turnSummaries.value.filter((t) => t.isActive).map((t) => t.agentId))
    await turns.reconcileActiveTurns(options)
    for (const agentId of beforeAgents) {
      if (!turns.turnSummaries.value.some((t) => t.agentId === agentId && t.isActive)) {
        agentStore.updateAgentStatus(agentId, 'idle')
      }
    }
  }

  // Runner polling turns `alive → dead` without emitting `turn_end`; a lost
  // compensation broadcast would otherwise leave cards stuck on 「进行中」.
  watch(runner.runnerAlive, (alive, wasAlive) => {
    if (alive || !wasAlive || !sessionId.value || connectingSession.value) return
    void reconcileWithAgentStatus({ forceTerminal: true }).catch(() => {})
  })

  const urlSessionId = computed(() => currentRouteSessionId())

  function toggleMessageState(messageId: string, key: ToggleKey): void {
    const current = messages.messageStates.value.get(messageId)
    const next: Record<ToggleKey, boolean> = {
      showParameters: false,
      showResult: false,
      showReasoning: false,
      ...(current || {}),
    }
    next[key] = !next[key]
    messages.messageStates.value.set(messageId, next)
  }

  function checkMobile(): void {
    const mobile = viewportWidth() < 1024
    const wasMobile = isMobile.value
    isMobile.value = mobile
    if (mobile) {
      // 移动端两侧栏都是整屏浮层：初始（以及从桌面切过来时）必须都收起，
      // 否则两个 z-index 相同的浮层叠在一起，关掉一个仍有一个挡住聊天区。
      // 已经是移动端时保留用户当前打开的那一侧（旋转屏幕不应重置）。
      if (!wasMobile) {
        showLeftSidebar.value = false
        showRightSidebar.value = false
      }
    } else {
      showLeftSidebar.value = true
      showRightSidebar.value = true
    }
  }

  function parseMention(text: string): { targetAgentId: string | null; cleanText: string } {
    return agentStore.parseMention(text)
  }

  function handleIncomingMessage(message: Message): void {
    if (message.message_type === 'error' && message.data?.error_code === 'CLIENT_NOT_FOUND') return
    const type = message.message_type
    if (type === COMMAND_RESULT) {
      const result = message.data?.result
      const command = message.data?.command
      const ok = Boolean(result && typeof result === 'object' && (result as { code?: number }).code === 0)
      if ((command === 'undo' || command === 'redo') && ok) {
        if (command === 'undo') {
          runner.showRedoButton.value = true
          runner.redoReceiverId.value = message.sender_id
        } else runner.clearRedo()
        void messages.loadHistory(sessionId.value, false, executionId.value)
        void turns.loadTurnHistory(sessionId.value, false, executionId.value, true)
      } else if (command === 'clear_context' || command === 'clear_all_context' || command === 'clear_history') {
        messages.addMessage(message)
        if (command === 'clear_history') {
          void messages.loadHistory(sessionId.value, false, executionId.value)
          void turns.loadTurnHistory(sessionId.value, false, executionId.value, true)
        }
      }
      return
    }
    if (type !== COMMAND_RESULT) runner.clearRedo()
    // Step markers never join the message list; they only advance the turn card
    // (main parity: `processMessage` routed them for **every** session, not just
    // orchestration ones). Dropping them here left `currentTool` set for the whole
    // turn, so the card stayed on 「当前调用」 while the model was actually thinking,
    // and `totalSteps` never grew.
    if (type === 'step_start' || type === 'step_end') {
      turns.updateTurnSummaryOnStepEvent(message)
      return
    }
    messages.addMessage(message)
    if (type === TURN_START) {
      const id = message.sender_id || agentStore.currentAgentId
      agentStore.updateAgentStatus(id, 'running')
      turns.handleTurnStart(message)
    } else if (type === TURN_END) {
      const id = message.sender_id || agentStore.currentAgentId
      agentStore.updateAgentStatus(id, 'idle')
      turns.handleTurnEnd(message)
    } else if (runner.isAgentOrchestration.value) {
      turns.updateTurnSummaryOnMessage(message)
      return
    }
    if (['tool_call', 'agent_response', 'user_message', 'error', 'agent_error'].includes(type)) {
      turns.updateTurnSummaryOnMessage(message)
    }
  }

  /**
   * Bind transport listeners exactly once (main parity: handlers live in `init()`).
   * Re-binding on every session switch used to stack listeners, so each streaming
   * chunk was ingested N times and the response text duplicated.
   */
  let transportBound = false
  function bindTransport(): void {
    if (transportBound) return
    transportBound = true
    cleanupHandlers.push(
      realtime.on(messageEvent.name, (payload) => handleIncomingMessage(payload as Message)),
      realtime.on(permissionRequestEvent.name, (payload) => permission.onPermissionRequest(payload as Message)),
      realtime.on(AGENT_QUERY, (payload) => permission.onAgentQuery(payload as Message)),
      realtime.on(requestResolvedEvent.name, (payload) => permission.onRequestResolved(payload as Message)),
      ...[toolCallEvent.name, AGENT_RESPONSE].map((name) =>
        realtime.on(name, (payload) => {
          const message = payload as Message
          const id = message.sender_id || agentStore.currentAgentId
          agentStore.updateAgentStatus(id, 'running')
        }),
      ),
      realtime.on(CONNECT, () => {
        if (preDisconnectStatuses.size) {
          agentStore.agents = agentStore.agents.map((agent) => ({
            ...agent,
            status: preDisconnectStatuses.get(agent.agent_id) || 'idle',
          })) as typeof agentStore.agents
          preDisconnectStatuses.clear()
        } else {
          agentStore.agents = agentStore.agents.map((agent) => ({
            ...agent,
            status: agent.status === 'disconnected' ? 'idle' : agent.status,
          })) as typeof agentStore.agents
        }
        // 断线期间丢失的 turn_end 补偿广播由重连对账兜底。首屏 bootstrap 期间
        // 跳过：那时历史加载马上会用后端权威数据覆盖卡片；同时避免与首次订阅竞态。
        if (sessionId.value && !connectingSession.value) {
          const status = runner.runnerInfo.value?.status
          void reconcileWithAgentStatus({
            forceTerminal: status === 'dead' || status === 'none',
          }).catch(() => {})
        }
      }),
      realtime.on(DISCONNECT, () => {
        preDisconnectStatuses = new Map(agentStore.agents.map((a) => [a.agent_id, a.status]))
        agentStore.agents = agentStore.agents.map((a) => ({ ...a, status: 'disconnected' })) as typeof agentStore.agents
      }),
    )
  }

  async function doConnect(): Promise<void> {
    bindTransport()
    await realtime.connect()
  }

  async function doSubscribe(generation = bootstrapGeneration): Promise<void> {
    const targetSessionId = sessionId.value
    const subscription = await realtime.subscribe(targetSessionId, false)
    // subscribe 内部有 await：解析期间用户可能已经切走。此时刚拿到的句柄必须
    // 立刻退订，否则它会绕开 cleanupSession 变成一条永久残留的旧订阅。
    if (generation !== bootstrapGeneration || targetSessionId !== sessionId.value || !targetSessionId) {
      await subscription.unsubscribe()
      return
    }
    await releaseSessionSubscription()
    sessionSubscription = subscription
  }

  async function sendUserMessage(
    content?: string,
    targetAgentId?: string,
    files?: Array<Record<string, unknown>>,
  ): Promise<void> {
    let text = content ?? input.value.trim()
    if (!text && (!files || !files.length)) return
    const parsed = targetAgentId ? { targetAgentId: null as string | null, cleanText: text } : parseMention(text)
    const target = parsed.targetAgentId || targetAgentId || agentStore.currentAgentId
    const cleanText = parsed.cleanText
    if (!cleanText.trim() && (!files || !files.length)) return
    if (!content) input.value = ''
    const messageId = `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`
    messages.addMessage({
      message_id: messageId,
      message_type: 'user_message',
      timestamp: new Date().toISOString(),
      role: 'user',
      sender_id: 'user',
      receiver_id: target,
      data: { content: cleanText, ...(files?.length ? { files: files as unknown as MessageFileRef[] } : {}) },
    })
    await realtime.sendUserMessage({ messageId, content: cleanText, receiverId: target, files })
  }

  async function sendAbort(agentId?: string): Promise<void> {
    const target = agentId || agentStore.currentAgentId
    if (agentStore.getAgentById(target)?.status !== 'running') return
    await realtime.sendAbort({ receiverId: target })
  }

  /**
   * Undo a single message (main parity): user messages revert the whole turn,
   * tool calls / agent responses revert to that step. Orchestration sessions
   * expose no per-message undo.
   */
  async function undoMessage(message: Message): Promise<void> {
    if (runner.isAgentOrchestration.value || !sessionId.value) return
    const level: 'turn' | 'step' = message.message_type === 'user_message' ? 'turn' : 'step'
    const receiverId =
      level === 'turn' ? message.receiver_id || message.agent_id : message.agent_id || message.sender_id
    await realtime.sendUndo({
      targetMessageId: message.message_id,
      level,
      receiverId,
      subscription: sessionId.value,
    })
  }

  /** Undo a whole turn from its card (uses the turn's last message id). */
  async function undoTurn(turn: TurnSummary): Promise<void> {
    if (runner.isAgentOrchestration.value || !sessionId.value || !turn.lastMessageId) return
    await realtime.sendUndo({
      targetMessageId: turn.lastMessageId,
      level: 'turn',
      receiverId: turn.agentId,
      subscription: sessionId.value,
    })
  }

  /** Infinite-scroll entry point: loads the next page for the active display mode. */
  async function loadMore(): Promise<void> {
    if (!sessionId.value) return
    if (turns.displayMode.value === 'concise') {
      if (turns.hasMoreTurns.value && !turns.loadingMoreTurns.value) {
        await turns.loadTurnHistory(sessionId.value, true, executionId.value)
      }
      return
    }
    // 明细模式可能还没拉过历史（例如一直停留在精简模式）：先补第一页，
    // 不能因为 `hasMoreHistory` 还是初始值就当成「没有更多」。
    if (!messages.historyLoaded.value) {
      // 首屏已经在飞行中：再发一次第一页只是重复请求，等它落地即可。
      if (messages.loading.value) return
      await messages.loadHistory(sessionId.value, false, executionId.value, { preserveLive: true })
      return
    }
    if (messages.hasMoreHistory.value && !messages.loadingMore.value) {
      await messages.loadHistory(sessionId.value, true, executionId.value)
    }
  }

  /** Redo the last undone turn (shared footer button for both hosts). */
  async function redo(): Promise<void> {
    if (!sessionId.value || !runner.showRedoButton.value) return
    const receiverId = runner.redoReceiverId.value
    await realtime.sendRedo(receiverId ? { receiverId } : {})
    runner.clearRedo()
  }

  async function cleanupSession(): Promise<void> {
    // 先作废可能仍在途的 bootstrap（含它的 subscribe），再释放已持有的句柄。
    bootstrapGeneration += 1
    await releaseSessionSubscription()
    stopAgentRefresh()
    // 切换会话时必须清掉上一个会话的轮次摘要，否则 detail 模式下旧的 turn 卡片
    // 会留在新会话里（displayMode 的偏好保持不变，所以不整块 turns.reset()）。
    turns.turnSummaries.value = []
    turns.stopDurationTimer()
    messages.messages.value = []
    messages.messageStates.value.clear()
    messages.pendingChunks.value.clear()
    messages.resetHistory()
    permission.reset()
    agentStore.clearCache()
    runner.clearRedo()
    runner.reset()
  }

  async function autoConnectAndSubscribe(execId?: string): Promise<void> {
    const targetSessionId = urlSessionId.value
    if (!targetSessionId) return
    if (connectingSession.value && sessionId.value === targetSessionId) return
    if (sessionId.value && sessionId.value !== targetSessionId) await cleanupSession()
    // cleanupSession 里有 await：期间可能又来了一次导航，只让最后一次生效。
    if (urlSessionId.value !== targetSessionId) return
    const generation = ++bootstrapGeneration
    connectingSession.value = true
    sessionId.value = targetSessionId
    executionId.value = execId
    try {
      // 首屏的独立请求重叠：agents 与 connect 同时起飞；connect 完成后 subscribe
      // 与 runner 状态再并发。connect 必须先 resolve，否则 subscribe 会撞上未连接
      // 的 transport；历史加载则等整组完成，避免漏掉订阅期间到达的实时事件。
      const agentsReady = agentStore.fetchAgents(targetSessionId)
      await doConnect()
      if (generation !== bootstrapGeneration) return
      const settled = await Promise.allSettled([agentsReady, doSubscribe(generation), runner.fetchRunnerStatus()])
      if (generation !== bootstrapGeneration) return
      // allSettled 只负责“不丢任何一个 rejection”：仍按数组顺序抛出第一个失败，
      // 交给下方既有 catch 清空 sessionId（与全部串行 await 时的行为一致）。
      for (const result of settled) {
        if (result.status === 'rejected') throw result.reason
      }
      turns.displayMode.value = readDisplayMode(ctx, sessionId.value)
      if (turns.displayMode.value === 'concise') {
        await turns.loadTurnHistory(targetSessionId, false, executionId.value)
        if (generation !== bootstrapGeneration) return
        turns.startDurationTimer()
      } else {
        await messages.loadHistory(targetSessionId, false, executionId.value)
        if (generation !== bootstrapGeneration) return
      }
      runner.startRunnerPolling()
      startAgentRefresh()
    } catch {
      // 落后的 bootstrap 失败时不能把新会话的 id 一起清掉。
      if (generation === bootstrapGeneration) sessionId.value = ''
    } finally {
      if (generation === bootstrapGeneration) connectingSession.value = false
    }
  }

  function init(): void {
    checkMobile()
    cleanupHandlers.push(onViewportResize(checkMobile))
  }

  function cleanup(): void {
    bootstrapGeneration += 1
    void releaseSessionSubscription()
    stopAgentRefresh()
    for (const handler of cleanupHandlers.splice(0)) handler()
    cleanupHandlers.length = 0
    transportBound = false
    connectingSession.value = false
    sessionId.value = ''
    agentStore.agents = []
    messages.messages.value = []
    messages.messageStates.value.clear()
    messages.pendingChunks.value.clear()
    messages.resetHistory()
    turns.reset()
  }

  return {
    connected: computed(() => realtime.connected),
    connecting: computed(() => realtime.connecting),
    connectingSession,
    sessionId,
    input,
    loading: messages.loading,
    loadingMore: messages.loadingMore,
    hasMoreHistory: messages.hasMoreHistory,
    historyLoaded: messages.historyLoaded,
    executionId,
    showRedoButton: runner.showRedoButton,
    redoReceiverId: runner.redoReceiverId,
    isAgentOrchestration: runner.isAgentOrchestration,
    messagesContainer: messages.messagesContainer,
    showLeftSidebar,
    showRightSidebar,
    isMobile,
    urlSessionId,
    permissionDialog: permission.permissionDialog,
    agentQueryDialog: permission.agentQueryDialog,
    messages: messages.messages,
    filteredMessages: messages.filteredMessages,
    messageStates: messages.messageStates,
    pendingChunks: messages.pendingChunks,
    statusText: computed(() => realtime.statusText),
    toggleToolParameters: (id: string) => toggleMessageState(id, 'showParameters'),
    toggleToolResult: (id: string) => toggleMessageState(id, 'showResult'),
    toggleReasoning: (id: string) => toggleMessageState(id, 'showReasoning'),
    toggleLeftSidebar() {
      showLeftSidebar.value = !showLeftSidebar.value
      // 无条件关掉另一侧：即使外部状态曾出现两侧同开，点一次也能彻底收起浮层。
      showRightSidebar.value = false
    },
    toggleRightSidebar() {
      showRightSidebar.value = !showRightSidebar.value
      showLeftSidebar.value = false
    },
    addMessage: messages.addMessage,
    addSystemMessage: messages.addSystemMessage,
    init,
    cleanup,
    sendUserMessage,
    sendAbort,
    undoMessage,
    undoTurn,
    loadMore,
    redo,
    respondPermission: permission.respondPermission,
    respondUserAnswer: permission.respondUserAnswer,
    doConnect,
    doSubscribe,
    loadHistory: messages.loadHistory,
    parseMention,
    autoConnectAndSubscribe,
    cleanupSession,
    displayMode: turns.displayMode,
    turnSummaries: turns.turnSummaries,
    filteredTurnSummaries: turns.filteredTurnSummaries,
    loadingMoreTurns: turns.loadingMoreTurns,
    loadingTurns: turns.loadingTurns,
    hasMoreTurns: turns.hasMoreTurns,
    loadTurnHistory: turns.loadTurnHistory,
    toggleDisplayMode: turns.toggleDisplayMode,
    setDisplayMode: turns.setDisplayMode,
    startDurationTimer: turns.startDurationTimer,
    stopDurationTimer: turns.stopDurationTimer,
    pendingScrollPercentage: turns.pendingScrollPercentage,
    runnerInfo: runner.runnerInfo,
    runnerLoading: runner.runnerLoading,
    restartingRunner: runner.restartingRunner,
    stoppingRunner: runner.stoppingRunner,
    runnerAlive: runner.runnerAlive,
    fetchRunnerStatus: runner.fetchRunnerStatus,
    restartRunner: runner.restartRunner,
    stopRunner: runner.stopRunner,
    startRunnerPolling: runner.startRunnerPolling,
    stopRunnerPolling: runner.stopRunnerPolling,
    // Shared-layer API used by permission/turn slices and VS Code adapters.
    onRequestResolved: permission.onRequestResolved,
    closeDialogsForRequest: permission.closeDialogsForRequest,
    closeDialogsForTurn: permission.closeDialogsForTurn,
    registerCallback: permission.registerCallback,
    onPermissionRequest: permission.onPermissionRequest,
    onAgentQuery: permission.onAgentQuery,
    onTurnStart: turns.handleTurnStart,
    onTurnEnd: turns.handleTurnEnd,
    updateTurnSummaryOnMessage: turns.updateTurnSummaryOnMessage,
    updateTurnSummaryOnStepEvent: turns.updateTurnSummaryOnStepEvent,
    subscriptionCounts: computed(() => realtime.subscriptionCounts),
    subscribeCrew: realtime.subscribeCrew,
  }
})

// Expose the protocol names used by adapters without re-declaring literals.
export const chatEventNames = {
  message: messageEvent.name,
  requestResolved: requestResolvedEvent.name,
  agentQuery: AGENT_QUERY,
  sendMessage: webViewToExtensionChannels.sendMessage.name,
}
