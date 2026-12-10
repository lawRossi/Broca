/**
 * 设置面板的自动保存内核（Web / VS Code 共用）。
 *
 * 设计目标（每一条都对应一个曾经踩过或容易踩的坑）：
 *
 * 1. **编辑停止才落盘**：输入过程中每个 keystroke 都发请求会产生大量无意义写入，
 *    还会把「半截输入」（例如路径只敲了一半）落盘。默认防抖 800ms。
 * 2. **校验先拦**：面板的 `validate()` 返回非 null 时请求根本不发（未完成的 JSON、
 *    非法 log_level 等），并把原因挂到 `blocked` 上由面板内联展示 —— 自动保存不该
 *    每 800ms 弹一次 toast。
 * 3. **串行**：上一次还在飞的时候不叠加请求，只记 `pendingAgain`，等它回来若仍脏
 *    再跑一次（否则「保存期间的新编辑」会被漏掉，用户以为存了）。
 * 4. **离开前 flush**：切 tab / 离开设置屏 / 组件卸载时立即跑一次（跳过防抖但仍过
 *    校验），否则「改完立刻切走」就丢改动。
 * 5. **状态可观测**：`status` / `lastSavedAt` / `error` 给面板渲染
 *    「编辑中 / 保存中 / 已保存 HH:mm:ss / 保存失败：原因」。
 *
 * 失败语义：`persist()` reject 时基线**不**推进（由面板负责），面板保持 dirty，
 * 下一次编辑会自动重试 —— 这是「失败不伪装成功」的实现点。
 */
import { computed, getCurrentInstance, inject, onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'

/** 离开设置屏时统一 flush 的注入键（`SettingsPanels` 提供）。 */
export const SETTINGS_AUTOSAVE_FLUSH_KEY = 'broca-settings-autosave-flush'

export interface AutosaveFlushRegistry {
  register(flush: () => void): void
  unregister(flush: () => void): void
}

export type AutoSaveStatus = 'idle' | 'editing' | 'saving' | 'saved' | 'error'

export interface UseAutoSaveOptions {
  /** 面板是否处于「有未保存修改」状态（面板自己的 `dirty` computed）。 */
  dirty: () => boolean
  /**
   * 内容快照（字符串）。
   *
   * 光看 `dirty` 的布尔翻转是不够的：dirty 从 false 变 true 之后，用户继续输入时它
   * 一直是 true，防抖计时不会被重置 —— 于是变成「第一次编辑后 800ms 落盘」，把用户
   * 敲到一半的内容写下去。快照每次编辑都会变，用它做 watch 源才是「最后一次编辑后
   * 800ms」；失败后继续编辑也能重新触发（dirty 一直是 true 时同样能补一次）。
   */
  snapshot?: () => unknown
  /** 保存前的本地校验：返回非 null 即拦截，不发请求。 */
  validate?: () => string | null
  /** 真正落盘（emit / 宿主回调）。reject = 失败。 */
  persist: () => Promise<void>
  /** 防抖窗口（ms）。 */
  delay?: number
  /** 关闭自动保存（例如面板未挂载到真实宿主时）。 */
  enabled?: () => boolean
}

export interface AutoSaveController {
  readonly status: Ref<AutoSaveStatus>
  readonly lastSavedAt: Ref<Date | null>
  /** 最近一次保存失败的原因（`status === 'error'` 时有值）。 */
  readonly error: Ref<string | null>
  /** 校验拦截原因（不是保存失败：请求压根没发）。 */
  readonly blocked: Ref<string | null>
  readonly saving: Ref<boolean>
  /** 立即保存（跳过防抖，仍过校验）；返回是否真的发了请求。 */
  flush: () => Promise<boolean>
  /** 取消待执行的自动保存（例如用户点了「重置」）。 */
  cancel: () => void
}

const DEFAULT_DELAY = 800

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? '')
  return text || '未知错误'
}

export function useAutoSave(options: UseAutoSaveOptions): AutoSaveController {
  const delay = options.delay ?? DEFAULT_DELAY
  const status = ref<AutoSaveStatus>('idle')
  const lastSavedAt = ref<Date | null>(null)
  const error = ref<string | null>(null)
  const blocked = ref<string | null>(null)
  const saving = computed(() => status.value === 'saving')

  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let pendingAgain = false

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function enabled(): boolean {
    return options.enabled ? options.enabled() : true
  }

  async function run(): Promise<boolean> {
    clearTimer()
    if (!enabled() || !options.dirty()) {
      // 已经不脏（比如用户又改回原值）：没有请求要发。
      status.value = 'idle'
      blocked.value = null
      return false
    }
    const problem = options.validate?.() ?? null
    if (problem !== null) {
      blocked.value = problem
      status.value = 'editing'
      return false
    }
    blocked.value = null
    if (inFlight) {
      // 串行：等在飞的那次回来后补跑（见 finally）。
      pendingAgain = true
      return false
    }
    inFlight = true
    status.value = 'saving'
    try {
      await options.persist()
      error.value = null
      lastSavedAt.value = new Date()
      status.value = 'saved'
      return true
    } catch (failure) {
      error.value = errorMessage(failure)
      status.value = 'error'
      return true
    } finally {
      inFlight = false
      if (pendingAgain) {
        pendingAgain = false
        void run()
      }
    }
  }

  function schedule(): void {
    clearTimer()
    status.value = 'editing'
    timer = setTimeout(() => {
      timer = null
      void run()
    }, delay)
  }

  /** watch 源：不脏时是 `null`（不排期），脏时是内容快照（每次编辑都变 → 重置防抖）。 */
  const watchKey = (): unknown => (options.dirty() ? (options.snapshot ? options.snapshot() : true) : null)

  watch(watchKey, (key) => {
    if (key === null) {
      clearTimer()
      if (status.value === 'editing') status.value = 'idle'
      return
    }
    if (!enabled()) return
    schedule()
  })

  watch(
    () => options.validate?.() ?? null,
    (problem) => {
      // 校验原因随编辑实时更新，用户改对的那一刻红字就该消失。
      blocked.value = problem
      // 之前被校验拦住的那次编辑：现在合法了，重新排一次自动保存
      // （`dirty` 一直是 true，不会再有 dirty 翻转来触发）。
      if (problem === null && options.dirty() && enabled()) schedule()
    },
  )

  async function flush(): Promise<boolean> {
    return await run()
  }

  function cancel(): void {
    clearTimer()
    pendingAgain = false
  }

  const registry = inject<AutosaveFlushRegistry | null>(SETTINGS_AUTOSAVE_FLUSH_KEY, null)
  const flushNow = (): void => {
    void flush()
  }
  if (registry && getCurrentInstance()) {
    registry.register(flushNow)
    onBeforeUnmount(() => registry.unregister(flushNow))
  } else if (getCurrentInstance()) {
    onBeforeUnmount(flushNow)
  }

  return { status, lastSavedAt, error, blocked, saving, flush, cancel }
}
