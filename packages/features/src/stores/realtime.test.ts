// Subscription refcounts, reconnect recovery and crew:<session_id> isolation.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, crewSubscription, crewEvent, messageEvent } from '@broca/protocol'
import { createRealtimeSlice } from './realtimeSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

describe('realtime slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('refcounts identical subscriptions and unsubscribes only at zero', async () => {
    const subscribe = vi.spyOn(ctx.realtime, 'subscribe')
    const realtime = createRealtimeSlice()
    const first = await realtime.subscribe('session-1')
    const second = await realtime.subscribe('session-1')
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(realtime.subscriptionCounts.value).toEqual({ 'session-1': 2 })
    await first.unsubscribe()
    expect(realtime.subscriptionCounts.value).toEqual({ 'session-1': 1 })
    await second.unsubscribe()
    expect(realtime.subscriptionCounts.value).toEqual({})
  })

  it('crew subscription is isolated from the chat session channel', async () => {
    const subscribe = vi.spyOn(ctx.realtime, 'subscribe')
    const realtime = createRealtimeSlice()
    const handle = await realtime.subscribeCrew('session-1')
    const channels = subscribe.mock.calls.map(([name]) => name)
    expect(channels).toEqual([crewSubscription('session-1')])
    expect(channels).not.toContain('session-1')
    await handle.unsubscribe()
  })

  it('re-subscribes active channels after a reconnect', async () => {
    const subscribe = vi.spyOn(ctx.realtime, 'subscribe')
    const realtime = createRealtimeSlice()
    const handle = await realtime.subscribe('session-1')
    expect(subscribe).toHaveBeenCalledTimes(1)
    ctx.emitEvent('connect', { connected: true })
    expect(subscribe).toHaveBeenCalledTimes(2)
    await handle.unsubscribe()
  })

  // 回归：会话订阅串经 `subscriptionChannel()` 映射后**就是**通用 `message` 频道，
  // 所以 `subscribe(sessionId)` 只能 join、不能再挂一条投递回调，否则每条入站
  // Message 会被处理两遍（turn 卡片的步骤计数器直接翻倍）。
  //
  // 必须在这一层断言，不能靠 turn 卡片的步骤数：`totalSteps` 自己也有 `step_id`
  // 幂等守卫，重复投递会被它吞掉，计数器测试因此对根因失明。
  it('一条线上消息只投递给通用总线一次（会话订阅不得成为第二条投递路径）', async () => {
    const realtime = createRealtimeSlice()
    // 模拟 `chat.bindTransport()`：常驻的通用总线监听。
    const delivered: unknown[] = []
    realtime.on(messageEvent.name, (payload) => delivered.push(payload))

    await realtime.subscribe('session-1')
    ctx.emitEvent(messageEvent.name, { message_id: 'm-1', message_type: 'step_start' })
    expect(delivered).toHaveLength(1)

    // 重连恢复重新 join 之后仍然只能投递一次。
    ctx.emitEvent('connect', { connected: true })
    ctx.emitEvent(messageEvent.name, { message_id: 'm-2', message_type: 'step_start' })
    expect(delivered).toHaveLength(2)
  })

  it('编排频道仍由订阅回调投递（与通用总线不同名，不能一起砍掉）', async () => {
    const realtime = createRealtimeSlice()
    const crew: unknown[] = []
    realtime.on(crewEvent.name, (payload) => crew.push(payload))

    const handle = await realtime.subscribeCrew('session-1')
    ctx.emitEvent(crewEvent.name, { crew_event: 'execution_updated' })
    expect(crew).toHaveLength(1)
    await handle.unsubscribe()
  })
})
