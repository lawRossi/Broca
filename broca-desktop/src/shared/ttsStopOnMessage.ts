/**
 * 「新消息到来 → 自动停掉 TTS 播报」纯逻辑（渲染进程安全）。
 *
 * 与 barge-in（用户真实开口打断朗读，见 `bargein.ts`）并列的第二个「打断朗读」触发源：
 * 当一条新的 agent 实时消息（tool_call / agent_response）到达、且属于当前选中的会话 + Agent 时，
 * 若 TTS 正在朗读就立即停掉，避免旧回复朗读与新动态重叠 / 串台。
 *
 * 其它「新消息」触发源不在本文件范围，各自复用既有过滤逻辑后调用停止：
 * - 交互请求（ask_user / permission）→ `announceRequest` 在朗读新请求前先 stop；
 * - 错误消息 → `handleErrorMessage` 在横幅展示前 stop；
 * - 新 turn 开始 → `onTurnStart` 已对选中 Agent `tts.stop()`。
 */
import { belongsToSelection, type RawAgentMessage, type Selection } from './messageFeed'

/**
 * 新到达的 agent 实时消息是否需要打断当前 TTS 播报：
 * 仅当「TTS 正在朗读」且「消息属于当前选中会话 + 选中 Agent」时返回 true。
 */
export function shouldStopTtsOnAgentMessage(
  msg: RawAgentMessage,
  selection: Selection,
  ttsPlaying: boolean,
): boolean {
  if (ttsPlaying !== true) return false
  return belongsToSelection(msg, selection)
}
