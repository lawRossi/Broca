// Canonical task types. Source: broca-web/frontend/src/api/task.ts (payloads use unknown instead of any).

export const TaskStatus = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  BLOCKED: 'blocked',
  COMPLETED: 'completed',
} as const

export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus]

/**
 * 任务优先级
 */

export const TaskPriority = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
} as const

export type TaskPriority = (typeof TaskPriority)[keyof typeof TaskPriority]

/**
 * 任务基础信息
 */

export interface Task {
  task_id: string
  name: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  assignee?: string
  parent_id?: string
  session_id?: string
  details?: string
  acceptance_criteria?: string[]
  context_files?: string[]
  context_links?: string[]
  context_notes?: string
  report?: string
  dependencies?: string[]
  created_at: string
  updated_at: string
}

/**
 * 任务评论
 */

export interface TaskComment {
  comment_id: string
  author: string
  content: string
  created_at: string
}

/**
 * 子任务信息
 */

export interface ChildTask {
  task_id: string
  name: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  assignee?: string
  created_at: string
  updated_at: string
}

/**
 * 任务详情（包含评论和子任务）
 */

export interface TaskDetail {
  task: Task
  comments: TaskComment[]
  children: ChildTask[]
}

/**
 * 任务列表响应
 */

export interface TasksResponse {
  tasks: Task[]
  total: number
  skip: number
  limit: number
}

/**
 * 任务评论响应
 */

export interface TaskCommentsResponse {
  comments: TaskComment[]
  total: number
  skip: number
  limit: number
}

/**
 * 子任务响应
 */

export interface TaskChildrenResponse {
  children: ChildTask[]
}

/**
 * 任务查询参数
 */

export interface TaskQueryParams {
  skip?: number
  limit?: number
  status?: TaskStatus
  priority?: TaskPriority
  assignee?: string
  session_id?: string
  parent_id?: string
  keyword?: string
  order_by?: string
}

/**
 * 任务创建请求
 */

export interface TaskCreateRequest {
  name: string
  description: string
  priority?: TaskPriority
  parent_id?: string
  assignee?: string
  dependencies?: string[]
  details?: string
  context_files?: string[]
  context_links?: string[]
  context_notes?: string
  acceptance_criteria?: string[]
  report?: string
  session_id?: string
}

/**
 * 任务更新请求
 */

export interface TaskUpdateRequest {
  name?: string
  description?: string
  status?: TaskStatus
  priority?: TaskPriority
  assignee?: string
  dependencies?: string[]
  details?: string
  context_files?: string[]
  context_links?: string[]
  context_notes?: string
  acceptance_criteria?: string[]
  report?: string
}

/**
 * 评论创建请求
 */

export interface CommentCreateRequest {
  author: string
  content: string
}

/**
 * 任务搜索参数
 */

export interface TaskSearchParams {
  query: string
  session_id?: string
  skip?: number
  limit?: number
}

/**
 * 任务API
 */
