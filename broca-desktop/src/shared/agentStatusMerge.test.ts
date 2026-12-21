import { describe, expect, it } from 'vitest'
import {
  applyTurnEnd,
  applyTurnStart,
  mergeAgentRunState,
  mergeAgentRunStates,
  normalizeAgentRunState,
} from './agentStatusMerge'

describe('normalizeAgentRunState（四态映射）', () => {
  it('按 agent_status 字段映射四态，未知值按 disconnected', () => {
    expect(normalizeAgentRunState('running')).toBe('running')
    expect(normalizeAgentRunState('paused')).toBe('paused')
    expect(normalizeAgentRunState('idle')).toBe('idle')
    expect(normalizeAgentRunState('disconnected')).toBe('disconnected')
    expect(normalizeAgentRunState('weird')).toBe('disconnected')
    expect(normalizeAgentRunState(undefined)).toBe('disconnected')
  })
})

describe('mergeAgentRunState（四态合并，不归一 paused/disconnected）', () => {
  it('paused/disconnected 原样保留（REST 权威，不被归一成 idle）', () => {
    expect(mergeAgentRunState('paused', undefined, false)).toBe('paused')
    expect(mergeAgentRunState('disconnected', undefined, false)).toBe('disconnected')
    expect(mergeAgentRunState('paused', 'idle', false)).toBe('paused')
  })

  it('running → idle 的降级不被心跳滞后 idle 覆盖（非子 Agent 保持 running）', () => {
    expect(mergeAgentRunState('idle', 'running', false)).toBe('running')
  })

  it('子 Agent 豁免保护：running → idle 允许降级', () => {
    expect(mergeAgentRunState('idle', 'running', true)).toBe('idle')
  })

  it('dbStatus=running 时保持 running', () => {
    expect(mergeAgentRunState('running', 'idle', false)).toBe('running')
  })

  it('running→idle 保护有宽限期：超过宽限期仍读到 DB idle 则按 DB 权威降级', () => {
    // 宽限期内 → 保持 running（防陈旧 REST 响应 / 心跳滞后误降级）
    expect(mergeAgentRunState('idle', 'running', false, { sinceRunningMs: 3000, graceMs: 10000 })).toBe('running')
    // 超过宽限期 → 认定 turn_end 丢失，降级为 idle（修复卡「运行中」）
    expect(mergeAgentRunState('idle', 'running', false, { sinceRunningMs: 20000, graceMs: 10000 })).toBe('idle')
  })

  it('forceIdle 绕过保护，直接信任 DB idle（重连/打断对账）', () => {
    expect(mergeAgentRunState('idle', 'running', false, { forceIdle: true })).toBe('idle')
  })
})

describe('mergeAgentRunStates（周期刷新）', () => {
  it('合并后端列表与当前状态，四态逐一正确', () => {
    const agents = [
      { agent_id: 'a-main', role: 'main-agent', agent_status: 'idle' },
      { agent_id: 'a-run', agent_status: 'running' },
      { agent_id: 'a-pause', agent_status: 'paused' },
      { agent_id: 'a-disc', agent_status: 'disconnected' },
    ]
    const prev = { 'a-main': 'running' as const }
    const merged = mergeAgentRunStates(agents, prev)
    expect(merged['a-main']).toBe('running') // 心跳滞后 idle 不覆盖 running
    expect(merged['a-run']).toBe('running')
    expect(merged['a-pause']).toBe('paused')
    expect(merged['a-disc']).toBe('disconnected')
  })

  it('周期刷新：runningSince 超过宽限期后，DB idle 可降级卡住的 running', () => {
    const agents = [{ agent_id: 'a-main', role: 'main-agent', agent_status: 'idle' }]
    const prev = { 'a-main': 'running' as const }
    const now = 100_000
    // 刚进入 running（宽限期内）→ 保持 running
    expect(
      mergeAgentRunStates(agents, prev, { now, runningSince: { 'a-main': now - 3000 }, graceMs: 10000 })[
        'a-main'
      ],
    ).toBe('running')
    // 已 running 20s（超宽限期）→ DB idle 权威降级
    expect(
      mergeAgentRunStates(agents, prev, { now, runningSince: { 'a-main': now - 20000 }, graceMs: 10000 })[
        'a-main'
      ],
    ).toBe('idle')
  })

  it('周期刷新：trustIdle 绕过保护（重连/打断后对账）', () => {
    const agents = [{ agent_id: 'a-main', role: 'main-agent', agent_status: 'idle' }]
    const prev = { 'a-main': 'running' as const }
    expect(mergeAgentRunStates(agents, prev, { trustIdle: true })['a-main']).toBe('idle')
  })
})

describe('turn_start / turn_end 实时覆盖（G2/F7）', () => {
  it('turn_start → 运行中，turn_end → 空闲', () => {
    let states: Record<string, ReturnType<typeof normalizeAgentRunState>> = { 'a-main': 'idle' }
    states = applyTurnStart(states, 'a-main')
    expect(states['a-main']).toBe('running')
    states = applyTurnEnd(states, 'a-main')
    expect(states['a-main']).toBe('idle')
  })
})
