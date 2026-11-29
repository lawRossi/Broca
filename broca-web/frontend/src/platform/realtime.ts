/**
 * Task 3.4 — Web socket transport on the protocol event registry.
 * All event/message-type names come from @broca/operations/events.ts; no socket
 * event literal is declared in this module.
 */
import { io, type Socket } from 'socket.io-client'
import {
  messageEvent,
  socketLifecycleEvents,
  socketMessageEvents,
  type Message,
  type MessageType,
} from '@broca/protocol'

export interface BrocaConnectionOptions {
  serverUrl: string
  clientType: string
  clientId: string
  userId?: string
}

export type BrocaEventName =
  | typeof socketLifecycleEvents.connect.name
  | typeof socketLifecycleEvents.disconnect.name
  | typeof messageEvent.name
  | MessageType
  | typeof socketLifecycleEvents.connect_error.name
  | typeof socketLifecycleEvents.error.name

export type BrocaHandler = (payload?: any) => void

const CONNECT = socketLifecycleEvents.connect.name
const DISCONNECT = socketLifecycleEvents.disconnect.name
const CONNECT_ERROR = socketLifecycleEvents.connect_error.name
const ERROR = socketLifecycleEvents.error.name
const MESSAGE = messageEvent.name
const SUBSCRIBE = socketLifecycleEvents.subscribe.name
const UNSUBSCRIBE = socketLifecycleEvents.unsubscribe.name
const USER_MESSAGE = socketMessageEvents.user_message.name as MessageType
const COMMAND = socketMessageEvents.command.name as MessageType
const PERMISSION_RESPONSE = socketMessageEvents.permission_response.name as MessageType
const USER_ANSWER = socketMessageEvents.user_answer.name as MessageType
/** Fallback for payloads without a registered message_type (not an emitted event). */
const UNKNOWN_MESSAGE_TYPE = 'unknown' as MessageType

export class BrocaSocketClient {
  private socket: Socket | null = null
  private readonly handlers = new Map<BrocaEventName, Set<BrocaHandler>>()
  private isConnected = false
  private readonly options: BrocaConnectionOptions

  constructor(options: BrocaConnectionOptions) {
    this.options = options
  }

  on(event: BrocaEventName, handler: BrocaHandler): () => void {
    const set = this.handlers.get(event) ?? new Set<BrocaHandler>()
    set.add(handler)
    this.handlers.set(event, set)
    return () => {
      set.delete(handler)
    }
  }

