/**
 * 回归测试：明细模式下「撤销成功后页面不刷新」。
 *
 * Bug：撤销后 WebView 调用 loadHistory(skip=0) 重载消息。服务端
 * `/session/{id}/messages` 会过滤 `reverted=True`，被撤销的消息不再出现在响应里。
 * 旧实现没有在请求前清空列表，重载时又把「API 未返回的现有消息」当成请求期间新到的
 * live 消息保留（liveExtras），于是被撤销的消息一直留在列表里 —— 撤销成功但页面毫无变化。
 * 简洁模式不受影响（loadTurnHistory(reset=true) 直接清空重建）。
 *
 * 现在的约定（与 Web 端一致）：loadHistory(skip=0) 先清空 messages，
 * 服务端数据是唯一权威 base，只额外保留请求往返期间新到的消息。
 *
 * 用 Node 内置测试运行器执行：
 * 由根 vitest 工作区执行：pnpm test:packages（用例名/断言体与迁移前一致）。
 */
import { expect, test } from 'vitest'

const assert = {
  equal: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toBe(expected),
  deepEqual: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toEqual(expected),
}

import { applyHistoryPageWithLive, applyHistoryPrepend, applyHistoryReload } from './historyMerge.ts'

interface Msg {
  message_id: string
}

const m = (id: string): Msg => ({ message_id: id })

test('核心回归：请求前列表中的消息（已撤销、服务端不再返回）不得残留', () => {
  // 撤销前列表：m1, m2, m3 → 撤销后服务端只返回 m1。
  // loadHistory(skip=0) 已先清空列表，因此这里传入的 liveMessages 为空。
  const result = applyHistoryReload({
    apiMessages: [m('m1')],
    liveMessages: [],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['m1'],
  )
})

test('请求往返期间新到达的消息仍被保留（不被重载误删）', () => {
  const result = applyHistoryReload({
    apiMessages: [m('m1'), m('m2')],
    liveMessages: [m('m3')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['m1', 'm2', 'm3'],
  )
})

test('请求期间新到的消息若已被服务端返回，不重复追加', () => {
  const result = applyHistoryReload({
    apiMessages: [m('m1'), m('m2')],
    liveMessages: [m('m2')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['m1', 'm2'],
  )
})

test('API 消息顺序为权威（升序展示顺序不被 live 消息打乱）', () => {
  const result = applyHistoryReload({
    apiMessages: [m('m1'), m('m2'), m('m3')],
    liveMessages: [m('m4')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['m1', 'm2', 'm3', 'm4'],
  )
})

test('清空历史（服务端返回空且无 live 消息）后列表为空', () => {
  const result = applyHistoryReload({
    apiMessages: [],
    liveMessages: [],
  })

  assert.deepEqual(result, [])
})

// ===== 模式切换补拉第一页（精简 → 明细）=====
//
// Bug：精简模式下 `messages` 只累积了实时 socket 消息（流式 chunk），历史从未拉过。
// 旧逻辑以「列表非空」为由跳过加载，切到明细后只剩几条流式消息，且 hasMoreHistory
// 仍是初始的 false（顶部显示「没有更多历史消息了」）。

interface TimedMsg {
  message_id: string
  timestamp: string
}

const t = (id: string, iso: string): TimedMsg => ({ message_id: id, timestamp: iso })

test('模式切换：第一页在后、还没落库的实时消息保留在末尾', () => {
  const result = applyHistoryPageWithLive({
    apiMessages: [t('h1', '2026-01-01T00:00:01.000Z'), t('h2', '2026-01-01T00:00:02.000Z')],
    liveMessages: [t('h1', '2026-01-01T00:00:01.000Z'), t('live', '2026-01-01T00:00:03.000Z')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['h1', 'h2', 'live'],
  )
})

test('模式切换：早于第一页的实时消息不插到末尾（交给 Load more 分页取回）', () => {
  const result = applyHistoryPageWithLive({
    apiMessages: [t('h10', '2026-01-01T01:00:00.000Z'), t('h11', '2026-01-01T01:00:01.000Z')],
    liveMessages: [t('old', '2026-01-01T00:00:00.000Z'), t('new', '2026-01-01T01:00:02.000Z')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['h10', 'h11', 'new'],
  )
})

test('模式切换：服务端还没有任何消息时保留全部实时消息', () => {
  const live = [t('a', '2026-01-01T00:00:00.000Z'), t('b', '2026-01-01T00:00:01.000Z')]
  const result = applyHistoryPageWithLive({ apiMessages: [], liveMessages: live })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['a', 'b'],
  )
})

test('模式切换：时间戳缺失时保守保留实时消息', () => {
  const result = applyHistoryPageWithLive({
    apiMessages: [{ message_id: 'h1' }, { message_id: 'h2' }],
    liveMessages: [{ message_id: 'streaming' }],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['h1', 'h2', 'streaming'],
  )
})

test('翻页：更早的一页插到前面，并去掉与新消息到达后漂移重叠的行', () => {
  const result = applyHistoryPrepend({
    apiMessages: [m('m2'), m('m3')],
    existing: [m('m3'), m('m4')],
  })

  assert.deepEqual(
    result.map((x) => x.message_id),
    ['m2', 'm3', 'm4'],
  )
})

test('翻页：列表为空时直接使用这一页', () => {
  assert.deepEqual(
    applyHistoryPrepend({ apiMessages: [m('m1')], existing: [] }).map((x) => x.message_id),
    ['m1'],
  )
})
