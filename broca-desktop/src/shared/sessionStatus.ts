/**
 * 会话 Runner 状态归一化与启停判定（纯逻辑，便于单测）。
 *
 * 后端 `GET /api/session/sessions` 每个会话带 `runner_status`，取值来自
 * `broca/session_runner/models.py:RunnerStatus`（alive / starting / shutting_down /
 * dead / error / unknown），无 runner 进程时为 `none`。
 * 这里把原始值归一为 UI 用的 5 态 + unknown，并派生标签/样式/按钮可用性。
 */

export type SessionRunStatus = 'running' | 'starting' | 'stopping' | 'stopped' | 'error' | 'unknown'

/** 后端原始 runner_status → 归一态。none/空 → stopped。 */
export function normalizeRunnerStatus(raw?: string | null): SessionRunStatus {
  switch ((raw ?? '').toLowerCase()) {
    case 'alive':
      return 'running'
    case 'starting':
      return 'starting'
    case 'shutting_down':
    case 'stopping':
      return 'stopping'
    case 'dead':
    case 'none':
    case '':
      return 'stopped'
    case 'error':
      return 'error'
    default:
      return 'unknown'
  }
}

/** 状态中文标签。 */
export function sessionStatusLabel(s: SessionRunStatus): string {
  switch (s) {
    case 'running':
      return '运行中'
    case 'starting':
      return '启动中'
    case 'stopping':
      return '停止中'
    case 'stopped':
      return '已停止'
    case 'error':
      return '异常'
    default:
      return '未知'
  }
}

/** 状态对应的样式类后缀（.session-status--<key>）。 */
export function sessionStatusClass(s: SessionRunStatus): string {
  return `session-status--${s}`
}

/** 是否可点「停止」（运行中 / 启动中）。 */
export function canStopRunner(s: SessionRunStatus): boolean {
  return s === 'running' || s === 'starting'
}

/** 是否可点「启动」（已停止 / 异常 / 未知；停止中与启动中不可再启）。 */
export function canStartRunner(s: SessionRunStatus): boolean {
  return s === 'stopped' || s === 'error' || s === 'unknown'
}
