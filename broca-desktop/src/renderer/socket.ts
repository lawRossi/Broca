/**
 * Socket.IO 连接管理（渲染进程）。
 * - 单一消息投递路径：只挂 `message` 一个事件（避免实时消息处理两遍，G4/F4）。
 * - 订阅/退订：切换会话时先退订旧会话再订阅新会话（G2/F2）。
 * - 断线自动重连由 socket.io 处理；重连后自动重新订阅当前会话。
 * - 收到 turn_start / turn_end 通知上游更新四态（G2/F7）。
 */
import { io, type Socket } from 'socket.io-client'
import { buildUserMessage, type UserMessageFileRef } from '../shared/sendMode'
import { buildAbortCommand } from '../shared/abort'
import { buildPermissionResponseMessage, buildUserAnswerMessage } from '../shared/interaction'

function newMessageId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    /* fallthrough */
  }
  return `dv-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export interface RealtimeCallbacks {
  onConnect(): void
  onDisconnect(): void
  onConnectError(message: string): void
  onTurnStart(agentId: string): void
  onTurnEnd(agentId: string): void
  /** 收到 agent 实时消息（tool_call / agent_response）——单一投递路径（G4/F4）。 */
  onAgentMessage(message: unknown): void
  /** 收到 agent_query（ask_user）请求——需用 user_answer 回执才能解除阻塞。 */
  onAgentQuery(message: unknown): void
  /** 收到 permission_request（工具/通用权限）——需用 permission_response 回执。 */
  onPermissionRequest(message: unknown): void
  /** 收到 request_resolved 会话级广播——其它端已应答，按 request_id 关闭本地弹窗。 */
  onRequestResolved(message: unknown): void
  /** 收到 error / agent_error 消息——用于横幅展示（可关闭）。 */
  onError(message: unknown): void
}

interface IncomingMessage {
  message_type?: string
  sender_id?: string
  subscription?: string
  room?: string
  agent_id?: string
  data?: unknown
}

export class RealtimeConnection {
  private socket: Socket | null = null
  private url: string | null = null
  private sessionId: string | null = null

  constructor(private readonly cb: RealtimeCallbacks) {}

  get connected(): boolean {
    return Boolean(this.socket?.connected)
  }

  connect(url: string): void {
    if (this.url === url && this.socket) return
    this.disconnect()
    this.url = url
    const socket = io(url, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.5,
      autoConnect: true,
    })
    this.socket = socket

    socket.on('connect', () => {
      this.cb.onConnect()
      if (this.sessionId) this.join(this.sessionId)
    })
    socket.on('disconnect', () => this.cb.onDisconnect())
    socket.on('connect_error', (err: Error) => this.cb.onConnectError(err?.message || 'connect_error'))
    // 单一投递路径
    socket.on('message', (data: unknown) => this.handleMessage(data))
  }

  /** 切到新后端地址：断开旧连接并连新地址（G6/F5）。 */
  reconnectTo(url: string): void {
    this.url = null
    this.connect(url)
  }

  /**
   * 发送 user_message 给选中 agent（receiver_id=agent_id，subscription=session_id）。
   * 返回是否已发出（socket 未连接则返回 false，调用方保留文本，G3/F15）。
   */
  sendUserMessage(params: {
    receiverId: string
    subscription: string
    content: string
    senderId: string
    files?: UserMessageFileRef[]
    onAckError?: (message: string) => void
  }): boolean {
    if (!this.socket?.connected) return false
    const payload = buildUserMessage({
      messageId: newMessageId(),
      timestamp: new Date().toISOString(),
      senderId: params.senderId,
      receiverId: params.receiverId,
      subscription: params.subscription,
      content: params.content,
      files: params.files,
    })
    this.socket.emit('message', payload, (ack?: { error?: string }) => {
      if (ack?.error) params.onAckError?.(ack.error)
    })
    return true
  }

  /**
   * 发送 abort 指令（message_type='command'、data.command='abort'、receiver_id=agent_id）。
   * 返回是否已发出（socket 未连接则 false）。后端错误经 ack.error 回调（G3/F11）。
   */
  sendAbort(params: {
    receiverId: string
    subscription: string
    senderId: string
    onAckError?: (message: string) => void
  }): boolean {
    if (!this.socket?.connected) return false
    const payload = buildAbortCommand({
      messageId: newMessageId(),
      timestamp: new Date().toISOString(),
      senderId: params.senderId,
      receiverId: params.receiverId,
      subscription: params.subscription,
    })
    this.socket.emit('message', payload, (ack?: { error?: string }) => {
      if (ack?.error) params.onAckError?.(ack.error)
    })
    return true
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners()
      this.socket.disconnect()
      this.socket = null
    }
  }

  subscribe(sessionId: string): void {
    if (this.sessionId === sessionId) return
    const old = this.sessionId
    this.sessionId = sessionId
    if (old && this.socket?.connected) this.emitUnsubscribe(old)
    if (sessionId && this.socket?.connected) this.join(sessionId)
  }

  private join(sessionId: string): void {
    this.socket?.emit('subscribe', { subscription: sessionId }, () => {})
  }

  private emitUnsubscribe(sessionId: string): void {
    this.socket?.emit('unsubscribe', { subscription: sessionId }, () => {})
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== 'object' || data === null) return
    const m = data as IncomingMessage
    if (!m.sender_id) return
    if (m.message_type === 'turn_start') this.cb.onTurnStart(m.sender_id)
    else if (m.message_type === 'turn_end') this.cb.onTurnEnd(m.sender_id)
    else if (m.message_type === 'tool_call' || m.message_type === 'agent_response') {
      this.cb.onAgentMessage(m)
    }
    // 交互闭环：ask_user / 工具权限 / 请求已应答广播（按 subscription 过滤交给上层）
    else if (m.message_type === 'agent_query') this.cb.onAgentQuery(m)
    else if (m.message_type === 'permission_request') this.cb.onPermissionRequest(m)
    else if (m.message_type === 'request_resolved') this.cb.onRequestResolved(m)
    // 错误消息（server 或 agent 发出）→ 横幅展示
    else if (m.message_type === 'error' || m.message_type === 'agent_error') this.cb.onError(m)
  }

  /**
   * 回执 `user_answer`（ask_user 的回答）。
   * `receiver_id` = 请求发起 agent，`subscription` = 会话；返回是否已发出（socket 未连接则 false）。
   */
  sendUserAnswer(params: {
    receiverId: string
    subscription: string
    senderId: string
    requestId: string
    answer: string
    onAckError?: (message: string) => void
  }): boolean {
    if (!this.socket?.connected) return false
    const payload = buildUserAnswerMessage({
      messageId: newMessageId(),
      timestamp: new Date().toISOString(),
      senderId: params.senderId,
      receiverId: params.receiverId,
      subscription: params.subscription,
      requestId: params.requestId,
      answer: params.answer,
    })
    this.socket.emit('message', payload, (ack?: { error?: string }) => {
      if (ack?.error) params.onAckError?.(ack.error)
    })
    return true
  }

  /**
   * 回执 `permission_response`（权限请求的应答）。
   * `sessionAction` 仅工具权限使用（'allow' | 'forbid' → 本次会话记住该工具权限）。
   */
  sendPermissionResponse(params: {
    receiverId: string
    subscription: string
    senderId: string
    requestId: string
    granted: boolean
    sessionAction?: 'allow' | 'forbid'
    onAckError?: (message: string) => void
  }): boolean {
    if (!this.socket?.connected) return false
    const payload = buildPermissionResponseMessage({
      messageId: newMessageId(),
      timestamp: new Date().toISOString(),
      senderId: params.senderId,
      receiverId: params.receiverId,
      subscription: params.subscription,
      requestId: params.requestId,
      granted: params.granted,
      sessionAction: params.sessionAction,
    })
    this.socket.emit('message', payload, (ack?: { error?: string }) => {
      if (ack?.error) params.onAckError?.(ack.error)
    })
    return true
  }
}
