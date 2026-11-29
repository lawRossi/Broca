/**
 * Task 3.5b — webview Realtime over the envelope messenger.
 * Refcounted subscriptions; `crew:<session_id>` isolation; no inline script/eval.
 */
import {
  createDeliveryGate,
  extensionToWebViewChannels,
  messageDispatchPlan,
  socketLifecycleEvents,
  subscriptionChannel,
  type ConnectionStatus,
  type Message,
  type Realtime,
  type Unsubscribe,
} from '@broca/protocol'
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'

type Handler = (payload: unknown) => void

/** 共享 `realtimeSlice` 认的协议事件名（Web 端由 socket.io 直接给出）。 */
const CONNECT = socketLifecycleEvents.connect.name
const DISCONNECT = socketLifecycleEvents.disconnect.name
/** 宿主上报连接状态的 downlink 通道名。 */
const CONNECTION_STATUS = extensionToWebViewChannels.connected.name
/**
 * 宿主把所有 socket 消息统一塞进这一个 downlink（`{ type: 'message', payload: Message }`），
 * 而消息的语义由 `payload.message_type` 决定 —— 摊派到哪些频道由共享
 * `messageDispatchPlan()` 决定，本文件不再自己判断。
 */
const MESSAGE_DOWNLINK = extensionToWebViewChannels.message.name

