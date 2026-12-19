import { describe, expect, it } from 'vitest'
import {
  buildUserMessage,
  canSendText,
  planAutoSend,
  planManualSend,
  shouldAutoSend,
} from './sendMode'

describe('sendMode（发送模式与消息构造）', () => {
  it('shouldAutoSend only in auto mode', () => {
    expect(shouldAutoSend('auto')).toBe(true)
    expect(shouldAutoSend('enter')).toBe(false)
  })

  it('canSendText rejects empty or whitespace text', () => {
    expect(canSendText('')).toBe(false)
    expect(canSendText('   ')).toBe(false)
    expect(canSendText('hi')).toBe(true)
  })

  it('auto send clears buffer so one segment sends once', () => {
    const first = planAutoSend('', '你好', true)
    expect(first).toEqual({ toSend: '你好', nextBuffer: '' })
    // 缓冲已清空；再来一个空段不发送 → 同一段只发一次（G3/F4）
    const second = planAutoSend(first.nextBuffer, '', true)
    expect(second).toEqual({ toSend: null, nextBuffer: '' })
  })

  it('failed send retains buffer', () => {
    // 通道不可用 → 不发送但保留文本（G3/F15）
    expect(planAutoSend('', '你好', false)).toEqual({ toSend: null, nextBuffer: '你好' })
    expect(planManualSend('你好', false)).toEqual({ toSend: null, nextBuffer: '你好' })
  })

  it('manual send sends whole buffer and clears; empty does not send', () => {
    expect(planManualSend('两段累加', true)).toEqual({ toSend: '两段累加', nextBuffer: '' })
    expect(planManualSend('', true)).toEqual({ toSend: null, nextBuffer: '' })
  })

  it('buildUserMessage shapes payload to the realtime contract', () => {
    const payload = buildUserMessage({
      messageId: 'm1',
      timestamp: '2026-01-01T00:00:00.000Z',
      senderId: 'client-1',
      receiverId: 'agent-1',
      subscription: 'sess-1',
      content: '你好',
    })
    expect(payload).toEqual({
      message_id: 'm1',
      message_type: 'user_message',
      timestamp: '2026-01-01T00:00:00.000Z',
      role: 'user',
      sender_id: 'client-1',
      receiver_id: 'agent-1',
      subscription: 'sess-1',
      data: { content: '你好' },
    })
  })

  it('buildUserMessage includes files in data only when provided', () => {
    const files = [
      { name: 'a.png', path: '/tmp/a.png', local_path: '/tmp/a.png', size: 3, type: 'image/png', sha256: 'abc' },
    ]
    const withFiles = buildUserMessage({
      messageId: 'm2',
      timestamp: '2026-01-01T00:00:00.000Z',
      senderId: 'c',
      receiverId: 'a',
      subscription: 's',
      content: '',
      files,
    })
    expect(withFiles.data).toEqual({ content: '', files })
    const emptyFiles = buildUserMessage({
      messageId: 'm3',
      timestamp: 't',
      senderId: 'c',
      receiverId: 'a',
      subscription: 's',
      content: 'hi',
      files: [],
    })
    expect(emptyFiles.data).toEqual({ content: 'hi' })
  })
})
