// Connection, subscription refcounts, reconnect recovery and outbound commands.
// All transport access goes through Realtime; no socket/channel literals live here.
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import {
  crewEvent,
  crewSubscription,
  messageEvent,
  socketLifecycleEvents,
  webViewToExtensionChannels,
} from '@broca/protocol'
import type { Message, Unsubscribe } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'

export type EventHandler = (payload: unknown) => void

/** Callable for legacy Web callers; also carries `unsubscribe()` for shared code. */
export interface Subscription {
  (): Promise<void>
  unsubscribe(): Promise<void>
}

function makeSubscription(release: () => Promise<void>): Subscription {
  const subscription = (() => release()) as Subscription
  subscription.unsubscribe = subscription
  return subscription
}

interface RefCounted {
  count: number
  /** `undefined` = 只 join、不投递（会话频道）；重连恢复时必须原样传回去。 */
  handler?: EventHandler
  unsubscribe?: Unsubscribe
}

export interface RealtimeSlice {
  connected: Ref<boolean>
  connecting: Ref<boolean>
  statusText: ComputedRef<string>
  subscriptionCounts: Ref<Record<string, number>>
  on(name: string, handler: EventHandler): Unsubscribe
  onMessage(handler: (message: Message) => void): Unsubscribe
  connect(): Promise<void>
  disconnect(): void
  subscribe(sessionId: string, includeCrew?: boolean): Promise<Subscription>
  /** Crew panel subscribes only to `crew:<session_id>` — isolated from chat. */
  subscribeCrew(sessionId: string): Promise<Subscription>
  sendUserMessage(params: {
    messageId: string
    content: string
    receiverId?: string
    subscription?: string
    files?: unknown
  }): Promise<void>
  sendAbort(params: { subscription?: string; receiverId?: string }): Promise<void>
  respondPermission(params: {
    granted: boolean
    session_action?: string
    requestId?: string
    receiverId?: string
    subscription?: string
  }): Promise<void>
  sendUserAnswer(params: {
    answer: string
    requestId?: string
    receiverId?: string
    subscription?: string
  }): Promise<void>
  sendUndo(params: {
    targetMessageId?: string
    level?: 'turn' | 'step'
    subscription?: string
    receiverId?: string
  }): Promise<void>
  sendRedo(params: { receiverId?: string }): Promise<void>
  cleanup(): void
}

/** Pinia store view of the slice: refs/computed are unwrapped by defineStore. */
export type RealtimePort = Omit<RealtimeSlice, 'connected' | 'connecting' | 'statusText' | 'subscriptionCounts'> & {
  connected: boolean
  connecting: boolean
  statusText: string
  subscriptionCounts: Record<string, number>
}

const CONNECT = socketLifecycleEvents.connect.name
const DISCONNECT = socketLifecycleEvents.disconnect.name

