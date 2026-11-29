// Canonical crew types. Source: broca-web/frontend/src/api/crew.ts (payloads use unknown instead of any).

export const OrchestratorType = {
  PIPELINE: 'pipeline',
  SUPERVISOR_WORKER: 'supervisor-worker',
  ROUND_TABLE: 'round-table',
  BROADCAST: 'broadcast',
  CONSENSUS: 'consensus',
  COMPOSITE: 'composite',
} as const

export type OrchestratorType = (typeof OrchestratorType)[keyof typeof OrchestratorType]

/**
 * 执行状态
 */

export const ExecutionStatus = {
  PENDING: 'pending',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  ABORTED: 'aborted',
} as const

export type ExecutionStatus = (typeof ExecutionStatus)[keyof typeof ExecutionStatus]

/**
 * Agent 角色配置
 */

export interface AgentRoleConfig {
  role: string
  name: string
  config: string
  use_history?: boolean // 是否保留历史消息（默认 false）
  extras?: Record<string, unknown>
}

/**
 * 编排器配置
 */

export interface OrchestratorConfig {
  type: OrchestratorType
  max_rounds?: number
  strategy?: string
  threshold?: number
  weights?: Record<string, number>
}

/**
 * Crew 配置
 */

export interface CrewConfig {
  name: string
  description: string
  orchestrator: OrchestratorConfig
  agents: AgentRoleConfig[]
  blackboard?: {
    initial_entries?: Array<{ key: string; value: unknown }>
  }
  sub_crews?: Array<{
    name: string
    orchestrator: OrchestratorConfig
    steps?: Array<{ agent: string; task: string }>
  }>
}

/**
 * 阶段结果
 */

export interface PhaseResult {
  name: string
  status: string
  agents: string[]
  output?: Record<string, unknown>
  error?: string
  started_at?: string
  completed_at?: string
}

/**
 * 编排执行记录
 */

export interface CrewExecution {
  execution_id: string
  session_id: string
  crew_name: string
  description: string
  orchestrator_type: OrchestratorType
  agent_count: number
  status: ExecutionStatus
  error?: string
  result?: Record<string, unknown>
  phases?: PhaseResult[]
  phases_total?: number
  progress?: number
  created_at: string
  completed_at?: string
}

/**
 * 提交编排请求
 */

export interface CrewSubmitRequest {
  yaml_content?: string
  yaml_path?: string
  session_id: string
}

/**
 * 校验编排请求
 */

export interface CrewValidateRequest {
  yaml_content?: string
  yaml_path?: string
}

/**
 * 校验结果
 */

export interface CrewValidateResult {
  valid: boolean
  errors: string[]
  error_count: number
}

/**
 * 编排列表响应
 */

export interface CrewListResponse {
  executions: CrewExecution[]
  total: number
}

// ============================================================================
// Workspace crew_configs 相关类型
// ============================================================================

/**
 * 编排配置文件摘要信息
 */

export interface CrewConfigFile {
  filename: string
  path: string
  name: string
  description: string
  orchestrator_type: string | null
  agent_count: number
  agent_names: string[]
  modified_time: number
  parse_error?: string
}

/**
 * 编排配置文件详情（含完整内容）
 */

export interface CrewConfigDetail {
  filename: string
  path: string
  content: string
  summary: {
    name?: string
    description?: string
    orchestrator_type?: string | null
    agent_count?: number
    agent_names?: string[]
    parse_error?: string
  }
  modified_time: number
}

/**
 * Crew API
 */
