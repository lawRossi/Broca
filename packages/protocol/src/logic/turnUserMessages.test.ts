/**
 * 回归测试：mid-turn 注入的用户消息必须出现在 turn card 的 userMessages 聚合里。
 *
 * Bug：non-blocking 模式下用户在 agent 执行途中继续输入，engine 会在 step 之间
 * 把新消息以相同 turn_id 广播给前端。Web 端逐条追加到 turn.userMessages 并堆叠
 * 展示；VS Code 端原来用 `if (!turn.userMessage)` 只保留第一条，导致 mid-turn
 * 消息在 turn card 里完全看不到（历史回填的 userMessages 也被 card 忽略）。
 *
 * 用 Node 内置测试运行器执行：
 * 由根 vitest 工作区执行：pnpm test:packages（用例名/断言体与迁移前一致）。
 */
import { expect, test } from 'vitest'

const assert = {
  equal: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toBe(expected),
  deepEqual: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toEqual(expected),
}

import {
  accumulateUserMessage,
  extractUserMessageText,
  getDisplayUserMessageEntries,
  getDisplayUserMessages,
  isAgentSourcedUserMessage,
  isProcessManagerUserMessage,
  type UserMessagesTurn,
} from './turnUserMessages.ts'

function makeTurn(): UserMessagesTurn {
  return { userMessage: null, userMessages: [], userFiles: null }
}

test('首条 user_message：写入 userMessages 并同步 userMessage（向后兼容）', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  assert.equal(accumulateUserMessage(turn, 'm1', { raw_input: 'Hello' }, seen), true)

  assert.deepEqual(turn.userMessages, ['Hello'])
  assert.equal(turn.userMessage, 'Hello')
})

test('mid-turn 注入的第二/三条消息必须按顺序追加（核心回归）', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  accumulateUserMessage(turn, 'm1', { raw_input: '第一条' }, seen)
  accumulateUserMessage(turn, 'm2', { raw_input: 'mid-turn 补充' }, seen)
  accumulateUserMessage(turn, 'm3', { raw_input: '再补充一条' }, seen)

  assert.deepEqual(turn.userMessages, ['第一条', 'mid-turn 补充', '再补充一条'])
  // userMessage 仍是第一条
  assert.equal(turn.userMessage, '第一条')
  // 展示层拿到全部三条
  assert.deepEqual(getDisplayUserMessages(turn), ['第一条', 'mid-turn 补充', '再补充一条'])
})

test('同一 message_id 的重复广播只追加一次（去重）', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  assert.equal(accumulateUserMessage(turn, 'm1', { raw_input: 'Hello' }, seen), true)
  assert.equal(accumulateUserMessage(turn, 'm1', { raw_input: 'Hello' }, seen), false)

  assert.deepEqual(turn.userMessages, ['Hello'])
})

test('tool_injected 的内部消息被过滤，不进入 TurnCard', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  const appended = accumulateUserMessage(turn, 'm1', { raw_input: '[image]', tool_injected: true }, seen)

  assert.equal(appended, false)
  assert.deepEqual(turn.userMessages, [])
  assert.equal(turn.userMessage, null)
  // 被过滤的消息也不应占用 seenIds（后续同 id 非注入消息仍可进入）
  assert.equal(seen.has('m1'), false)
})

test('用户附件跨多条消息累积', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  accumulateUserMessage(
    turn,
    'm1',
    { raw_input: 'a', files: [{ name: 'a.png', url: '', path: '', size: 1, type: 'image/png' }] },
    seen,
  )
  accumulateUserMessage(
    turn,
    'm2',
    { raw_input: 'b', files: [{ name: 'b.txt', url: '', path: '', size: 2, type: 'text/plain' }] },
    seen,
  )

  assert.equal(turn.userFiles?.length, 2)
  assert.equal(turn.userFiles?.[0].name, 'a.png')
  assert.equal(turn.userFiles?.[1].name, 'b.txt')
})

test('raw_input 缺失时从 JSON content 提取文本', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  accumulateUserMessage(turn, 'm1', { content: JSON.stringify({ content: '来自 content' }) }, seen)

  assert.deepEqual(turn.userMessages, ['来自 content'])
})

test('getDisplayUserMessages：userMessages 为空时回退到单条 userMessage', () => {
  const turn: UserMessagesTurn = { userMessage: 'Fallback', userMessages: [], userFiles: null }
  assert.deepEqual(getDisplayUserMessages(turn), ['Fallback'])
})

test('getDisplayUserMessages：没有任何消息时返回空数组', () => {
  assert.deepEqual(getDisplayUserMessages(makeTurn()), [])
})

test('extractUserMessageText：无 data / 空 content 返回 null', () => {
  assert.equal(extractUserMessageText(undefined), null)
  assert.equal(extractUserMessageText({}), null)
})

test('from_agent 标记随消息逐条累积，供 UI 区分真人/Agent 作者', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  accumulateUserMessage(turn, 'm1', { raw_input: '真人输入' }, seen)
  accumulateUserMessage(turn, 'm2', { raw_input: '[Request from scout]: ping', from_agent: true }, seen)

  assert.deepEqual(turn.userMessages, ['真人输入', '[Request from scout]: ping'])
  assert.deepEqual(turn.userMessageFromAgent, [false, true])
  assert.deepEqual(getDisplayUserMessageEntries(turn), [
    { text: '真人输入', fromAgent: false },
    { text: '[Request from scout]: ping', fromAgent: true },
  ])
})

