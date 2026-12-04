// Canonical session types. Source: broca-web/frontend/src/api/session.ts (payloads use unknown instead of any).
import type { Message, MessageRole, MessageType } from './message.ts'

export interface Session {
  session_id: string
  description?: string
  workspace?: string
  created_at: string
  finished_at?: string
  category?: string // 会话分类：normal / agent-orchestration
  runner_status?: string // Runner 进程状态（由后端从 SessionRunner 表获取）
}

export interface Agent {
  agent_id: string
  config_id: string
  session_id: string
  name?: string
  role?: string
  created_at: string
  type?: string
  status?: string
  description?: string
}

export type { Message, MessageType, MessageRole }

export interface LatestAgentResponse {
  agent_id: string
  agent_name: string
  has_agents: boolean
}

export interface MessagesResponse {
  messages: Message[]
  total: number
  skip: number
  limit: number
}

export interface SessionsResponse {
  sessions: Session[]
  total: number
  skip: number
  limit: number
}

export interface SessionQueryParams {
  skip?: number
  limit?: number
  keyword?: string
  /**
   * 只看这个目录下的会话（**等于**该目录，或**位于其下**）。
   *
   * VS Code 会话管理抽屉的「只看当前项目」开关传当前打开的项目路径；Web 端不传
   * （= 列出全部）。服务端在分页**之前**过滤，所以 `total` 与分页都按筛选后的集合算。
   */
  workspace?: string
}

export interface CreateSessionParams {
  description?: string
  workspace?: string
  provider?: string
  model?: string
  category?: string
}

export interface UpdateSessionParams {
  description?: string
}

export interface CreateSessionResponse {
  session_id: string
  workspace: string
  agent_id: string
  description?: string
  provider?: string
  model?: string
}

export interface SessionStats {
  total_messages: number
  messages_by_type: Record<string, number>
  tool_call_errors: number
}

export interface TurnSummaryData {
  turn_id: string
  sequence_number: number
  agent_id: string
  agent_name: string | null
  started_at: string | null
  ended_at: string | null
  duration_seconds: number | null
  created_at: string | null
  // turn 状态：'active'（进行中）/ 'completed'（已完成）/ 'error'（中断）
  status: string
  // 后端计算的统计数据
  user_message: string | null
  /** 所有 user 消息（non-blocking 模式下一个 turn 可有多条） */
  user_messages: string[]
  /**
   * 与 `user_messages` 逐项对齐的来源标记：`true` 表示该条消息由其他 Agent 触发
   * （inter-agent request/delegate、编排 prompt、定时任务等），而非真人用户输入。
   */
  user_messages_from_agent?: boolean[]
  user_files?: Array<{ name: string; url: string; path: string; size: number; type: string }> | null
  total_steps: number
  tool_call_stats: Array<{ tool_name: string; count: number }>
  current_file_path: string | null
  current_todo_list: Array<{ name: string; status: string }>
  final_response: string
  is_reverted: boolean
  last_message_id: string | null
  // 文件变更摘要（后端仅在 turn_end 中有变更数据时返回）
  changed_files?: {
    total_added: number
    total_deleted: number
    total_modified: number
    files_added: string[]
    files_deleted: string[]
    files_modified: string[]
    first_snapshot_hash?: string
    last_snapshot_hash?: string
  }
}

export interface TurnsResponse {
  turns: TurnSummaryData[]
  total: number
  skip: number
  limit: number
  /**
   * 下一页应传的 `skip`（后端 `TurnPage.next_skip`）。
   *
   * 后端默认把内部子 agent 的 turn **附加**在每页结果里但不占 `limit` 配额，所以
   * `turns.length` 恒大于本页消耗的配额。翻页必须用它而不是 `skip + turns.length`，
   * 否则每个附加行都会多推进一格游标，每页漏掉一批主 agent 的 turn。
   * 旧后端没有这个字段 → 客户端退回 `skip + limit`。
   */
  next_skip?: number
}

export interface RunnerInfo {
  session_id: string
  pid: number | null
  status: string
  started_at: string | null
  ipc_address: string
  resource_usage: Record<string, unknown>
  last_heartbeat: string | null
  restart_count: number
  error_message: string | null
  uptime_seconds: number
}

export interface RunnerStats {
  total_runners: number
  max_concurrent: number
  available_slots: number
  by_status: Record<string, number>
  runners: RunnerInfo[]
}
