/**
 * ask_user（agent_query）与工具权限（permission_request）交互闭环的纯逻辑（渲染进程安全）。
 *
 * 协议契约（对齐后端 `broca/session/models.py` MessageProtocol 与 `socketio_server`）：
 * - 入站 `agent_query`（request_id 配对）：`sender_id` = agent_id，`subscription` = session_id，
 *   `data = { question, options: [{name, description}], request_id, timeout }`；
 *   `content` 亦为问题文本（兜底）。**必须用 `user_answer` 回执**，否则 `ask_user` 工具阻塞到超时。
 * - 入站 `permission_request`：`data = { message, request_id, request_type, timeout }`，
 *   `request_type ∈ {'tool', 'general'}`。**必须用 `permission_response` 回执**。
 * - 入站 `request_resolved`（会话级广播）：`data = { request_id, resolved_type }`；
 *   任一端的应答被服务端接受后广播，其它端据此按 request_id 关闭本地弹窗（幂等）。
 * - 回执 `user_answer`：`{ message_type:'user_answer', role:'system', sender_id,
 *   receiver_id: agent_id, subscription, data:{ answer, request_id } }`。
 * - 回执 `permission_response`：`{ message_type:'permission_response', role:'system', sender_id,
 *   receiver_id: agent_id, subscription,
 *   data:{ granted, request_id, session_action? } }`，`session_action ∈ {'allow', 'forbid'}`
 *   （`executor._apply_session_decision` 据此写 session override：本次会话不再询问）。
 *
 * 与服务端对齐的其它语义：
 * - 请求按 `request_id` 幂等去重；已应答/已过期（本地 timeout 兜底）后移除；
 * - 语音回答权限时把「允许 / 拒绝」等口语归一到 grant / deny（`classifyPermissionSpeech`）。
 */

export interface AskUserOption {
  name: string
  description: string
}

export interface PendingAskUser {
  kind: 'ask'
  requestId: string
  /** 发起请求的 agent（回执的 receiver_id）。 */
  agentId: string
  turnId?: string
  question: string
  options: AskUserOption[]
  /** 服务端超时秒数（本地兜底定时器用；缺失用默认 300）。 */
  timeout?: number
}

export interface PendingPermission {
  kind: 'permission'
  requestId: string
  agentId: string
  turnId?: string
  message: string
  requestType: 'tool' | 'general'
  timeout?: number
}

export type PendingRequest = PendingAskUser | PendingPermission

/** 入站消息里本模块关心的字段（其余字段忽略）。 */
export interface RawInteractionMessage {
  message_id?: string
  message_type?: string
  sender_id?: string
  subscription?: string
  room?: string
  turn_id?: string
  content?: string
  data?: unknown
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}

function asPositiveNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined
}

function asOptions(raw: unknown): AskUserOption[] {
  if (!Array.isArray(raw)) return []
  const out: AskUserOption[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!name) continue
    out.push({
      name,
      description: typeof rec.description === 'string' ? rec.description : '',
    })
  }
  return out
}

/** 解析 `agent_query` → PendingAskUser；缺 request_id / sender_id 则 null。 */
export function parseAgentQuery(msg: RawInteractionMessage): PendingAskUser | null {
  const data = asRecord(msg.data)
  const requestId = typeof data.request_id === 'string' ? data.request_id : ''
  const agentId = typeof msg.sender_id === 'string' ? msg.sender_id : ''
  if (!requestId || !agentId) return null
  const question =
    (typeof data.question === 'string' && data.question) ||
    (typeof msg.content === 'string' ? msg.content : '')
  return {
    kind: 'ask',
    requestId,
    agentId,
    turnId: typeof msg.turn_id === 'string' ? msg.turn_id : undefined,
    question,
    options: asOptions(data.options),
    timeout: asPositiveNumber(data.timeout),
  }
}

/** 解析 `permission_request` → PendingPermission；缺 request_id / sender_id 则 null。 */
export function parsePermissionRequest(msg: RawInteractionMessage): PendingPermission | null {
  const data = asRecord(msg.data)
  const requestId = typeof data.request_id === 'string' ? data.request_id : ''
  const agentId = typeof msg.sender_id === 'string' ? msg.sender_id : ''
  if (!requestId || !agentId) return null
  const message =
    (typeof data.message === 'string' && data.message) ||
    (typeof msg.content === 'string' && msg.content) ||
    '权限请求'
  return {
    kind: 'permission',
    requestId,
    agentId,
    turnId: typeof msg.turn_id === 'string' ? msg.turn_id : undefined,
    message,
    requestType: data.request_type === 'tool' ? 'tool' : 'general',
    timeout: asPositiveNumber(data.timeout),
  }
}

/** 解析 `request_resolved` 广播 → { requestId, resolvedType }；缺 request_id 则 null。 */
export function parseRequestResolved(
  msg: RawInteractionMessage,
): { requestId: string; resolvedType: string } | null {
  const data = asRecord(msg.data)
  const requestId = typeof data.request_id === 'string' ? data.request_id : ''
  if (!requestId) return null
  return {
    requestId,
    resolvedType: typeof data.resolved_type === 'string' ? data.resolved_type : '',
  }
}

// ---------- 回执消息构造 ----------

export interface UserAnswerParams {
  messageId: string
  timestamp: string
  senderId: string
  receiverId: string
  subscription: string
  requestId: string
  answer: string
}

/** 构造 `user_answer` 回执（对齐 Web `sendUserAnswer` 的字段与 role）。 */
export function buildUserAnswerMessage(p: UserAnswerParams): Record<string, unknown> {
  return {
    message_id: p.messageId,
    message_type: 'user_answer',
    timestamp: p.timestamp,
    role: 'system',
    sender_id: p.senderId,
    receiver_id: p.receiverId,
    subscription: p.subscription,
    data: { answer: p.answer, request_id: p.requestId },
  }
}