test('getDisplayUserMessageEntries：缺少来源标记（旧后端/旧数据）默认按真人处理', () => {
  const turn: UserMessagesTurn = { userMessage: 'legacy', userMessages: ['legacy'], userFiles: null }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [{ text: 'legacy', fromAgent: false }])
})

test('getDisplayUserMessageEntries：单条 userMessage 回退同样带来源标记', () => {
  const turn: UserMessagesTurn = {
    userMessage: '仅一条',
    userMessages: [],
    userMessageFromAgent: [true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [{ text: '仅一条', fromAgent: true }])
})

test('isAgentSourcedUserMessage：只认显式 from_agent=true', () => {
  assert.equal(isAgentSourcedUserMessage(undefined), false)
  assert.equal(isAgentSourcedUserMessage({}), false)
  assert.equal(isAgentSourcedUserMessage({ from_agent: false }), false)
  assert.equal(isAgentSourcedUserMessage({ from_agent: true }), true)
})

test('raw_input 被广播成 JSON null 时回退到 content（不能渲染成字面量 "null"）', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  // communicate 通知 mid-turn 注入场景：后端曾经把 raw_input 序列化成 null
  accumulateUserMessage(
    turn,
    'm-notify',
    {
      raw_input: null,
      content: JSON.stringify({ role: 'user', content: '[Notify from Broca]: Task 2.2 done' }),
      from_agent: true,
    },
    seen,
  )

  assert.deepEqual(turn.userMessages, ['[Notify from Broca]: Task 2.2 done'])
  assert.deepEqual(turn.userMessageFromAgent, [true])
})

test('raw_input 为空串时同样回退到 content', () => {
  const turn = makeTurn()
  const seen = new Set<string>()

  accumulateUserMessage(turn, 'm-empty', { raw_input: '', content: JSON.stringify({ content: '来自 content' }) }, seen)

  assert.deepEqual(turn.userMessages, ['来自 content'])
})

// ---------------------------------------------------------------------------
// process_manager 完成通知的展示门控（Web / VS Code / TUI 同一规则）
// ---------------------------------------------------------------------------

const PROCESS_MANAGER_NOTIFY = '[Notify from process_manager]: [Background job finished] job_id: job-1\nexit_code: 0'

test('本轮已有真人输入时，process_manager 的完成通知不再展示', () => {
  const turn: UserMessagesTurn = {
    userMessage: '帮我跑一下构建',
    userMessages: ['帮我跑一下构建', PROCESS_MANAGER_NOTIFY],
    userMessageFromAgent: [false, true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessages(turn), ['帮我跑一下构建'])
  assert.deepEqual(getDisplayUserMessageEntries(turn), [{ text: '帮我跑一下构建', fromAgent: false }])
})

test('本轮已有 Agent 消息时，process_manager 的完成通知同样不展示', () => {
  const turn: UserMessagesTurn = {
    userMessage: '[Request from scout]: ping',
    userMessages: ['[Request from scout]: ping', PROCESS_MANAGER_NOTIFY],
    userMessageFromAgent: [true, true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [{ text: '[Request from scout]: ping', fromAgent: true }])
})

test('作者标记与文本在过滤后仍然对齐（不能错位）', () => {
  const turn: UserMessagesTurn = {
    userMessage: PROCESS_MANAGER_NOTIFY,
    userMessages: [PROCESS_MANAGER_NOTIFY, 'human hi', '[Request from scout]: ping'],
    userMessageFromAgent: [true, false, true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [
    { text: 'human hi', fromAgent: false },
    { text: '[Request from scout]: ping', fromAgent: true },
  ])
})

test('整轮只有 process_manager 通知时保留展示（卡片不能变成空白）', () => {
  const turn: UserMessagesTurn = {
    userMessage: PROCESS_MANAGER_NOTIFY,
    userMessages: [PROCESS_MANAGER_NOTIFY],
    userMessageFromAgent: [true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [{ text: PROCESS_MANAGER_NOTIFY, fromAgent: true }])
})

test('scheduler 提醒不受影响（只门控 process_manager）', () => {
  const turn: UserMessagesTurn = {
    userMessage: 'human hi',
    userMessages: ['human hi', '[Notify from scheduler]: Reminder: check CI'],
    userMessageFromAgent: [false, true],
    userFiles: null,
  }
  assert.deepEqual(getDisplayUserMessageEntries(turn), [
    { text: 'human hi', fromAgent: false },
    { text: '[Notify from scheduler]: Reminder: check CI', fromAgent: true },
  ])
})

test('isProcessManagerUserMessage：只认 process_manager 通知前缀', () => {
  assert.equal(isProcessManagerUserMessage(PROCESS_MANAGER_NOTIFY), true)
  assert.equal(isProcessManagerUserMessage(`  ${PROCESS_MANAGER_NOTIFY}`), true)
  assert.equal(isProcessManagerUserMessage('[Notify from scheduler]: x'), false)
  assert.equal(isProcessManagerUserMessage('[Notify from scout]: x'), false)
  assert.equal(isProcessManagerUserMessage('process_manager 说你好'), false)
})
