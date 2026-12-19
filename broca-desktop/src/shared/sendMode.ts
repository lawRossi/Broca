/**
 * 发送模式与消息构造（纯逻辑，渲染进程安全）。
 *
 * - sendMode = 'auto'：每段识别文本直接发送并清空缓冲（同一段只发一次，G3/F4）。
 * - sendMode = 'enter'：文本累加在缓冲，按 Enter 才发送并清空。
 * - 发送通道不可用时**不丢弃**文本（留在缓冲 + 提示），恢复后可手动/自动补发（G3/F15）。
 * - `user_message` payload 契约对齐 broca-web/frontend/src/platform/realtime.ts::sendUserMessage。
 */
import { appendText, isEmptyText } from './textBuffer'
import type { SendMode } from './config'

export function shouldAutoSend(mode: SendMode): boolean {
  return mode === 'auto'
}

/** 空文本 / 纯空白不发送（G3/F6）。 */
export function canSendText(text: string): boolean {
  return !isEmptyText(text)
}

export interface SendPlan {
  /** 要发送的文本；null 表示本次不发送。 */
  toSend: string | null
  /** 发送规划后的缓冲区内容（成功发送则清空；否则保留）。 */
  nextBuffer: string
}

/** 自动模式：把一段识别文本并入缓冲；通道可用则发送并清空，否则保留。 */
export function planAutoSend(
  buffer: string,
  segmentText: string,
  channelAvailable: boolean,
): SendPlan {
  const text = appendText(buffer, segmentText)
  if (!canSendText(text)) return { toSend: null, nextBuffer: text }
  if (!channelAvailable) return { toSend: null, nextBuffer: text }
  return { toSend: text, nextBuffer: '' }
}

/** 手动模式（Enter）：发送整段缓冲并在成功后清空；空文本/通道不可用则保留。 */
export function planManualSend(buffer: string, channelAvailable: boolean): SendPlan {
  if (!canSendText(buffer)) return { toSend: null, nextBuffer: buffer }
  if (!channelAvailable) return { toSend: null, nextBuffer: buffer }
  return { toSend: buffer, nextBuffer: '' }
}

/** user_message 里携带的附件引用（对齐 web UploadedFileData → media ref 形状）。 */
export interface UserMessageFileRef {
  name: string
  url?: string
  path: string
  size?: number
  type?: string
  storage_key?: string
  local_path?: string
  sha256?: string
  upload_time?: string
}

/** user_message 下行/上行消息信封（对齐 realtime.ts sendUserMessage）。 */
export interface UserMessagePayload {
  message_id: string
  message_type: 'user_message'
  timestamp: string
  role: 'user'
  sender_id: string
  receiver_id: string
  subscription: string
  data: { content: string; files?: UserMessageFileRef[] }
}

export function buildUserMessage(p: {
  messageId: string
  timestamp: string
  senderId: string
  receiverId: string
  subscription: string
  content: string
  files?: UserMessageFileRef[]
}): UserMessagePayload {
  const data: { content: string; files?: UserMessageFileRef[] } = { content: p.content }
  if (p.files && p.files.length) data.files = p.files
  return {
    message_id: p.messageId,
    message_type: 'user_message',
    timestamp: p.timestamp,
    role: 'user',
    sender_id: p.senderId,
    receiver_id: p.receiverId,
    subscription: p.subscription,
    data,
  }
}
