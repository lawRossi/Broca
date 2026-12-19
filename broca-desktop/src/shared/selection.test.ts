import { describe, expect, it } from 'vitest'
import { abbreviateSessionId, hasMoreSessions, nextSessionSkip, pickDefaultAgent } from './selection'

describe('pickDefaultAgent（G2/F10/F11）', () => {
  it('按 role=main-agent 选默认，非按名称', () => {
    const agents = [
      { agent_id: 'id-1', role: 'explorer' },
      { agent_id: 'id-main', role: 'main-agent' },
    ]
    expect(pickDefaultAgent(agents)).toEqual({ agentId: 'id-main', degraded: false, reason: 'main-agent' })
  })

  it('无 main-agent 时退化到首个可用 agent 并标记 degraded', () => {
    const agents = [
      { agent_id: 'id-1', role: 'explorer' },
      { agent_id: 'id-2', role: 'assistant' },
    ]
    expect(pickDefaultAgent(agents)).toEqual({ agentId: 'id-1', degraded: true, reason: 'fallback-first' })
  })

  it('无 agent 时返回 null（G2/F11）', () => {
    expect(pickDefaultAgent([])).toEqual({ agentId: null, degraded: false, reason: 'no-agent' })
  })
})

describe('会话分页（G2/F9）', () => {
  it('total 超过 limit 时可继续翻页触达', () => {
    expect(hasMoreSessions(45, 0, 20)).toBe(true)
    expect(nextSessionSkip(0, 20)).toBe(20)
    expect(hasMoreSessions(45, 40, 20)).toBe(false)
  })
})

describe('abbreviateSessionId（前面折叠，保留尾部）', () => {
  it('长 id 折叠前部、保留尾部', () => {
    expect(abbreviateSessionId('session_c822e30e312f484d')).toBe('…2f484d')
    expect(abbreviateSessionId('abcdefghij', 4)).toBe('…ghij')
  })

  it('短 id 原样返回，空串返回空串', () => {
    expect(abbreviateSessionId('short')).toBe('short')
    expect(abbreviateSessionId('abcdefg')).toBe('abcdefg') // 7 = keepTail(6)+1 → 不折叠
    expect(abbreviateSessionId('abcdefgh')).toBe('…cdefgh') // 8 → 折叠
    expect(abbreviateSessionId('')).toBe('')
  })
})
