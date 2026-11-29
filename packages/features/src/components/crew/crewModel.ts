/**
 * Crew（编排管理）展示层映射与格式化。
 *
 * 视觉与文案对齐 `main` 分支 web 版 `views/Crews.vue` + `components/CrewProgressDag.vue`
 * 的内联实现；共享层需要同一套文案在两端复用，所以统一收敛到本模块。
 * 仅纯函数 + 常量：不依赖 store / 路由 / 宿主 API。
 */
import type { CrewExecution, ExecutionStatus, PhaseResult } from '@broca/protocol'

/** 与 `@broca/ui` 的 `UiTag.type` 取值范围一致（组件层不反向依赖 screens/）。 */
export type CrewTone = 'primary' | 'success' | 'warning' | 'danger' | 'info'

export interface CrewStatusMeta {
  readonly label: string
  readonly tone: CrewTone
}

const CREW_STATUS_META: Record<string, CrewStatusMeta> = {
  pending: { label: '待执行', tone: 'info' },
  running: { label: '运行中', tone: 'primary' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '已失败', tone: 'danger' },
  aborted: { label: '已中止', tone: 'warning' },
}

export function crewStatusMeta(status: ExecutionStatus | string): CrewStatusMeta {
  return CREW_STATUS_META[status] ?? { label: String(status || '未知'), tone: 'info' }
}

const ORCHESTRATOR_LABELS: Record<string, string> = {
  pipeline: '流水线',
  'supervisor-worker': '主管-工人',
  'round-table': '圆桌讨论',
  broadcast: '广播分发',
  consensus: '共识评估',
  composite: '组合嵌套',
}

export function orchestratorLabel(type?: string | null): string {
  if (!type) return '-'
  return ORCHESTRATOR_LABELS[type] ?? type
}

/** Agent 编排器下拉/文案用的稳定顺序（与 `OrchestratorType` 常量一致）。 */
export const ORCHESTRATOR_TYPES = [
  'pipeline',
  'supervisor-worker',
  'round-table',
  'broadcast',
  'consensus',
  'composite',
] as const

const PHASE_STATUS_META: Record<string, CrewStatusMeta> = {
  completed: { label: '完成', tone: 'success' },
  running: { label: '运行中', tone: 'primary' },
  failed: { label: '失败', tone: 'danger' },
  pending: { label: '等待', tone: 'info' },
}

export function phaseStatusMeta(status: string): CrewStatusMeta {
  return PHASE_STATUS_META[status] ?? { label: status || '未知', tone: 'info' }
}

export function shortId(id: string, length = 12): string {
  if (!id) return ''
  return id.length > length ? `${id.slice(0, length)}…` : id
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/**
 * `MM-DD HH:mm`。字符串按 ISO 解析；数字按 **秒级** 时间戳处理（后端
 * `modified_time` 是秒），与 main 分支 `formatModTime(ts * 1000)` 等价。
 */
export function formatDateTime(value?: string | number | null): string {
  if (value === undefined || value === null || value === '') return '-'
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value)
  const time = date.getTime()
  if (Number.isNaN(time)) return '-'
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 执行耗时：`-` / `42s` / `3m 5s`（对齐 main 的 `getDuration`）。 */
export function executionDuration(execution: Pick<CrewExecution, 'created_at' | 'completed_at'>): string {
  if (!execution.completed_at || !execution.created_at) return '-'
  const start = new Date(execution.created_at).getTime()
  const end = new Date(execution.completed_at).getTime()
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '-'
  const seconds = Math.round((end - start) / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/**
 * 0–100 整数进度：优先取后端算好的 `progress`（0–1），
 * 否则按已完成阶段比例估算（对齐 main 的 `overallProgress`）。
 */
export function executionProgress(execution: Pick<CrewExecution, 'progress' | 'phases'>): number {
  if (typeof execution.progress === 'number' && !Number.isNaN(execution.progress)) {
    return Math.round(execution.progress * 100)
  }
  const phases = execution.phases ?? []
  if (!phases.length) return 0
  const completed = phases.filter((phase) => phase.status === 'completed').length
  return Math.round((completed / phases.length) * 100)
}

export function progressStatus(status: ExecutionStatus | string): 'success' | 'exception' | undefined {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'exception'
  return undefined
}

/** `步骤 n / total`：`total` 用后端预期阶段数，缺失时回落为已上报阶段数。 */
export function phaseStepLabel(index: number, phasesLength: number, phasesTotal?: number): string {
  const total = phasesTotal && phasesTotal > 0 ? phasesTotal : phasesLength
  return `步骤 ${index + 1} / ${total}`
}

/** 阶段是否已上报（用于空态判断）。 */
export function hasPhases(phases?: readonly PhaseResult[]): boolean {
  return Boolean(phases && phases.length > 0)
}

/* ---------------------------------------------------------- editor payloads */

/** 「目标 Session」下拉项（`useCrewWorkspace` 生成，两个宿主共用）。 */
export interface CrewSessionOption {
  readonly value: string
  readonly label: string
}

/** 保存意图：`filename` 存在表示「另存为新文件」，否则回写当前文件。 */
export interface CrewYamlSavePayload {
  readonly content: string
  readonly filename?: string
}

/** 提交意图：把 YAML 交给指定会话执行。 */
export interface CrewYamlSubmitPayload {
  readonly content: string
  readonly sessionId: string
}
