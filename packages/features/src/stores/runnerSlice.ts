// Runner status / lifecycle slice.
import { computed, ref, watch } from 'vue'
import type { Ref } from 'vue'
import type { RunnerInfo } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'

export interface RunnerSlice {
  runnerInfo: Ref<RunnerInfo | null>
  runnerLoading: Ref<boolean>
  restartingRunner: Ref<boolean>
  stoppingRunner: Ref<boolean>
  runnerAlive: Ref<boolean>
  showRedoButton: Ref<boolean>
  redoReceiverId: Ref<string | undefined>
  isAgentOrchestration: Ref<boolean>
  sessionId(): string
  fetchRunnerStatus(): Promise<void>
  restartRunner(): Promise<void>
  stopRunner(): Promise<void>
  startRunnerPolling(): void
  stopRunnerPolling(): void
  markUndo(): void
  markRedo(): void
  clearRedo(): void
  reset(): void
}

export function createRunnerSlice(getSessionId: () => string): RunnerSlice {
  const ctx = useCtx()
  const runnerInfo = ref<RunnerInfo | null>(null)
  const runnerLoading = ref(false)
  const restartingRunner = ref(false)
  const stoppingRunner = ref(false)
  const showRedoButton = ref(false)
  const redoReceiverId = ref<string | undefined>()
  const isAgentOrchestration = ref(false)
  const runnerAlive = computed(() => runnerInfo.value?.status === 'alive')
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  watch(
    () => runnerInfo.value?.status,
    (next, previous) => {
      if (previous === 'alive' && next !== 'alive' && next != null) {
        showRedoButton.value = false
        redoReceiverId.value = undefined
      }
    },
  )

  async function fetchRunnerStatus(): Promise<void> {
    const id = getSessionId()
    if (!id) return
    try {
      runnerLoading.value = true
      runnerInfo.value = await ctx.apiClient.call('getRunnerStatus', { session_id: id })
    } catch (error) {
      ctx.feedback.warn(errorText(error, '获取Runner状态失败'))
    } finally {
      runnerLoading.value = false
    }
  }

  async function restartRunner(): Promise<void> {
    const id = getSessionId()
    if (!id) return
    try {
      restartingRunner.value = true
      await ctx.apiClient.call('restartRunner', { session_id: id })
      for (let i = 0; i < 15; i += 1) {
        await fetchRunnerStatus()
        if (runnerAlive.value) break
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    } catch (error) {
      ctx.feedback.error(`重启失败: ${errorText(error)}`)
    } finally {
      restartingRunner.value = false
    }
  }

  async function stopRunner(): Promise<void> {
    const id = getSessionId()
    if (!id) return
    try {
      stoppingRunner.value = true
      await ctx.apiClient.call('stopRunner', { session_id: id })
      let confirmed = false
      for (let i = 0; i < 10; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await fetchRunnerStatus()
        const status = runnerInfo.value?.status
        if (status === 'dead' || status === 'none' || !runnerInfo.value) {
          confirmed = true
          break
        }
      }
      if (confirmed) {
        runnerInfo.value = { ...(runnerInfo.value ?? ({ status: 'dead' } as RunnerInfo)), status: 'dead' }
        showRedoButton.value = false
        redoReceiverId.value = undefined
      } else {
        ctx.feedback.warn('进程停止超时，请检查后端日志')
        await fetchRunnerStatus()
      }
    } catch (error) {
      ctx.feedback.error(`停止失败: ${errorText(error)}`)
    } finally {
      stoppingRunner.value = false
    }
  }

  function stopRunnerPolling(): void {
    if (pollTimer) clearTimeout(pollTimer)
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  function startRunnerPolling(): void {
    stopRunnerPolling()
    const poll = (): void => {
      pollTimer = null
      void fetchRunnerStatus().then(() => {
        const status = runnerInfo.value?.status
        const delay = status === 'starting' || status === 'none' ? 1500 : 10000
        pollTimer = setTimeout(poll, delay)
      })
    }
    pollTimer = setTimeout(poll, 500)
  }

  function reset(): void {
    stopRunnerPolling()
    runnerInfo.value = null
    showRedoButton.value = false
    redoReceiverId.value = undefined
  }

  return {
    runnerInfo,
    runnerLoading,
    restartingRunner,
    stoppingRunner,
    runnerAlive,
    showRedoButton,
    redoReceiverId,
    isAgentOrchestration,
    sessionId: getSessionId,
    fetchRunnerStatus,
    restartRunner,
    stopRunner,
    startRunnerPolling,
    stopRunnerPolling,
    markUndo() {
      showRedoButton.value = true
      redoReceiverId.value = ctx.storage.get<string>('last_agent_id') || undefined
    },
    markRedo() {
      showRedoButton.value = false
      redoReceiverId.value = undefined
    },
    clearRedo() {
      showRedoButton.value = false
      redoReceiverId.value = undefined
    },
    reset,
  }
}