export function createRealtime(messenger: Messenger = getMessenger()): Realtime {
  /** name/subscription → { count, handlers, unsubscribe legacy listener }. */
  const channels = new Map<string, { count: number; handlers: Set<Handler>; unsubscribe: Unsubscribe }>()
  const messageHandlers = new Set<Handler>()
  /**
   * 宿主最后上报的连接状态（`null` = 还没收到过）。
   *
   * 回归背景：VS Code 宿主把连接状态作为 downlink `connected` 下发，而共享的
   * `realtimeSlice` 只监听协议里的 `connect` / `disconnect`（Web 端由 socket.io
   * 直接给出）。缺了这层翻译，`connecting` 会永远停在 `true` —— 表现就是输入框
   * 一直显示「停止」、Enter 变成 abort、消息一条都发不出去。
   *
   * 另外记下最后一次状态，给「晚注册」的监听者重放：宿主可能在 store 注册监听
   * 之前就已上报（panel reload、crew 面板先建了 socket 等）。
   */
  let lastConnected: boolean | null = null

  function dispatch(name: string, payload: unknown): void {
    const entry = channels.get(name)
    if (entry) for (const handler of entry.handlers) handler(payload)
  }

  /** 把宿主的 `connected` 状态翻译成协议生命周期事件。 */
  function applyConnectionStatus(payload: unknown): void {
    const status = (payload ?? {}) as Partial<ConnectionStatus>
    // 只有显式 `connected: false` 才算断开（旧宿主可能只发 `{ connected: true }`）。
    const connected = status.connected !== false
    lastConnected = connected
    dispatch(connected ? CONNECT : DISCONNECT, connected ? { connected: true } : '')
  }

  /**
   * 同一载荷引用只投递一次的闸门（共享 `createDeliveryGate`）。
   *
   * `messenger` 对 downlink 名单里的名字**同时**走 legacy `{ type, payload }` 与 event
   * envelope 两条路（两条路的 payload 是同一个引用，为的是 Phase 3 迁移期两边都能用）。
   * 没有这道闸门，`agent_response` 的每个 chunk、`permission_request` 的每次请求
   * 都会被处理两遍。
   */
  const shouldDeliver = createDeliveryGate()

  /**
   * 派发一条 downlink `message`。
   *
   * 摊到哪些频道由共享 `messageDispatchPlan()` 决定 —— 与 Web 适配器
   * （`broca-web/frontend/src/platform/realtimeAdapter.ts`）**同一份规则**，其中包含
   * `payload.message_type` 子频道（权限/提问弹窗）与 `crewEvent`（编排面板）。
   * 这里刻意不再自己判断 message_type：手写的判断正是两端语义漂移的入口。
   */
  function deliverMessage(payload: unknown): void {
    if (!shouldDeliver(payload)) return
    for (const handler of messageHandlers) handler(payload)
    for (const [channel, stepPayload] of messageDispatchPlan(payload as Message)) {
      dispatch(channel, stepPayload)
    }
  }

  // Push envelopes from the host are dispatched by channel name.
  messenger.onPush((envelope) => {
    if (envelope.name === CONNECTION_STATUS) {
      applyConnectionStatus(envelope.payload)
      return
    }
    if (envelope.name === MESSAGE_DOWNLINK) {
      deliverMessage(envelope.payload)
      return
    }
    if (shouldDeliver(envelope.payload)) dispatch(envelope.name, envelope.payload)
  })

  // Legacy downlink messages are adapted by `type`. Phase 4.2 removes this path.
  messenger.onLegacy((message) => {
    // `connected` 不是一条 Message：只做生命周期翻译，不喂给 onMessage 订阅者。
    if (message.type === CONNECTION_STATUS) {
      applyConnectionStatus(message.payload)
      return
    }
    if (message.type === MESSAGE_DOWNLINK) {
      deliverMessage(message.payload)
      return
    }
    if (!shouldDeliver(message.payload)) return
    for (const handler of messageHandlers) handler(message.payload)
    dispatch(message.type, message.payload)
  })

  function channel(name: string): { count: number; handlers: Set<Handler>; unsubscribe: Unsubscribe } {
    let entry = channels.get(name)
    if (!entry) {
      const handlers = new Set<Handler>()
      entry = { count: 0, handlers, unsubscribe: () => undefined }
      channels.set(name, entry)
    }
    return entry
  }

  return {
    async connect() {
      messenger.postLegacy('ready', {})
    },
    on(name, handler) {
      const entry = channel(name)
      entry.handlers.add(handler)
      entry.count += 1
      // 晚注册重放：宿主可能在上面的 store 注册监听之前就已上报过 `connected`。
      if (name === CONNECT && lastConnected === true) handler({ connected: true } as unknown)
      let released = false
      return () => {
        if (released) return
        released = true
        entry.handlers.delete(handler)
        entry.count -= 1
        if (entry.count === 0) channels.delete(name)
      }
    },
    onMessage(handler) {
      messageHandlers.add(handler as Handler)
      return () => messageHandlers.delete(handler as Handler)
    },
    async emit(name, payload) {
      return await messenger.call(name, payload)
    },
    subscribe(subscription, handler) {
      /**
       * 与 Web 适配器同一套映射：`crew:<session_id>` 只听编排事件，会话频道只听消息流。
       *
       * 服务端的订阅（socket `subscribe` / 引用计数）由宿主 `extension/socket.ts`
       * 持有，这里的 `subscribe` 只是「订阅串 → store 回调」的翻译层，必须落到宿主
       * 真实会下发的 downlink 名上。
       *
       * 回归背景：此前按订阅串本身注册频道（`crew:<sid>`），而宿主下发的 downlink 名
       * 是 `crewEvent` —— `realtimeSlice.subscribeCrew()` 的回调永远不会被调用，
       * 编排面板在 VS Code 里收不到任何实时事件（Web 端正常）。
       */
      const key = subscriptionChannel(subscription)
      const entry = channel(key)
      entry.handlers.add(handler)
      entry.count += 1
      let released = false
      return () => {
        if (released) return
        released = true
        entry.handlers.delete(handler)
        entry.count -= 1
        // 按**映射后**的频道名回收：用订阅串（`crew:s-1`）删不掉 `crewEvent` 的条目，
        // 会在 map 里留下一个永不命中的死 key。
        if (entry.count === 0) channels.delete(key)
      }
    },
    disconnect() {
      for (const entry of channels.values()) entry.unsubscribe()
      channels.clear()
      messageHandlers.clear()
      lastConnected = null
    },
  }
}
