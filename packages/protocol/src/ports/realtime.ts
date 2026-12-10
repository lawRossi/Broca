import type { Message } from '../types/index.ts'
import type { PushEnvelope, ResponseEnvelope } from './envelope.ts'

export type Unsubscribe = () => void

export interface Realtime {
  connect(options?: { readonly sessionId?: string; readonly url?: string }): Promise<void>
  on(name: string, handler: (payload: unknown) => void): Unsubscribe
  onMessage(handler: (message: Message) => void): Unsubscribe
  emit(name: string, payload: unknown): Promise<ResponseEnvelope>
  /**
   * 订阅一个订阅串（会话 id 或 `crew:<session_id>`）。
   *
   * **省略 `handler` = 只向服务端 join，不在客户端注册投递回调。** 这不是偷懒的简写，
   * 而是会话频道的正确用法：传输层把订阅串经 `subscriptionChannel()` 映射成频道名，
   * 普通会话映射到的正是通用 `message` 频道 —— 那里已经有一条常驻投递路径了。
   * 再挂一个回调会让每条入站 Message 被处理两遍（消息列表按 id 去重看不出来，
   * turn 卡片的步骤计数器会直接翻倍）。
   *
   * 只有投递到**独立频道**的订阅（如 `crew:<sid>` → `crewEvent`）才需要传 handler。
   */
  subscribe(subscription: string, handler?: (payload: unknown) => void): Unsubscribe
  disconnect(): void
}

export type { PushEnvelope }
