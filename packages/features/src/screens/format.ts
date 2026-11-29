/**
 * Presentation helpers shared by the Jobs / Tasks screens.
 *
 * The `main` branch web app formatted these values inline in each component;
 * the shared screens need the exact same text in two hosts, so the formatters
 * live here and both the list and the detail screen reuse them.
 */
import type { Job, JobStatus, JobType, TaskPriority, TaskStatus, TriggerConfig } from '@broca/protocol'

export type TagTone = 'primary' | 'success' | 'warning' | 'danger' | 'info'

/* ------------------------------------------------------------------ jobs */

const JOB_STATUS_META: Record<string, { label: string; tone: TagTone }> = {
  active: { label: '活跃', tone: 'success' },
  paused: { label: '暂停', tone: 'warning' },
  completed: { label: '完成', tone: 'info' },
  cancelled: { label: '取消', tone: 'danger' },
}

export function jobStatusMeta(status: JobStatus | string): { label: string; tone: TagTone } {
  return JOB_STATUS_META[status] ?? { label: '未知', tone: 'info' }
}

export function jobTypeMeta(jobType: JobType | string): { icon: string; text: string } {
  if (jobType === 'reminder') return { icon: '🔔', text: '提醒任务' }
  if (jobType === 'command') return { icon: '⚡', text: '命令任务' }
  return { icon: '❓', text: '未知类型' }
}

/** `Cron: 0 * * * *` / `间隔: 1天2小时` / `时间: 2025-01-01 08:00` */
export function formatTrigger(triggerType: string, config: TriggerConfig | undefined): string {
  const raw = (config ?? {}) as Record<string, unknown>
  if (triggerType === 'cron') {
    return `Cron: ${raw.minute || '*'} ${raw.hour || '*'} ${raw.day || '*'} ${raw.month || '*'} ${raw.day_of_week || '*'}`
  }
  if (triggerType === 'interval') {
    const parts: string[] = []
    if (raw.weeks) parts.push(`${raw.weeks}周`)
    if (raw.days) parts.push(`${raw.days}天`)
    if (raw.hours) parts.push(`${raw.hours}小时`)
    if (raw.minutes) parts.push(`${raw.minutes}分钟`)
    if (raw.seconds) parts.push(`${raw.seconds}秒`)
    return `间隔: ${parts.join('') || '未配置'}`
  }
  if (triggerType === 'date') return `时间: ${raw.run_date || '未配置'}`
  return '未知触发器'
}

export function formatJobTrigger(job: Job): string {
  return formatTrigger(String(job.trigger_type), job.trigger_config)
}

export function contentPreview(content?: string): string {
  if (!content) return '无内容'
  return content.length > 50 ? `${content.substring(0, 50)}...` : content
}

/* ----------------------------------------------------------- date / time */

function toDate(value?: string): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** `2025/01/02 03:04` — the short form used in the list cards. */
export function formatShortDate(value?: string): string {
  const date = toDate(value)
  if (!date) return '未设置'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** `2025/01/02 03:04:05` — the long form used in the detail drawers. */
export function formatLongDate(value?: string): string {
  const date = toDate(value)
  if (!date) return '未设置'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

/** `刚刚` / `5分钟前` / `3小时前` / `2天前` / `1月2日` */
export function formatRelativeDate(value?: string): string {
  const date = toDate(value)
  if (!date) return '未设置'
  const diffMs = Date.now() - date.getTime()
  const minutes = Math.floor(diffMs / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}分钟前`
  const hours = Math.floor(diffMs / 3600000)
  if (hours < 24) return `${hours}小时前`
  const days = Math.floor(diffMs / 86400000)
  if (days < 7) return `${days}天前`
  return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

/* ----------------------------------------------------------------- tasks */

const TASK_STATUS_META: Record<string, { label: string; tone: TagTone }> = {
  pending: { label: '待处理', tone: 'info' },
  in_progress: { label: '进行中', tone: 'primary' },
  blocked: { label: '已阻塞', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
}

const TASK_PRIORITY_META: Record<string, { label: string; tone: TagTone }> = {
  low: { label: '低', tone: 'info' },
  medium: { label: '中', tone: 'warning' },
  high: { label: '高', tone: 'danger' },
}

export function taskStatusMeta(status: TaskStatus | string): { label: string; tone: TagTone } {
  return TASK_STATUS_META[status] ?? { label: '未知', tone: 'info' }
}

export function taskPriorityMeta(priority: TaskPriority | string): { label: string; tone: TagTone } {
  return TASK_PRIORITY_META[priority] ?? { label: '未知', tone: 'info' }
}

/** Dot colour used by the list cards (mirrors the `main` status dot). */
export function taskStatusDot(status: TaskStatus | string): string {
  switch (status) {
    case 'pending':
      return 'var(--broca-color-info)'
    case 'in_progress':
      return 'var(--broca-color-primary)'
    case 'blocked':
      return 'var(--broca-color-warning)'
    case 'completed':
      return 'var(--broca-color-success)'
    default:
      return 'var(--broca-color-fg-muted)'
  }
}

export function descriptionPreview(description?: string, limit = 100): string {
  if (!description) return ''
  return description.length > limit ? `${description.substring(0, limit)}...` : description
}
