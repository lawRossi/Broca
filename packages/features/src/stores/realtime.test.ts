// Subscription refcounts, reconnect recovery and crew:<session_id> isolation.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, crewSubscription } from '@broca/protocol'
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
})
