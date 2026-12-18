/**
 * 会话 / agent 选择相关的纯逻辑（便于单测）。
 * - 默认 agent 判定用 role === 'main-agent'（非名称），无 main-agent 时退化到可用 agent
 *   并返回 degraded=true 供 UI 提示（G2/F10）；
 * - 无任何 agent 时返回 undefined（G2/F11）；
 * - 会话列表分页 helper（limit=20，翻页/关键词触达任意会话，G2/F9）。
 */

export interface AgentLike {
  agent_id: string
  role?: string
}

export interface DefaultAgentPick {
  agentId: string | null
  degraded: boolean
  reason: 'main-agent' | 'fallback-first' | 'no-agent'
}

/** 从 agent 列表里挑默认 agent。 */
export function pickDefaultAgent(agents: AgentLike[]): DefaultAgentPick {
  if (agents.length === 0) {
    return { agentId: null, degraded: false, reason: 'no-agent' }
  }
  const main = agents.find((a) => a.role === 'main-agent')
  if (main) {
    return { agentId: main.agent_id, degraded: false, reason: 'main-agent' }
  }
  return { agentId: agents[0].agent_id, degraded: true, reason: 'fallback-first' }
}

/** 会话列表是否还有下一页（后端返回 total/skip/limit）。 */
export function hasMoreSessions(total: number, skip: number, limit: number): boolean {
  return skip + limit < total
}

/** 下一页的 skip 值。 */
export function nextSessionSkip(skip: number, limit: number): number {
  return skip + limit
}

/**
 * 折叠 session_id：**前面折叠**（前缀用 … 省略），保留尾部若干字符。
 * 短 id（length <= keepTail + 1）原样返回，避免折叠后反而没变短。
 */
export function abbreviateSessionId(id: string, keepTail = 6): string {
  if (!id) return ''
  if (id.length <= keepTail + 1) return id
  return '…' + id.slice(-keepTail)
}