export function createRealtimeSlice(): RealtimeSlice {
  const ctx = useCtx()
  const connected = ref(false)
  const connecting = ref(false)
  const statusText = computed(() => (connected.value ? '已连接' : connecting.value ? '连接中...' : '未连接'))
  const subscriptionCounts = ref<Record<string, number>>({})
  const handlers = new Map<string, Set<EventHandler>>()
  const transportUnsubs = new Map<string, Unsubscribe>()
  const subscriptions = new Map<string, RefCounted>()
  let connectPromise: Promise<void> | null = null

  function dispatch(name: string, payload: unknown): void {
    const set = handlers.get(name)
    if (!set) return
    for (const handler of [...set]) handler(payload)
  }

  function on(name: string, handler: EventHandler): Unsubscribe {
    let set = handlers.get(name)
    if (!set) {
      set = new Set()
      handlers.set(name, set)
      transportUnsubs.set(
        name,
        ctx.realtime.on(name, (payload) => dispatch(name, payload)),
      )
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
      if (set?.size === 0) {
        handlers.delete(name)
        transportUnsubs.get(name)?.()
        transportUnsubs.delete(name)
      }
    }
  }

  function onMessage(handler: (message: Message) => void): Unsubscribe {
    return on(messageEvent.name, (payload) => handler(payload as Message))
  }

  function syncCounts(): void {
    const counts: Record<string, number> = {}
    for (const [channel, entry] of subscriptions) counts[channel] = entry.count
    subscriptionCounts.value = counts
  }

  /** Re-subscribe every still-wanted channel after a transport reconnect. */
  function recoverSubscriptions(): void {
    for (const [channel, entry] of subscriptions) {
      if (entry.count <= 0) continue
      entry.unsubscribe?.()
      entry.unsubscribe = ctx.realtime.subscribe(channel, entry.handler)
    }
  }

  on(CONNECT, () => {
    connected.value = true
    connecting.value = false
    recoverSubscriptions()
  })
  on(DISCONNECT, () => {
    connected.value = false
    connecting.value = false
  })
  // Crew events arrive through the isolated subscription handler registered in
  // `subscribe()`; they must never be re-dispatched from the generic event bus.

  async function connect(): Promise<void> {
    if (connected.value) return
    if (connectPromise) return connectPromise
    connecting.value = true
    connectPromise = (async () => {
      try {
        await ctx.realtime.connect()
      } catch (error) {
        connecting.value = false
        ctx.feedback.error(errorText(error, '连接失败'))
        throw error
      } finally {
        connectPromise = null
      }
    })()
    return connectPromise
  }

  function disconnect(): void {
    connectPromise = null
    ctx.realtime.disconnect()
    connected.value = false
    connecting.value = false
  }

  async function subscribeChannel(channel: string, handler?: EventHandler): Promise<void> {
    const existing = subscriptions.get(channel)
    if (existing) {
      existing.count += 1
      syncCounts()
      return
    }
    const entry: RefCounted = { count: 1, handler, unsubscribe: undefined }
    subscriptions.set(channel, entry)
    try {
      entry.unsubscribe = ctx.realtime.subscribe(channel, handler)
    } catch (error) {
      subscriptions.delete(channel)
      ctx.feedback.error(errorText(error, `订阅 ${channel} 失败`))
      throw error
    }
    syncCounts()
  }

  function releaseChannel(channel: string): void {
    const entry = subscriptions.get(channel)
    if (!entry) return
    entry.count -= 1
    if (entry.count > 0) {
      syncCounts()
      return
    }
    subscriptions.delete(channel)
    entry.unsubscribe?.()
    syncCounts()
  }

  async function subscribe(sessionId: string, includeCrew = false): Promise<Subscription> {
    const id = sessionId.trim()
    if (!id) {
      ctx.feedback.warn('请输入 session_id')
      return makeSubscription(async () => {})
    }
    const channels = [id]
    if (includeCrew) channels.push(crewSubscription(id))
    for (const channel of channels) {
      // 会话频道**只 join，不传 handler**：投递归通用 `message` 总线独占
      // （`chat.bindTransport()` 只绑定一次）。传输层把 `subscribe(sessionId)` 映射到的
      // 正是那个同名频道（`subscriptionChannel()` → `MESSAGE_CHANNEL`，两端一致），
      // 再挂一个 `dispatch(messageEvent.name, …)` 会让每条入站 Message 被处理两遍：
      //   - 消息列表按 message_id / chunk index 去重，看不出来；
      //   - turn 卡片的 `totalSteps += 1` 没有去重 ⇒ 步骤数直接翻倍。
      // 编排频道（`crew:<sid>` → `crewEvent`）与通用总线不同名，仍由这里投递。
      const handler =
        channel === id ? undefined : (payload: unknown) => dispatch(crewEvent.name, payload)
      await subscribeChannel(channel, handler)
    }
    let released = false
    return makeSubscription(async () => {
      if (released) return
      released = true
      for (const channel of [...channels].reverse()) releaseChannel(channel)
    })
  }

  async function subscribeCrew(sessionId: string): Promise<Subscription> {
    const id = sessionId.trim()
    if (!id) return makeSubscription(async () => {})
    const channel = crewSubscription(id)
    await subscribeChannel(channel, (payload) => dispatch(crewEvent.name, payload))
    let released = false
    return makeSubscription(async () => {
      if (released) return
      released = true
      releaseChannel(channel)
    })
  }

  async function emit(name: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await ctx.realtime.emit(name, payload)
    } catch (error) {
      ctx.feedback.error(errorText(error, '发送失败'))
    }
  }

  const sendUserMessage = (params: {
    messageId: string
    content: string
    receiverId?: string
    subscription?: string
    files?: unknown
  }) => emit(webViewToExtensionChannels.sendMessage.name, { ...params })
  const sendAbort = (params: { subscription?: string; receiverId?: string }) =>
    emit(webViewToExtensionChannels.abort.name, { ...params })
  const respondPermission = (params: {
    granted: boolean
    session_action?: string
    requestId?: string
    receiverId?: string
    subscription?: string
  }) => emit(webViewToExtensionChannels.respondPermission.name, { ...params })
  const sendUserAnswer = (params: { answer: string; requestId?: string; receiverId?: string; subscription?: string }) =>
    emit(webViewToExtensionChannels.respondAgentQuery.name, { ...params })
  const sendUndo = (params: {
    targetMessageId?: string
    level?: 'turn' | 'step'
    subscription?: string
    receiverId?: string
  }) => emit(webViewToExtensionChannels.undo.name, { ...params })
  const sendRedo = (params: { receiverId?: string }) => emit(webViewToExtensionChannels.redo.name, { ...params })

  function cleanup(): void {
    for (const [name, unsub] of transportUnsubs) {
      void name
      unsub()
    }
    transportUnsubs.clear()
    handlers.clear()
    for (const entry of subscriptions.values()) entry.unsubscribe?.()
    subscriptions.clear()
    syncCounts()
    disconnect()
  }

  return {
    connected,
    connecting,
    statusText,
    subscriptionCounts,
    on,
    onMessage,
    connect,
    disconnect,
    subscribe,
    subscribeCrew,
    sendUserMessage,
    sendAbort,
    respondPermission,
    sendUserAnswer,
    sendUndo,
    sendRedo,
    cleanup,
  }
}
