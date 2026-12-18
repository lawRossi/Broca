import { describe, expect, it } from 'vitest'
import { buildAbortCommand, canAbort } from './abort'

describe('abort（打断指令纯逻辑）', () => {
  it('canAbort when agent is running or paused', () => {
    expect(canAbort('running')).toBe(true)
    expect(canAbort('paused')).toBe(true)
    expect(canAbort('idle')).toBe(false)
    expect(canAbort('disconnected')).toBe(false)
    expect(canAbort(undefined)).toBe(false)
  })

  it('buildAbortCommand shapes abort command to receiver', () => {
    const payload = buildAbortCommand({
      messageId: 'm1',
      timestamp: '2026-01-01T00:00:00.000Z',
      senderId: 'client-1',
      receiverId: 'agent-1',
      subscription: 'sess-1',
    })
    expect(payload).toEqual({
      message_id: 'm1',
      message_type: 'command',
      timestamp: '2026-01-01T00:00:00.000Z',
      role: 'system',
      sender_id: 'client-1',
      receiver_id: 'agent-1',
      subscription: 'sess-1',
      data: { command: 'abort', arguments: {} },
    })
  })

  it('buildAbortCommand routes receiver_id and subscription to selected targets', () => {
    const p = buildAbortCommand({
      messageId: 'm',
      timestamp: 't',
      senderId: 'c',
      receiverId: 'agent-B',
      subscription: 'session-B',
    })
    expect(p.receiver_id).toBe('agent-B')
    expect(p.subscription).toBe('session-B')
    expect(p.message_type).toBe('command')
    expect(p.data.command).toBe('abort')
  })
})
