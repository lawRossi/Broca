/**
 * webview Realtime over the envelope messenger.
 * Refcounted subscriptions; `crew:<session_id>` isolation; no inline script/eval.
 */
import {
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
 * 宿主把所有 socket 消息统一塞进这一个 downlink（`message`），
 * 而消息的语义由 `payload.message_type` 决定 —— 摊派到哪些频道由共享
 * `messageDispatchPlan()` 决定，本文件不再自己判断。
 */
const MESSAGE_DOWNLINK = extensionToWebViewChannels.message.name

export function createRealtime(messenger: Messenger = getMessenger()): Realtime {
  /** name/subscription → { count, handlers, unsubscribe }. */
  const channels = new Map<string, { count: number; handlers: Set<Handler>; unsubscribe: Unsubscribe }>()
  const messageHandlers = new Set<Handler>()
  /**
   * 宿主最后上报的连接状态（`null` = 还没收到过）。
   *
   * 宿主把连接状态作为 downlink `connected` 下发，而共享的 `realtimeSlice` 只监听
   * 协议里的 `connect` / `disconnect`（Web 端由 socket.io 直接给出）。缺了这层翻译，
   * `connecting` 会永远停在 `true` —— 输入框显示「停止」、Enter 变成 abort。
   * 另记下最后一次状态，给晚注册的监听者重放（panel reload / crew 面板先建了 socket）。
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

  /** 摊到哪些频道由共享 `messageDispatchPlan()` 决定，与 Web 适配器同一份规则。 */
  function deliverMessage(payload: unknown): void {
    for (const handler of messageHandlers) handler(payload)
    for (const [channel, stepPayload] of messageDispatchPlan(payload as Message)) {
      dispatch(channel, stepPayload)
    }
  }

  messenger.onPush((envelope) => {
    if (envelope.name === CONNECTION_STATUS) {
      applyConnectionStatus(envelope.payload)
      return
    }
    if (envelope.name === MESSAGE_DOWNLINK) {
      deliverMessage(envelope.payload)
      return
    }
    // 保留端口 `onMessage` 的语义：除连接生命周期和统一 `message` 下联外，
    // 其余下联也送一份给 onMessage 监听者（与 Web 适配器的行为一致）。
    for (const handler of messageHandlers) handler(envelope.payload)
    dispatch(envelope.name, envelope.payload)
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
      messenger.notify('ready', {})
    },
    on(name, handler) {
      const entry = channel(name)
      entry.handlers.add(handler)
      entry.count += 1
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
      const key = subscriptionChannel(subscription)
      const entry = channel(key)
      // 省略 handler = 只 join（不注册投递回调）：普通会话映射到的就是通用 `message`
      // 频道，那里已有常驻投递路径，再挂一个会让每条消息处理两遍（见端口文档）。
      // 频道条目仍要建/销并计数 —— 宿主 downlink 常开，这里只管频道表的存活与释放。
      if (handler) entry.handlers.add(handler)
      entry.count += 1
      let released = false
      return () => {
        if (released) return
        released = true
        if (handler) entry.handlers.delete(handler)
        entry.count -= 1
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
