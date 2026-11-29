import { describe, expect, expectTypeOf, it } from 'vitest'
import type { CrewEventData, Message, MessageData, MessageType, RequestResolvedData } from './index'
import { isCrewEventData, isRequestResolvedData } from './index'

const base: Omit<Message, 'data'> = {
  message_id: 'msg-1',
  message_type: 'system_message',
  timestamp: '2025-01-01T00:00:00Z',
  role: 'system',
}

describe('protocol types: key payloads', () => {
  it('request_resolved payload is typed and narrowed by the guard', () => {
    const data: RequestResolvedData = { request_id: 'q-1', resolved_type: 'agent_query' }
    const message: Message = { ...base, message_type: 'request_resolved', data }
    expect(message.message_type).toBe('request_resolved')
    expect(isRequestResolvedData(message.data)).toBe(true)
    if (isRequestResolvedData(message.data)) {
      expectTypeOf(message.data.request_id).toEqualTypeOf<string>()
      expect(message.data.resolved_type).toBe('agent_query')
    }
  })

  it('crew_event payload is carried by a system_message data envelope', () => {
    const data: CrewEventData = { crew_event: 'execution_completed', payload: { execution_id: 'e-1' } }
    const message: Message = { ...base, data }
    expect(isCrewEventData(message.data)).toBe(true)
    if (isCrewEventData(message.data)) {
      expectTypeOf(message.data.crew_event).toEqualTypeOf<string>()
    }
  })

  it('rejects malformed payloads at compile time (type-level assertions)', () => {
    expectTypeOf<MessageType>().toMatchTypeOf<string>()
    expectTypeOf<MessageData>().toMatchTypeOf<Record<string, unknown>>()
    // @ts-expect-error request_id must be a string
    const badResolved: RequestResolvedData = { request_id: 1, resolved_type: 'permission' }
    expect(badResolved).toBeDefined()
  })
})
