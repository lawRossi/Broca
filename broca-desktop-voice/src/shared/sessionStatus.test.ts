import { describe, expect, it } from 'vitest'
import {
  canStartRunner,
  canStopRunner,
  normalizeRunnerStatus,
  sessionStatusClass,
  sessionStatusLabel,
} from './sessionStatus'

describe('sessionStatus 归一化', () => {
  it('maps backend RunnerStatus values to UI states', () => {
    expect(normalizeRunnerStatus('alive')).toBe('running')
    expect(normalizeRunnerStatus('starting')).toBe('starting')
    expect(normalizeRunnerStatus('shutting_down')).toBe('stopping')
    expect(normalizeRunnerStatus('dead')).toBe('stopped')
    expect(normalizeRunnerStatus('error')).toBe('error')
    expect(normalizeRunnerStatus('unknown')).toBe('unknown')
  })

  it('treats none / empty / null as stopped and is case-insensitive', () => {
    expect(normalizeRunnerStatus('none')).toBe('stopped')
    expect(normalizeRunnerStatus('')).toBe('stopped')
    expect(normalizeRunnerStatus(null)).toBe('stopped')
    expect(normalizeRunnerStatus(undefined)).toBe('stopped')
    expect(normalizeRunnerStatus('ALIVE')).toBe('running')
    expect(normalizeRunnerStatus('Shutting_Down')).toBe('stopping')
  })

  it('falls back to unknown for unrecognized values', () => {
    expect(normalizeRunnerStatus('weird')).toBe('unknown')
  })
})

describe('sessionStatus 标签与样式', () => {
  it('produces distinct Chinese labels', () => {
    expect(sessionStatusLabel('running')).toBe('运行中')
    expect(sessionStatusLabel('starting')).toBe('启动中')
    expect(sessionStatusLabel('stopping')).toBe('停止中')
    expect(sessionStatusLabel('stopped')).toBe('已停止')
    expect(sessionStatusLabel('error')).toBe('异常')
    expect(sessionStatusLabel('unknown')).toBe('未知')
  })

  it('builds a class suffix per state', () => {
    expect(sessionStatusClass('running')).toBe('session-status--running')
    expect(sessionStatusClass('stopped')).toBe('session-status--stopped')
  })
})

describe('sessionStatus 启停判定', () => {
  it('can stop while running or starting', () => {
    expect(canStopRunner('running')).toBe(true)
    expect(canStopRunner('starting')).toBe(true)
    expect(canStopRunner('stopping')).toBe(false)
    expect(canStopRunner('stopped')).toBe(false)
    expect(canStopRunner('error')).toBe(false)
  })

  it('can start while stopped / error / unknown only', () => {
    expect(canStartRunner('stopped')).toBe(true)
    expect(canStartRunner('error')).toBe(true)
    expect(canStartRunner('unknown')).toBe(true)
    expect(canStartRunner('running')).toBe(false)
    expect(canStartRunner('starting')).toBe(false)
    expect(canStartRunner('stopping')).toBe(false)
  })

  it('never both start and stop at once', () => {
    const all = ['running', 'starting', 'stopping', 'stopped', 'error', 'unknown'] as const
    for (const s of all) {
      expect(canStartRunner(s) && canStopRunner(s)).toBe(false)
    }
  })
})