  private dispatch(event: BrocaEventName, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(payload)
    }
  }

  async connect(): Promise<void> {
    if (this.socket) await this.disconnect()
    this.socket = io(this.options.serverUrl, {
      transports: ['websocket', 'polling'],
      auth: {
        client_type: this.options.clientType,
        client_id: this.options.clientId,
        user_id: this.options.userId,
      },
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.5,
      autoConnect: false,
    })

    this.socket.on(CONNECT, () => {
      this.isConnected = true
      this.dispatch(CONNECT)
    })
    this.socket.on(DISCONNECT, (reason: string) => {
      this.isConnected = false
      this.dispatch(DISCONNECT, reason)
    })
    this.socket.on(CONNECT_ERROR, (error: unknown) => {
      this.dispatch(ERROR, error)
    })
    this.socket.on(MESSAGE, (data: unknown) => {
      try {
        const message = this.parseMessage(data)
        this.dispatch(MESSAGE, message)
        this.dispatch(message.message_type, message)
      } catch (error) {
        this.dispatch(ERROR, { error, raw: data })
      }
    })

    this.socket.connect()
    return new Promise<void>((resolve, reject) => {
      const socket = this.socket
      if (!socket) return reject(new Error('socket transport unavailable'))
      if (socket.connected) return resolve()
      const timeout = setTimeout(() => reject(new Error('Connection timeout after 20 seconds')), 20000)
      socket.once(CONNECT, () => {
        clearTimeout(timeout)
        resolve()
      })
      socket.once(CONNECT_ERROR, (error: Error) => {
        clearTimeout(timeout)
        reject(new Error(`Connection failed: ${error.message || String(error)}`))
      })
    })
  }

  async disconnect(): Promise<void> {
    if (this.socket) {
      this.socket.disconnect()
      this.socket = null
    }
    this.isConnected = false
  }

  async subscribe(subscription: string): Promise<void> {
    if (!this.socket || !this.isConnected) throw new Error('Not connected')
    await new Promise<void>((resolve, reject) => {
      this.socket?.emit(SUBSCRIBE, { subscription }, (response: { error?: string } | undefined) => {
        if (response?.error) reject(new Error(response.error))
        else resolve()
      })
    })
  }

  async unsubscribe(subscription: string): Promise<void> {
    if (!this.socket || !this.isConnected) throw new Error('Not connected')
    await new Promise<void>((resolve, reject) => {
      this.socket?.emit(UNSUBSCRIBE, { subscription }, (response: { error?: string } | undefined) => {
        if (response?.error) reject(new Error(response.error))
        else resolve()
      })
    })
  }

  async sendUserMessage(params: {
    messageId: string
    content: string
    receiverId?: string
    room?: string
    subscription?: string
    files?: Array<{
      name: string
      url: string
      path: string
      size: number
      type: string
      storage_key?: string
      local_path?: string
      sha256?: string
      upload_time: string
    }>
  }): Promise<void> {
    await this.send({
      message_id: params.messageId,
      message_type: USER_MESSAGE,
      timestamp: new Date().toISOString(),
      role: 'user',
      sender_id: this.options.clientId,
      receiver_id: params.receiverId,
      room: params.room,
      subscription: params.subscription,
      data: { content: params.content, ...(params.files && { files: params.files }) },
    })
  }

  async sendCommand(params: {
    command: string
    arguments?: Record<string, unknown>
    receiverId?: string
    room?: string
    subscription?: string
  }): Promise<void> {
    await this.send({
      message_id: this.generateMessageId(),
      message_type: COMMAND,
      timestamp: new Date().toISOString(),
      role: 'system',
      sender_id: this.options.clientId,
      receiver_id: params.receiverId,
      room: params.room,
      subscription: params.subscription,
      data: { command: params.command, arguments: params.arguments as unknown as string | undefined },
    })
  }

  async sendPermissionResponse(params: {
    granted: boolean
    session_action?: string
    requestId?: string
    receiverId?: string
    room?: string
    subscription?: string
  }): Promise<void> {
    const data: Record<string, unknown> = { granted: params.granted, request_id: params.requestId }
    if (params.session_action) data.session_action = params.session_action
    await this.send({
      message_id: this.generateMessageId(),
      message_type: PERMISSION_RESPONSE,
      timestamp: new Date().toISOString(),
      role: 'system',
      sender_id: this.options.clientId,
      receiver_id: params.receiverId,
      room: params.room,
      subscription: params.subscription,
      data,
    })
  }

  async sendUserAnswer(params: {
    answer: string
    requestId?: string
    receiverId?: string
    room?: string
    subscription?: string
  }): Promise<void> {
    await this.send({
      message_id: this.generateMessageId(),
      message_type: USER_ANSWER,
      timestamp: new Date().toISOString(),
      role: 'system',
      sender_id: this.options.clientId,
      receiver_id: params.receiverId,
      room: params.room,
      subscription: params.subscription,
      data: { answer: params.answer, request_id: params.requestId },
    })
  }

  get connected(): boolean {
    return this.isConnected
  }

  private async send(message: Message): Promise<void> {
    if (!this.socket || !this.isConnected) throw new Error('Not connected')
    await new Promise<void>((resolve, reject) => {
      this.socket?.emit(MESSAGE, message, (response: { error?: string } | undefined) => {
        if (response?.error) reject(new Error(response.error))
        else resolve()
      })
    })
  }

  private parseMessage(data: unknown): Message {
    const record = (data ?? {}) as Record<string, unknown>
    return {
      ...record,
      message_id: String(record.message_id ?? ''),
      message_type: (record.message_type ?? UNKNOWN_MESSAGE_TYPE) as MessageType,
      timestamp: String(record.timestamp ?? new Date().toISOString()),
      role: (record.role ?? 'system') as Message['role'],
      data: (record.data ?? {}) as Message['data'],
    }
  }

  private generateMessageId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`
  }
}
