// R3.4 coverage backfill — runner lifecycle slice (0→ lifecycle paths).
// restart/stop are polling loops with real setTimeout waits, so everything runs on fake timers.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createRunnerSlice } from './runnerSlice.ts'
import { createTestPlatform } from './testPlatform.ts'

function setup(sessionId = 's-1') {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  const runner = createRunnerSlice(() => sessionId)
  return { ctx, runner }
}

const alive = { status: 'alive', pid: 42 } as never
const dead = { status: 'dead' } as never

describe('runner slice', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('fetchRunnerStatus is a no-op without a session and warns on failure', async () => {
    const { ctx, runner } = setup('')
    const call = vi.spyOn(ctx.apiClient, 'call')
    await runner.fetchRunnerStatus()
    expect(call).not.toHaveBeenCalled()

    const withSession = setup('s-1')
    const warn = vi.spyOn(withSession.ctx.feedback, 'warn')
    vi.spyOn(withSession.ctx.apiClient, 'call').mockRejectedValueOnce(new Error('no runner') as never)
    await withSession.runner.fetchRunnerStatus()
    expect(warn).toHaveBeenCalledWith('no runner')
    expect(withSession.runner.runnerLoading.value).toBe(false)
    expect(withSession.runner.runnerAlive.value).toBe(false)
  })

  it('fetchRunnerStatus stores the payload and derives runnerAlive', async () => {
    const { ctx, runner } = setup()
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(alive)
    await runner.fetchRunnerStatus()
    expect(runner.runnerInfo.value).toMatchObject({ status: 'alive', pid: 42 })
    expect(runner.runnerAlive.value).toBe(true)
  })

  it('restartRunner returns after the first alive poll', async () => {
    const { ctx, runner } = setup()
    const call = vi
      .spyOn(ctx.apiClient, 'call')
      .mockResolvedValueOnce({} as never) // restartRunner
      .mockResolvedValue(alive) // status polls

    await runner.restartRunner()

    expect(call.mock.calls[0]).toEqual(['restartRunner', { session_id: 's-1' }])
    expect(call.mock.calls.filter(([op]) => op === 'getRunnerStatus')).toHaveLength(1)
    expect(runner.restartingRunner.value).toBe(false)
    expect(runner.runnerAlive.value).toBe(true)
  })

  it('restartRunner keeps polling (2s apart) until the runner answers', async () => {
    const { ctx, runner } = setup()
    let statusCalls = 0
    vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op === 'restartRunner') return {}
      statusCalls += 1
      return statusCalls >= 3 ? alive : dead
    }) as never)

    const pending = runner.restartRunner()
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(2000)
    await pending
    expect(statusCalls).toBe(3)
    expect(runner.runnerAlive.value).toBe(true)
    expect(runner.restartingRunner.value).toBe(false)
  })

  it('restartRunner gives up after 15 attempts and reports nothing fatal', async () => {
    const { ctx, runner } = setup()
    let statusCalls = 0
    vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op === 'restartRunner') return {}
      statusCalls += 1
      return dead
    }) as never)

    const pending = runner.restartRunner()
    for (let i = 0; i < 15; i += 1) await vi.advanceTimersByTimeAsync(2000)
    await pending
    expect(statusCalls).toBe(15)
    expect(runner.runnerAlive.value).toBe(false)
    expect(runner.restartingRunner.value).toBe(false)
  })

  it('restartRunner surfaces a hard failure as an error toast', async () => {
    const { ctx, runner } = setup()
    const error = vi.spyOn(ctx.feedback, 'error')
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('spawn failed') as never)
    await runner.restartRunner()
    expect(error).toHaveBeenCalledWith('重启失败: spawn failed')
    expect(runner.restartingRunner.value).toBe(false)
  })

  it('restart/stop are skipped when there is no session', async () => {
    const { ctx, runner } = setup('')
    const call = vi.spyOn(ctx.apiClient, 'call')
    await runner.restartRunner()
    await runner.stopRunner()
    expect(call).not.toHaveBeenCalled()
  })

  it('stopRunner confirms the death and clears the redo affordance', async () => {
    const { ctx, runner } = setup()
    const call = vi
      .spyOn(ctx.apiClient, 'call')
      .mockResolvedValueOnce({} as never)
      .mockResolvedValue(dead)
    runner.showRedoButton.value = true
    runner.redoReceiverId.value = 'a-1'

    const pending = runner.stopRunner()
    await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(call.mock.calls[0]).toEqual(['stopRunner', { session_id: 's-1' }])
    expect(runner.runnerInfo.value).toMatchObject({ status: 'dead' })
    expect(runner.showRedoButton.value).toBe(false)
    expect(runner.redoReceiverId.value).toBeUndefined()
    expect(runner.stoppingRunner.value).toBe(false)
  })

  it('stopRunner treats a null payload as confirmed and "none" likewise', async () => {
    const { ctx, runner } = setup()
    vi.spyOn(ctx.apiClient, 'call')
      .mockResolvedValueOnce({} as never)
      .mockResolvedValue({ status: 'none' } as never)
    const pending = runner.stopRunner()
    await vi.advanceTimersByTimeAsync(1000)
    await pending
    expect(runner.runnerInfo.value).toMatchObject({ status: 'dead' })
  })

  it('stopRunner warns after 10 unanswered polls, then refreshes once more', async () => {
    const { ctx, runner } = setup()
    const warn = vi.spyOn(ctx.feedback, 'warn')
    let restored = false
    let statusCalls = 0
    vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op === 'stopRunner') return {}
      statusCalls += 1
      // the first 10 polls still report alive, the final one reports dead
      if (statusCalls > 10 && !restored) {
        restored = true
        return dead
      }
      return alive
    }) as never)

    const pending = runner.stopRunner()
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(warn).toHaveBeenCalledWith('进程停止超时，请检查后端日志')
    expect(statusCalls).toBe(11)
    expect(runner.runnerInfo.value).toMatchObject({ status: 'dead' })
    expect(runner.stoppingRunner.value).toBe(false)
  })

  it('stopRunner reports a hard failure', async () => {
    const { ctx, runner } = setup()
    const error = vi.spyOn(ctx.feedback, 'error')
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('busy') as never)
    await runner.stopRunner()
    expect(error).toHaveBeenCalledWith('停止失败: busy')
    expect(runner.stoppingRunner.value).toBe(false)
  })

  it('polling uses a 1.5s cadence while starting and 10s once healthy', async () => {
    const { ctx, runner } = setup()
    let status = 'starting'
    let calls = 0
    vi.spyOn(ctx.apiClient, 'call').mockImplementation((async () => {
      calls += 1
      return { status }
    }) as never)

    runner.startRunnerPolling()
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toBe(1)

    await vi.advanceTimersByTimeAsync(1500)
    expect(calls).toBe(2)

    status = 'alive'
    await vi.advanceTimersByTimeAsync(1500)
    expect(calls).toBe(3)
    await vi.advanceTimersByTimeAsync(9999)
    expect(calls).toBe(3)
    await vi.advanceTimersByTimeAsync(2)
    expect(calls).toBe(4)

    runner.stopRunnerPolling()
    await vi.advanceTimersByTimeAsync(60000)
    expect(calls).toBe(4)
  })

  it('startRunnerPolling replaces an existing timer instead of stacking them', async () => {
    const { ctx, runner } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({ status: 'none' } as never)
    runner.startRunnerPolling()
    runner.startRunnerPolling()
    await vi.advanceTimersByTimeAsync(500)
    expect(call).toHaveBeenCalledTimes(1)
    runner.stopRunnerPolling()
  })

  it('markUndo/markRedo/clearRedo toggle the redo affordance with the stored agent id', async () => {
    const { ctx, runner } = setup()
    ctx.storage.set('last_agent_id', 'a-7')

    runner.markUndo()
    expect(runner.showRedoButton.value).toBe(true)
    expect(runner.redoReceiverId.value).toBe('a-7')

    runner.markRedo()
    expect(runner.showRedoButton.value).toBe(false)
    expect(runner.redoReceiverId.value).toBeUndefined()

    runner.showRedoButton.value = true
    runner.clearRedo()
    expect(runner.showRedoButton.value).toBe(false)
    expect(runner.redoReceiverId.value).toBeUndefined()

    ctx.storage.remove('last_agent_id')
    runner.markUndo()
    expect(runner.redoReceiverId.value).toBeUndefined()
  })

  it('a dying runner clears the redo affordance through the status watcher', async () => {
    const { ctx, runner } = setup()
    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(alive)
    await runner.fetchRunnerStatus()
    runner.markUndo()
    expect(runner.showRedoButton.value).toBe(true)

    vi.spyOn(ctx.apiClient, 'call').mockResolvedValueOnce(dead)
    await runner.fetchRunnerStatus()
    await Promise.resolve()
    expect(runner.showRedoButton.value).toBe(false)
    expect(runner.redoReceiverId.value).toBeUndefined()
  })

  it('reset clears state and stops polling', async () => {
    const { ctx, runner } = setup()
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue(alive)
    runner.startRunnerPolling()
    await vi.advanceTimersByTimeAsync(500)
    expect(call).toHaveBeenCalled()

    runner.markUndo()
    runner.reset()
    expect(runner.runnerInfo.value).toBeNull()
    expect(runner.showRedoButton.value).toBe(false)
    expect(runner.redoReceiverId.value).toBeUndefined()

    const callsAfterReset = call.mock.calls.length
    await vi.advanceTimersByTimeAsync(60000)
    expect(call.mock.calls.length).toBe(callsAfterReset)
  })
})
