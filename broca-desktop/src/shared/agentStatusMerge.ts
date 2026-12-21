/**
 * Agent 运行四态（未连接 / 运行中 / 暂停 / 空闲）的合并逻辑（纯函数，便于单测）。
 *
 * 这是为桌面语音应用 **新写** 的四态合并，**不套用** `@broca/protocol` 的
 * `mergeAgentStatuses`——后者把非 `running` 一律归一成 `idle`，表达不了
 * `paused` / `disconnected`（G2/F5）。这里只借用它的一条规则：
 * `running → idle` 的降级只认 `turn_end`，不被 DB 心跳滞后的 `idle` 提前覆盖
 * （G2/F7），且子 Agent 豁免这条保护。
 *
 * 数据来源（唯一来源 = 后端 `agent_status` 字段）：
 * - 初值与 `paused` / `disconnected` 走 REST 周期刷新（无专用实时事件，G2/F8）；
 * - `running` / `idle` 由 `turn_start` / `turn_end` 实时事件覆盖。
 */

export type AgentRunState = 'disconnected' | 'running' | 'paused' | 'idle'

export interface AgentInfoInput {
  agent_id: string
  role?: string
  /** 后端返回的 agent_status（别名 status 亦可） */
  agent_status?: string
  status?: string
}

/** 子 Agent：不发 turn_end，不做 preserveRunning 保护（否则永远停在 running） */
const SUBAGENT_ROLES = new Set(['session_memory_manager', 'persistent_memory_manager'])

/** 把后端原始状态字符串归一为四态。未知值按 disconnected 处理（最保守）。 */
export function normalizeAgentRunState(raw?: string): AgentRunState {
  switch (raw) {
    case 'running':
      return 'running'
    case 'paused':
      return 'paused'
    case 'idle':
      return 'idle'
    case 'disconnected':
      return 'disconnected'
    default:
      return 'disconnected'
  }
}

export function isSubagent(role?: string): boolean {
  return SUBAGENT_ROLES.has(role ?? '')
}

/**
 * `running → idle` 保护的宽限期（ms）。
 *
 * 该保护用于防止「REST 陈旧响应 / DB 心跳滞后」在 turn 刚结束时把 running 提前降级成 idle。
 * 但保护不能无限期：如果 turn_end 事件丢失（断线重连、后端广播失败等），DB 早已是 idle 而 UI
 * 却永远停在「运行中」。超过本宽限期后仍持续读到 DB idle → 认定事件丢失，按 DB 权威降级。
 */
export const DEFAULT_RUNNING_GRACE_MS = 10_000

export interface MergeRunStateOptions {
  /** 绕过 running→idle 保护、直接信任 DB idle（重连/打断后对账时用）。 */
  forceIdle?: boolean
  /** prev 已处于 running 的时长（ms）；未知（undefined）时保守保持 running。 */
  sinceRunningMs?: number
  /** 宽限期（ms），默认 DEFAULT_RUNNING_GRACE_MS。 */
  graceMs?: number
}

/**
 * 单个 agent 的四态合并：REST 刷新读到 dbStatus，结合当前已知 prev。
 * - paused / disconnected 是 REST 权威（无实时事件）→ 直接用 dbStatus；
 * - running / idle：若 prev 为 running 且 dbStatus 为 idle（心跳滞后）且非子 Agent →
 *   在宽限期内保持 running（只有 turn_end 才能立即降级）；超过宽限期仍读到 idle 则降级
 *   （修复 turn_end 丢失导致卡「运行中」）；forceIdle 直接信任 DB。
 */
export function mergeAgentRunState(
  dbStatus: AgentRunState,
  prev: AgentRunState | undefined,
  subagent: boolean,
  opts: MergeRunStateOptions = {},
): AgentRunState {
  if (dbStatus === 'paused' || dbStatus === 'disconnected') return dbStatus
  if (prev === 'running' && dbStatus === 'idle' && !subagent && !opts.forceIdle) {
    const grace = opts.graceMs ?? DEFAULT_RUNNING_GRACE_MS
    // 未知进入时刻或仍在宽限期内 → 保守保持 running；超过宽限期 → 按 DB 权威降级
    if (opts.sinceRunningMs === undefined || opts.sinceRunningMs < grace) return 'running'
  }
  return dbStatus
}

export interface MergeAgentRunStatesOptions {
  /** 当前时间戳（ms），默认 Date.now()。 */
  now?: number
  /** 每个 agent 进入 running 的时刻（ms）；用于宽限期判定。 */
  runningSince?: Record<string, number>
  /** 宽限期（ms），默认 DEFAULT_RUNNING_GRACE_MS。 */
  graceMs?: number
  /** 信任 DB idle（重连/打断后对账用），绕过 running→idle 保护。 */
  trustIdle?: boolean
}

/** 周期刷新：把后端 agent 列表合并进当前状态表。 */
export function mergeAgentRunStates(
  agentList: AgentInfoInput[],
  prev: Record<string, AgentRunState>,
  opts: MergeAgentRunStatesOptions = {},
): Record<string, AgentRunState> {
  const result: Record<string, AgentRunState> = {}
  const now = opts.now ?? Date.now()
  for (const agent of agentList) {
    const dbStatus = normalizeAgentRunState(agent.agent_status ?? agent.status)
    const since = opts.runningSince?.[agent.agent_id]
    result[agent.agent_id] = mergeAgentRunState(
      dbStatus,
      prev[agent.agent_id],
      isSubagent(agent.role),
      {
        forceIdle: opts.trustIdle,
        sinceRunningMs: since === undefined ? undefined : now - since,
        graceMs: opts.graceMs,
      },
    )
  }
  return result
}

/** turn_start 事件：立刻置为运行中。 */
export function applyTurnStart(
  states: Record<string, AgentRunState>,
  agentId: string,
): Record<string, AgentRunState> {
  return { ...states, [agentId]: 'running' }
}

/** turn_end 事件：运行中 → 空闲的权威降级信号。 */
export function applyTurnEnd(
  states: Record<string, AgentRunState>,
  agentId: string,
): Record<string, AgentRunState> {
  return { ...states, [agentId]: 'idle' }
}
