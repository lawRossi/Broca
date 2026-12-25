import { describe, expect, it } from 'vitest'
import { computeBallColor } from './connectionState'

describe('computeBallColor（球色状态机：红>黄>蓝）', () => {
  it('未连接 / 无选中 / agent disconnected → 红（优先级最高）', () => {
    expect(computeBallColor({ socketConnected: false, selectedAgentStatus: 'idle' })).toBe('red')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: undefined })).toBe('red')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'disconnected' })).toBe('red')
  })

  it('已连接且未说话（空闲）→ 浅蓝', () => {
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'idle' })).toBe('blue')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'running' })).toBe('blue')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'paused' })).toBe('blue')
  })

  it('已连接且正在说话（录音）→ 浅黄', () => {
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'idle', isSpeaking: true })).toBe('yellow')
  })

  it('红优先于黄：说话中但 agent 断开 → 红', () => {
    expect(
      computeBallColor({ socketConnected: true, selectedAgentStatus: 'disconnected', isSpeaking: true }),
    ).toBe('red')
    expect(computeBallColor({ socketConnected: false, selectedAgentStatus: 'idle', isSpeaking: true })).toBe('red')
  })
})
