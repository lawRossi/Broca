/**
 * Web Realtime port backed by the tested BrocaSocketClient.
 * Event names come from the protocol table; no socket literals live here.
 */
import {
  messageDispatchPlan,
  subscriptionChannel,
  successEnvelope,
  webViewToExtensionChannels,
  type Message,
  type Realtime,
  type ResponseEnvelope,
  type Unsubscribe,
} from '@broca/protocol'
import { BrocaSocketClient } from './realtime'
import { readAuthUserId } from './authSession'

export function createWebRealtime(): Realtime {
  let client: BrocaSocketClient | null = null
  let connecting: Promise<void> | null = null
  const handlers = new Map<string, Set<(payload: unknown) => void>>()

  function dispatch(name: string, payload: unknown): void {
    for (const handler of handlers.get(name) ?? []) handler(payload)
  }

  function ensureClient(): BrocaSocketClient {
    if (client) return client
    // Empty/undefined VITE_BROCA_SOCKET_SERVER_URL => connect to the SAME
    // origin and let the dev server (Vite proxy) or the deployment proxy route
    // `/socket.io` to the backend (port 6666). This matches main, which passed
    // the env value straight to `io()` (empty => current origin). The previous
    // `${protocol}//${hostname}:6666` fallback bypassed the proxy and forced a
    // cross-protocol direct connection that fails in the standard
    // https-frontend / plain-HTTP-socket setup, leaving the UI "断开连接".
    const socketUrl = import.meta.env.VITE_BROCA_SOCKET_SERVER_URL
    client = new BrocaSocketClient({
      serverUrl: socketUrl || '',
      clientType: 'web',
      clientId: `browser_${Math.random().toString(16).slice(2)}`,
      userId: readAuthUserId(),
    })
    client.on('connect', () => dispatch('connect', { connected: true }))
    client.on('disconnect', () => dispatch('disconnect', ''))
    // 一条 Message 摊到哪些频道（`message` / `message_type` 子频道 / `crewEvent`）
    // 由共享 `messageDispatchPlan()` 定义一次，VS Code 适配器跑同一个函数。
    client.on('message', (message: Message) => {
      for (const [channel, payload] of messageDispatchPlan(message)) dispatch(channel, payload)
    })
    return client
  }

  const realtime: Realtime = {
    async connect() {
      if (connecting) return await connecting
      connecting = ensureClient().connect()
      try {
        await connecting
      } finally {
        connecting = null
      }
    },
    on(name, handler): Unsubscribe {
      const set = handlers.get(name) ?? new Set()
      set.add(handler)
      handlers.set(name, set)
      return () => {
        set.delete(handler)
        if (set.size === 0) handlers.delete(name)
      }
    },
    onMessage(handler): Unsubscribe {
      return realtime.on('message', (payload) => handler(payload as Message))
    },
    async emit(name, payload): Promise<ResponseEnvelope> {
      const values = (payload ?? {}) as Record<string, unknown>
      const socket = ensureClient()
      const table: Record<string, () => Promise<unknown>> = {
        [webViewToExtensionChannels.sendMessage.name]: () => socket.sendUserMessage(values as never),
        [webViewToExtensionChannels.abort.name]: () =>
          socket.sendCommand({
            command: 'abort',
            receiverId: String(values.receiverId ?? ''),
            subscription: String(values.subscription ?? ''),
          }),
        [webViewToExtensionChannels.undo.name]: () =>
          socket.sendCommand({
            command: 'undo',
            arguments: { target_message_id: values.targetMessageId, level: values.level },
            receiverId: String(values.receiverId ?? ''),
          }),
        [webViewToExtensionChannels.redo.name]: () =>
          socket.sendCommand({
            command: 'redo',
            receiverId: String(values.receiverId ?? ''),
          }),
        [webViewToExtensionChannels.respondPermission.name]: () => socket.sendPermissionResponse(values as never),
        [webViewToExtensionChannels.respondAgentQuery.name]: () => socket.sendUserAnswer(values as never),
      }
      const call = table[name]
      if (!call) return successEnvelope('noop', null)
      await call()
      return successEnvelope('emit', null)
    },
    subscribe(subscription, handler): Unsubscribe {
      const socket = ensureClient()
      void socket.subscribe(subscription).catch(() => undefined)
      // 订阅串 → 频道映射与 VS Code 适配器共用 `subscriptionChannel`（Web 对齐基准）。
      // 省略 handler = 只 join：普通会话映射到的就是通用 `message` 频道，
      // 那里已有常驻投递路径，再挂一个会让每条消息处理两遍（见端口文档）。
      const off = handler ? realtime.on(subscriptionChannel(subscription), handler) : undefined
      return () => {
        off?.()
        void socket.unsubscribe(subscription).catch(() => undefined)
      }
    },
    disconnect() {
      void client?.disconnect()
      client = null
      connecting = null
      handlers.clear()
    },
  }
  return realtime
}
