import { describe, expect, it } from 'vitest'
import type { RawAgentMessage } from './messageFeed'
import { shouldStopTtsOnAgentMessage } from './ttsStopOnMessage'

/**
 * 「新消息到来 → 停掉 TTS 播报」纯逻辑单测：仅当「TTS 正在朗读」且「消息属于当前选中会话 + Agent」
 * 时返回 true（barge-in 之外的第二个打断源）。
 */
const sel = { sessionId: 's1', agentId: 'a1' }

const agentMsg = (over: Partial<RawAgentMessage> = {}): RawAgentMessage => ({
  message_type: 'agent_response',
  sender_id: 'a1',
  subscription: 's1',
  ...over,
})

describe('ttsStopOnMessage（新消息到来打断 TTS 纯逻辑）', () => {
  it('朗读中 + 消息属于当前选中会话/Agent → 停', () => {
    expect(shouldStopTtsOnAgentMessage(agentMsg(), sel, true)).toBe(true)
  })

  it('未在朗读 → 即便消息属于选中也无需停', () => {
    expect(shouldStopTtsOnAgentMessage(agentMsg(), sel, false)).toBe(false)
  })

  it('朗读中但消息来自其它 Agent → 不停', () => {
    expect(shouldStopTtsOnAgentMessage(agentMsg({ sender_id: 'a2' }), sel, true)).toBe(false)
  })

  it('朗读中但消息属于其它会话 → 不停（防串台）', () => {
    expect(shouldStopTtsOnAgentMessage(agentMsg({ subscription: 's2' }), sel, true)).toBe(false)
  })

  it('以 agent_id / room 字段也能匹配选中', () => {
    expect(
      shouldStopTtsOnAgentMessage(
        agentMsg({ sender_id: undefined, agent_id: 'a1', subscription: undefined, room: 's1' }),
        sel,
        true,
      ),
    ).toBe(true)
  })

  it('未选中会话或 Agent → 不停', () => {
    expect(shouldStopTtsOnAgentMessage(agentMsg(), { sessionId: null, agentId: 'a1' }, true)).toBe(
      false,
    )
    expect(shouldStopTtsOnAgentMessage(agentMsg(), { sessionId: 's1', agentId: null }, true)).toBe(
      false,
    )
  })
})
