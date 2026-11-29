import type { Session } from '@broca/protocol'

export type RunnerTone = 'success' | 'warning' | 'danger' | 'info'

const TONES: Record<string, RunnerTone> = {
  alive: 'success',
  starting: 'warning',
  shutting_down: 'warning',
  error: 'danger',
  dead: 'info',
  unknown: 'info',
  none: 'info',
}

const LABELS: Record<string, string> = {
  alive: 'Running',
  starting: 'Starting',
  shutting_down: 'Stopping',
  error: 'Error',
  dead: 'Stopped',
  unknown: 'Unknown',
  none: 'Idle',
}

/** Tone for a raw runner status string (`alive`/`starting`/…). */
export function runnerToneOf(status: string | undefined): RunnerTone {
  return TONES[status ?? 'none'] ?? 'info'
}

/** Human label for a raw runner status string (`alive` → Running). */
export function runnerLabelOf(status: string | undefined): string {
  return LABELS[status ?? 'none'] ?? 'Unknown'
}

export function runnerTone(session: Session): RunnerTone {
  return runnerToneOf(session.runner_status)
}

export function runnerLabel(session: Session): string {
  return runnerLabelOf(session.runner_status)
}

export function sessionTitle(session: Session): string {
  return session.description?.trim() || session.session_id
}

export function mobileClass(mobile: boolean): string {
  return mobile ? 'broca-session--mobile' : 'broca-session--desktop'
}
