/**
 * 悬浮球颜色状态机（唯一来源，纯函数）。
 *
 * 优先级：红 > 黄 > 蓝。
 * 1. 与后端未连通，或选中 agent 状态为 disconnected（或无选中）→ 红（优先级最高）；
 * 2. 否则本地 VAD 处于"正在说话"（录音拾音）→ 浅黄（yellow）+ 波形；
 * 3. 否则 → 浅蓝（blue，空闲）。
 *
 * 球色只表达这三态（红/蓝/黄），**不携带** running/paused/idle 等 agent 运行状态
 * （四态由独立徽标呈现，G2/F6）。
 */
import type { AgentRunState } from './agentStatusMerge'

export type BallColor = 'red' | 'blue' | 'yellow'

export interface BallColorInput {
  /** socket 是否已连接后端 */
  socketConnected: boolean
  /** 选中 agent 的运行四态；undefined 表示无选中（→ 未连接态） */
  selectedAgentStatus?: AgentRunState
  /** 本地 VAD 是否处于"正在说话"（录音拾音，Phase 2 接入，Phase 1 恒为 false） */
  isSpeaking?: boolean
}

export function computeBallColor(input: BallColorInput): BallColor {
  const connectedToAgent =
    input.socketConnected &&
    input.selectedAgentStatus !== undefined &&
    input.selectedAgentStatus !== 'disconnected'
  if (!connectedToAgent) return 'red'
  if (input.isSpeaking) return 'yellow'
  return 'blue'
}
