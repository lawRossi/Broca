/** C02: turn card non-blocking / terminal-state interaction (pure-logic half). */
import { expect, test } from 'vitest'
import { getDisplayUserMessages } from './turnUserMessages.ts'
import { canUpdateTurnRunningStatus } from './turnStatus.ts'

test('1 user message: display list has exactly one row', () => {
  expect(getDisplayUserMessages({ userMessage: 'Hello', userMessages: ['Hello'] })).toEqual(['Hello'])
})

test('3 user messages: display list preserves all rows in order', () => {
  expect(getDisplayUserMessages({ userMessage: 'Msg 1', userMessages: ['Msg 1', 'Msg 2', 'Msg 3'] })).toEqual([
    'Msg 1',
    'Msg 2',
    'Msg 3',
  ])
})

test('no user messages but has files: display list stays empty', () => {
  expect(
    getDisplayUserMessages({
      userMessage: null,
      userMessages: [],
      userFiles: [{ name: 'test.png', url: 'http://x', path: '/x', size: 100, type: 'image/png' }],
    }),
  ).toEqual([])
})

test('displayUserMessages falls back to userMessage when userMessages is empty', () => {
  expect(getDisplayUserMessages({ userMessage: 'Fallback message', userMessages: [] })).toEqual(['Fallback message'])
})

test('terminal turn rejects late running-status updates even if status says error', () => {
  expect(canUpdateTurnRunningStatus({ isActive: false, status: 'completed' })).toBe(false)
  expect(canUpdateTurnRunningStatus({ isActive: true, status: 'error' })).toBe(true)
})