export interface PermissionResponseParams {
  messageId: string
  timestamp: string
  senderId: string
  receiverId: string
  subscription: string
  requestId: string
  granted: boolean
  /** 'allow' | 'forbid'：本次会话对该工具固定允许/禁止（仅工具权限用）。 */
  sessionAction?: 'allow' | 'forbid'
}

/** 构造 `permission_response` 回执（对齐 Web `sendPermissionResponse`）。 */
export function buildPermissionResponseMessage(
  p: PermissionResponseParams,
): Record<string, unknown> {
  const data: Record<string, unknown> = { granted: p.granted, request_id: p.requestId }
  if (p.sessionAction) data.session_action = p.sessionAction
  return {
    message_id: p.messageId,
    message_type: 'permission_response',
    timestamp: p.timestamp,
    role: 'system',
    sender_id: p.senderId,
    receiver_id: p.receiverId,
    subscription: p.subscription,
    data,
  }
}

// ---------- 队列操作（幂等：按 request_id）----------

/** 入队（同 request_id 已存在则忽略，返回原数组）。 */
export function enqueueRequest(queue: PendingRequest[], req: PendingRequest): PendingRequest[] {
  if (queue.some((r) => r.requestId === req.requestId)) return queue
  return [...queue, req]
}

/** 按 request_id 移除。 */
export function removeRequest(queue: PendingRequest[], requestId: string): PendingRequest[] {
  return queue.filter((r) => r.requestId !== requestId)
}

/** 移除某个 agent 的全部未决请求（该 agent 的 turn 结束时其请求都已失效）。 */
export function removeRequestsByAgent(
  queue: PendingRequest[],
  agentId: string,
): PendingRequest[] {
  return queue.filter((r) => r.agentId !== agentId)
}

/** 当前聚焦展示的请求（FIFO 队首）。 */
export function activeRequest(queue: PendingRequest[]): PendingRequest | null {
  return queue.length > 0 ? (queue[0] as PendingRequest) : null
}

/** 本地兜底关窗时长（毫秒）：「服务端超时 + 5s 宽限」，对齐 Web `armTimer`。 */
export function dialogExpiryMs(timeoutSec: number | undefined): number {
  const seconds = typeof timeoutSec === 'number' && timeoutSec > 0 ? timeoutSec : 300
  return (seconds + 5) * 1000
}

// ---------- 权限选项（对齐 Web PermissionDialog）----------

export interface PermissionChoice {
  label: string
  description: string
  granted: boolean
  sessionAction?: 'allow' | 'forbid'
}

/** 工具权限 2×2 四选一（顺序与 Web 一致：会话拒绝 / 单次拒绝 / 单次允许 / 会话允许）。 */
export const TOOL_PERMISSION_CHOICES: PermissionChoice[] = [
  { label: '当前会话都不允许', description: '后续不再询问', granted: false, sessionAction: 'forbid' },
  { label: '单次不允许', description: '仅本次拒绝', granted: false },
  { label: '单次允许', description: '仅本次执行', granted: true },
  { label: '当前会话都允许', description: '后续不再询问', granted: true, sessionAction: 'allow' },
]

/** 通用权限二选一。 */
export const GENERAL_PERMISSION_CHOICES: PermissionChoice[] = [
  { label: '拒绝', description: '不允许本次操作', granted: false },
  { label: '允许', description: '允许本次操作', granted: true },
]

export function permissionChoices(requestType: 'tool' | 'general'): PermissionChoice[] {
  return requestType === 'tool' ? TOOL_PERMISSION_CHOICES : GENERAL_PERMISSION_CHOICES
}

// ---------- 语音回答归一 ----------

/** 拒绝关键词（先判：含「不允许」等，避免被「允许」子串误命中）。 */
const DENY_WORDS = [
  '不允许',
  '不同意',
  '不可以',
  '不好',
  '不行',
  '不要',
  '拒绝',
  '不准',
  '否',
  '取消',
  'deny',
  'denied',
  'no',
  'nope',
  'cancel',
]
/** 允许关键词。 */
const GRANT_WORDS = [
  '允许',
  '同意',
  '可以',
  '好的',
  '好吧',
  '好',
  '行',
  '是的',
  '是',
  '确认',
  '准许',
  'approve',
  'allow',
  'ok',
  'okay',
  'yes',
]

/**
 * 把语音回答归一为权限决定：'grant'（允许）/ 'deny'（拒绝）/ null（没听清）。
 * 归一化：转小写、去空白与常见标点；**先判拒绝**（「不允许」「不同意」内含「允许」「同意」，避免误判为允许）。
 */
export function classifyPermissionSpeech(text: string): 'grant' | 'deny' | null {
  const norm = text
    .toLowerCase()
    .replace(/[\s，。,.!！?？、~～]/g, '')
  if (!norm) return null
  if (DENY_WORDS.some((w) => norm.includes(w))) return 'deny'
  if (GRANT_WORDS.some((w) => norm.includes(w))) return 'grant'
  return null
}

// ---------- TTS 朗读文案 ----------

/** 生成请求的朗读文案（TTS announce；选项一并念出以便纯语音应答）。 */
export function requestAnnouncement(req: PendingRequest): string {
  if (req.kind === 'ask') {
    if (req.options.length > 0) {
      return `${req.question} 可选：${req.options.map((o) => o.name).join('，')}`
    }
    return req.question
  }
  return `${req.message} 允许还是拒绝？`
}
