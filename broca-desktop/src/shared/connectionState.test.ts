import { describe, expect, it } from 'vitest'
import { computeBallColor } from './connectionState'

describe('computeBallColor（球色状态机：红>蓝>绿）', () => {
  it('未连接 / 无选中 / agent disconnected → 红（优先级最高）', () => {
    expect(computeBallColor({ socketConnected: false, selectedAgentStatus: 'idle' })).toBe('red')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: undefined })).toBe('red')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'disconnected' })).toBe('red')
  })

  it('已连接且未说话 → 绿', () => {
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'idle' })).toBe('green')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'running' })).toBe('green')
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'paused' })).toBe('green')
  })

  it('已连接且正在说话 → 蓝', () => {
    expect(computeBallColor({ socketConnected: true, selectedAgentStatus: 'idle', isSpeaking: true })).toBe('blue')
  })

  it('红优先于蓝：说话中但 agent 断开 → 红', () => {
    expect(
      computeBallColor({ socketConnected: true, selectedAgentStatus: 'disconnected', isSpeaking: true }),
    ).toBe('red')
    expect(computeBallColor({ socketConnected: false, selectedAgentStatus: 'idle', isSpeaking: true })).toBe('red')
  })
})
