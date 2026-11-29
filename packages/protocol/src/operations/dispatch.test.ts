/**
 * 派发语义纯函数的红线测试。
 *
 * 这些用例守的是**两端共享的语义**：只要 `messageDispatchPlan` 少返回一步，Web 与
 * VS Code 的弹窗/编排就会同时坏掉（而不再是只有一端坏）。历史上这两处都单独踩过，
 * 现在规则收在一处，这里就是那个「一处」。
 */
import { describe, expect, it } from 'vitest'
import type { Message, MessageType } from '../types/index.ts'
import {
  CREW_CHANNEL,
  MESSAGE_CHANNEL,
  createDeliveryGate,
  isCrewEventMessage,
  messageDispatchPlan,
  subscriptionChannel,
} from './dispatch.ts'
import { MESSAGE_EVENT_NAMES, crewEvent, extensionToWebViewChannels, messageEvent } from './events.ts'

function message(message_type: MessageType, data: Record<string, unknown> = {}): Message {
  return {
    message_id: `m-${message_type}`,
    message_type,
    timestamp: '2026-01-01T00:00:00Z',
    role: 'assistant',
    data,
  }
}

function channelsOf(msg: Message): string[] {
  return messageDispatchPlan(msg).map(([channel]) => channel)
}

describe('messageDispatchPlan — 频道摊派语义', () => {
  it('always emits the generic `message` channel first', () => {
    const msg = message('agent_response', { content: 'hi' })
    const [first] = messageDispatchPlan(msg)
    expect(first).toEqual([MESSAGE_CHANNEL, msg])
  })

  it('re-dispatches `message_type` as its own channel (dialog / running-state subscriptions)', () => {
    const msg = message('permission_request', { request_id: 'r-1' })
    expect(channelsOf(msg)).toEqual(['message', 'permission_request'])
  })

  it('keeps the documented order message → message_type → crewEvent', () => {
    const msg = message('system_message', { crew_event: 'crew_execution_update' })
    expect(channelsOf(msg)).toEqual(['message', 'system_message', 'crewEvent'])
  })

  it('never double-feeds a channel when message_type equals the generic channel', () => {
    const msg = message('message' as MessageType)
    expect(channelsOf(msg)).toEqual(['message'])
  })

  it('emits `crewEvent` carrying the WHOLE message (shared crewSlice reads message.data)', () => {
    const msg = message('system_message', { crew_event: 'crew_execution_update', payload: { id: 'e-1' } })
    const step = messageDispatchPlan(msg).find(([channel]) => channel === 'crewEvent')
    expect(step).toBeDefined()
    // 关键：载荷是整条 Message，而不是 `data.payload` —— 派发后者会被 crewSlice 静默丢弃。
    expect(step?.[1]).toBe(msg)
    expect(step?.[1]).not.toBe(msg.data.payload)
  })

  it('does not emit `crewEvent` for a plain system_message', () => {
    expect(channelsOf(message('system_message', { content: 'just text' }))).toEqual(['message', 'system_message'])
  })

  it('does not emit `crewEvent` when the payload rides a non-system_message type', () => {
    expect(channelsOf(message('agent_response', { crew_event: 'x' }))).toEqual(['message', 'agent_response'])
  })

  it('turns every registered message_type into a dispatchable channel (protocol table coverage)', () => {
    for (const name of MESSAGE_EVENT_NAMES) {
      const msg = message(name)
      expect(channelsOf(msg), `${name} must be dispatchable`).toContain(name)
    }
  })
})

describe('频道名常量 — 与协议表对齐', () => {
  it('MESSAGE_CHANNEL matches the protocol table', () => {
    expect(MESSAGE_CHANNEL).toBe(messageEvent.name)
    expect(MESSAGE_CHANNEL).toBe(extensionToWebViewChannels.message.name)
  })

  it('CREW_CHANNEL matches the protocol table downlink', () => {
    expect(CREW_CHANNEL).toBe(extensionToWebViewChannels.crewEvent.name)
    expect(CREW_CHANNEL).toBe(crewEvent.bindings.channel)
  })

  it('CREW_CHANNEL (dispatch name `crewEvent`) is NOT the socket event name (`crew_event`)', () => {
    // 两者混用会导致 subscribeCrew 的 handler 永不触发；这条断言把区别钉死。
    expect(CREW_CHANNEL).toBe('crewEvent')
    expect(crewEvent.name).toBe('crew_event')
    expect(CREW_CHANNEL).not.toBe(crewEvent.name)
  })
})

describe('subscriptionChannel — 订阅串到频道映射', () => {
  it('maps a crew subscription to the crew channel (isolated from chat)', () => {
    expect(subscriptionChannel('crew:s-1')).toBe(CREW_CHANNEL)
  })

  it('maps a session subscription to the message stream', () => {
    expect(subscriptionChannel('s-1')).toBe(MESSAGE_CHANNEL)
  })

  it('treats an empty subscription as a session channel', () => {
    expect(subscriptionChannel('')).toBe(MESSAGE_CHANNEL)
  })

  it('does not treat a session id that merely contains `crew:` as a crew subscription', () => {
    expect(subscriptionChannel('session-crew:1')).toBe(MESSAGE_CHANNEL)
  })
})

describe('isCrewEventMessage — 谓词', () => {
  it('accepts system_message carrying crew_event', () => {
    expect(isCrewEventMessage(message('system_message', { crew_event: 'started' }))).toBe(true)
  })

  it('rejects plain system_message, other types and nullish input', () => {
    expect(isCrewEventMessage(message('system_message', { content: 'x' }))).toBe(false)
    expect(isCrewEventMessage(message('agent_response', { crew_event: 'x' }))).toBe(false)
    expect(isCrewEventMessage(null)).toBe(false)
    expect(isCrewEventMessage(undefined)).toBe(false)
  })
})

describe('createDeliveryGate — 双路投递去重', () => {
  it('lets the first delivery through and drops a repeat of the same reference', () => {
    const gate = createDeliveryGate()
    const payload = { message_id: 'm-1' }
    expect(gate(payload)).toBe(true)
    expect(gate(payload)).toBe(false)
    // 同一个值、不同引用仍然算新消息（宿主再次下发会构造新对象）。
    expect(gate({ message_id: 'm-1' })).toBe(true)
  })

  it('tracks references per gate (no cross-test leakage)', () => {
    const payload = { x: 1 }
    expect(createDeliveryGate()(payload)).toBe(true)
    expect(createDeliveryGate()(payload)).toBe(true)
  })

  it('always lets primitives through (lifecycle events are strings/booleans)', () => {
    const gate = createDeliveryGate()
    expect(gate('connected')).toBe(true)
    expect(gate('connected')).toBe(true)
    expect(gate(null)).toBe(true)
    expect(gate(undefined)).toBe(true)
    expect(gate(0)).toBe(true)
  })
})
