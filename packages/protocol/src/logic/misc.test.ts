import { expect, test } from 'vitest'
import { parseUnifiedDiff, summarizeTurn } from './index.ts'
import type { Message } from '../types/index.ts'

function message(message_type: Message['message_type'], data: Record<string, unknown>): Message {
  return { message_id: 'm', message_type, role: 'system', timestamp: '2025-01-01', data }
}

test('summarizeTurn collects user messages, final response and tool stats', () => {
  const summary = summarizeTurn([
    message('user_message', { raw_input: 'hi' }),
    message('tool_call', { tool_name: 'bash' }),
    message('agent_response', { content: 'done' }),
  ])
  expect(summary).toEqual({
    userMessages: ['hi'],
    finalResponse: 'done',
    toolCallStats: [{ tool_name: 'bash', count: 1 }],
  })
})

test('parseUnifiedDiff counts added/deleted lines without guessing modified lines', () => {
  expect(parseUnifiedDiff('--- a\n+++ b\n+one\n-two\n context')).toEqual({ added: 1, deleted: 1 })
})
