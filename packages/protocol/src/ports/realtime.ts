import type { Message } from '../types/index.ts'
import type { PushEnvelope, ResponseEnvelope } from './envelope.ts'

export type Unsubscribe = () => void

export interface Realtime {
  connect(options?: { readonly sessionId?: string; readonly url?: string }): Promise<void>
  on(name: string, handler: (payload: unknown) => void): Unsubscribe
  onMessage(handler: (message: Message) => void): Unsubscribe
  emit(name: string, payload: unknown): Promise<ResponseEnvelope>
  subscribe(subscription: string, handler: (payload: unknown) => void): Unsubscribe
  disconnect(): void
}

export type { PushEnvelope }
