/**
 * 打断（abort）纯逻辑（渲染进程安全）。
 *
 * - 契约对齐 broca-web realtime.ts sendCommand / broca-tui runner.py：
 *   message_type='command'、data.command='abort'、receiver_id=agent_id、subscription=session_id。
 * - 选中的 agent 处于「运行中」或「暂停」时可用（暂停态是 turn 挂起、后端 `agent.abort()`
 *   会先 resume 再取消，本就支持打断；G3/F10）。
 */
import type { AgentRunState } from './agentStatusMerge'

/** 选中 agent 处于活跃（运行中 / 暂停）时允许打断（其它态不可用/不误发，G3/F10）。 */
export function canAbort(state: AgentRunState | undefined): boolean {
  return state === 'running' || state === 'paused'
}

export interface AbortCommandPayload {
  message_id: string
  message_type: 'command'
  timestamp: string
  role: 'system'
  sender_id: string
  receiver_id: string
  subscription: string
  data: { command: 'abort'; arguments: Record<string, unknown> }
}

export function buildAbortCommand(p: {
  messageId: string
  timestamp: string
  senderId: string
  receiverId: string
  subscription: string
}): AbortCommandPayload {
  return {
    message_id: p.messageId,
    message_type: 'command',
    timestamp: p.timestamp,
    role: 'system',
    sender_id: p.senderId,
    receiver_id: p.receiverId,
    subscription: p.subscription,
    data: { command: 'abort', arguments: {} },
  }
}
