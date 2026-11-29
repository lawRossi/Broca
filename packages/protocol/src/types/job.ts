// Canonical job types. Source: broca-web/frontend/src/api/job.ts (payloads use unknown instead of any).

export const JobType = {
  REMINDER: 'reminder',
  COMMAND: 'command',
} as const

export type JobType = (typeof JobType)[keyof typeof JobType]

/**
 * 任务状态
 */

export const JobStatus = {
  ACTIVE: 'active',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
} as const

export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus]

/**
 * 触发器类型
 */

export const TriggerType = {
  CRON: 'cron',
  INTERVAL: 'interval',
  DATE: 'date',
} as const

export type TriggerType = (typeof TriggerType)[keyof typeof TriggerType]

/**
 * 触发器配置基类
 */

export interface BaseTriggerConfig {
  [key: string]: unknown
}

/**
 * Cron触发器配置
 */

export interface CronTriggerConfig extends BaseTriggerConfig {
  minute?: string
  hour?: string
  day?: string
  month?: string
  day_of_week?: string
}

/**
 * Interval触发器配置
 */

export interface IntervalTriggerConfig extends BaseTriggerConfig {
  seconds?: number
  minutes?: number
  hours?: number
  days?: number
  weeks?: number
}

/**
 * Date触发器配置
 */

export interface DateTriggerConfig extends BaseTriggerConfig {
  run_date?: string
}

export type TriggerConfig = CronTriggerConfig | IntervalTriggerConfig | DateTriggerConfig

/**
 * 任务基础信息
 */

export interface Job {
  job_id: string
  name: string
  job_type: JobType
  status: JobStatus
  trigger_type: TriggerType
  trigger_config: TriggerConfig
  content: string
  session_id?: string
  agent_id?: string
  created_at: string
  updated_at: string
  next_run_time?: string
}

/**
 * 任务执行记录
 */

export interface JobExecution {
  execution_id: string
  executed_at: string
  success: boolean
  result?: string
}

/**
 * 任务详情（包含执行历史）
 */

export interface JobDetail {
  job: Job
  executions: JobExecution[]
}

/**
 * 任务列表响应
 */

export interface JobsResponse {
  jobs: Job[]
  total: number
  skip: number
  limit: number
}

/**
 * 任务执行历史响应
 */

export interface JobExecutionsResponse {
  executions: JobExecution[]
  total: number
  skip: number
  limit: number
}

/**
 * 任务查询参数
 */

export interface JobQueryParams {
  skip?: number
  limit?: number
  status?: JobStatus
  job_type?: JobType
  session_id?: string
  keyword?: string
  order_by?: string
}

/**
 * 任务更新请求
 */

export interface JobUpdateRequest {
  name?: string
  content?: string
}

/**
 * 任务API
 */
