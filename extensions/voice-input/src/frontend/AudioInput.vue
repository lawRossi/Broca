<script setup lang="ts">
/**
 * `AudioInput` — 语音输入组件（麦克风按钮 + 实时转写状态条 + 错误提示）。
 *
 * 由 `@broca/ext-voice-input` 通过 `ctx.contributions.component('AudioInput', …)` 注册，
 * 核心 `ChatInput` 只负责挂载点与「把 `text` 追加进输入框」。
 *
 * 契约（`docs/extensions-development.md` §3「组件 token 挂载点」同款）：
 * - props：`disabled`（输入框禁用 / busy）、`runnerAlive`（进程是否在跑）
 * - emits：`text`（final / 已提交的残句，父组件追加）、`recording`（录音状态，父组件用于
 *   「发送前先落残句」）
 * - expose：`commitAndStop()`（先把残句 emit 出去，再释放采集）、`stop()`（**只**释放采集）
 *
 * 三条不可回退的 UX：
 * 1. `voice-button` **始终渲染**；不可用时 `disabled` + `title` 说明原因（不静默消失）；
 * 2. 识别出错 → `voice-status` 出现 `role="alert"` 文案 + ✕ 关闭；
 * 3. 卸载 / token 被撤销 → `stop()` 恰好调用一次，之后不再 emit（否则麦克风常亮）。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { UiButton } from '@broca/ui'
import type { AsrAdapter, AsrAdapterEvent } from '@broca/features'
import { resolveAdapter } from './adapter.ts'
import { getAudioInputRuntime } from './runtime.ts'

const props = withDefaults(
  defineProps<{
    /** 输入框禁用 / 忙碌（父组件传 `isInputDisabled || busy`）。 */
    disabled?: boolean
    /** 进程是否在运行（false 时麦克风不可点，理由写进 title）。 */
    runnerAlive?: boolean
  }>(),
  { disabled: false, runnerAlive: true },
)

const emit = defineEmits<{
  /** final（或已提交的残句）文本片段，父组件负责追加到输入框。 */
  text: [chunk: string]
  /** 录音状态变化（父组件用于「发送前先落残句」）。 */
  recording: [recording: boolean]
}>()

/** 适配器在 setup 阶段就定下来（纯函数解析，不建连）：避免首帧渲染成「不支持」再跳变。 */
const adapter: AsrAdapter = resolveAdapter(getAudioInputRuntime().platform)
const isRecording = ref(false)
const partialText = ref('')
const errorText = ref('')
/** 宿主侧音频采集能力（`voiceInputSupported`）：null = 未知（保持可点）。 */
const hostSupported = ref<boolean | null>(null)

let detach: (() => void) | undefined
/** 组件已卸载：之后不再 emit（麦克风已在 `stop()` 里释放）。 */
let disposed = false
/** 采集是否已开始且尚未释放 —— 幂等 `stop()` 的唯一判据。 */
let captureActive = false
/** `adapter.start()` 正在 await（麦克风权限弹窗期间）：挡住重复点击。 */
let starting = false

onMounted(() => {
  detach = adapter.onEvent(onAdapterEvent)
})

onUnmounted(() => {
  disposed = true
  // 卸载必须释放采集：否则浏览器麦克风常亮、ASR WebSocket 悬挂。
  void stop()
  /**
   * **订阅只在卸载时注销。**
   *
   * `adapter.onEvent()` 返回的 detach 是「永久退订」：Web 适配器里 `handler` 只在订阅时
   * 赋值一次，detach 后置 null，之后 `forward()` 全部静默丢弃。曾经把它写在 `stop()` 里，
   * 结果是「停一次录音 → 第二次点麦克风能进录音态但永远不出字」（服务端事件没人接）。
   * 所以：`stop()` 只释放采集，退订是组件生命周期的事。
   */
  detach?.()
  detach = undefined
})

// ==================== 事件 ====================

function onAdapterEvent(event: AsrAdapterEvent): void {
  if (disposed) return
  switch (event.type) {
    case 'partial':
      // 只做预览，不写输入框（final 会覆盖它）。
      partialText.value = event.text ?? ''
      break
    case 'final':
      partialText.value = ''
      appendText(event.text ?? '')
      break
    case 'error':
      errorText.value = event.error || event.text || '语音识别错误'
      // 链路已断（WS 掉线 / 服务端报错）：连同采集一起释放。否则麦克风指示灯常亮，
      // 而且下一次点击会被适配器的 `started` 判据挡住（拿不到新连接）。
      void stop()
      break
    case 'voiceInputStopped':
      // 宿主主动停止采集（VS Code）：把残余 partial 落到输入框。
      setRecording(false)
      flushPartial()
      break
    case 'voiceInputSupported':
      hostSupported.value = event.supported ?? null
      if (event.error) errorText.value = event.error
      break
    case 'status':
    default:
      // loading → ready 无需 UI 反馈。
      break
  }
}

function appendText(chunk: string): void {
  if (!chunk || disposed) return
  emit('text', chunk)
}

function flushPartial(): void {
  if (!partialText.value) return
  const chunk = partialText.value
  partialText.value = ''
  appendText(chunk)
}

function setRecording(value: boolean): void {
  if (isRecording.value === value) return
  isRecording.value = value
  emit('recording', value)
}

// ==================== 交互 ====================

async function toggle(): Promise<void> {
  if (isRecording.value) {
    // 残余 partial 落盘后再停（对齐迁移前的 `stopVoiceRecording(true)`）。
    flushPartial()
    await stop()
    return
  }

  errorText.value = ''
  if (!adapter.supported || hostSupported.value === false) {
    errorText.value =
      hostSupported.value === false ? '当前环境不支持语音输入（未检测到可用音频采集）' : 'Voice input is not supported.'
    return
  }

  // 权限弹窗期间重复点击：只允许一次 start（否则会开两条采集 / 两条 WS）。
  if (starting) return
  starting = true
  try {
    await adapter.start()
    captureActive = true
    if (disposed) {
      // 卸载发生在 await 期间（等待权限弹窗）：刚打开的采集要立刻还回去。
      await stop()
      return
    }
    setRecording(true)
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
    setRecording(false)
  } finally {
    starting = false
  }
}

/**
 * 只释放采集（父组件在卸载 / token 被撤销 / 发送后调用）；不可重复释放。
 *
 * **不注销 `adapter.onEvent()` 的订阅** —— 那条订阅的生命周期等于组件生命周期，
 * 在这里退订会让「下一次录音」再也收不到识别结果（见 `onUnmounted` 的注释）。
 */
async function stop(): Promise<void> {
  setRecording(false)
  partialText.value = ''
  if (!captureActive) return
  captureActive = false
  await adapter.stop()
}

/** 先落残句，再释放采集（父组件在 submit / busy→idle 时调用）。 */
async function commitAndStop(): Promise<void> {
  flushPartial()
  await stop()
}

function clearError(): void {
  errorText.value = ''
}

defineExpose({ commitAndStop, stop })

// ==================== 可见性与提示 ====================

const supported = computed(() => adapter.supported && hostSupported.value !== false)

const micDisabled = computed(() => props.disabled || !props.runnerAlive || !supported.value)

/** 麦克风按钮提示：不可用时说明原因（四种文案与迁移前逐条一致）。 */
const voiceTitle = computed(() => {
  if (!props.runnerAlive) return '进程未运行'
  if (hostSupported.value === false) return '当前环境不支持语音输入（未检测到可用音频采集）'
  if (!adapter.supported) return '当前环境不支持语音输入'
  return isRecording.value ? '点击停止录音' : '点击开始语音输入'
})
</script>

<template>
  <UiButton
    size="small"
    data-testid="voice-button"
    class="broca-audio-input__tool"
    :class="{ 'is-recording': isRecording }"
    :disabled="micDisabled"
    :title="voiceTitle"
    :aria-label="isRecording ? '停止录音' : '语音输入'"
    @click="toggle"
  >
    <svg
      v-if="isRecording"
      class="broca-audio-input__icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
    <svg
      v-else
      class="broca-audio-input__icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
      <line x1="8" y1="23" x2="16" y2="23" />
    </svg>
  </UiButton>

  <div
    v-if="isRecording || errorText"
    class="broca-audio-input__status"
    :class="{ 'is-error': Boolean(errorText) }"
    data-testid="voice-status"
  >
    <template v-if="errorText">
      <span aria-hidden="true">⚠️</span>
      <span role="alert">{{ errorText }}</span>
      <button type="button" class="broca-audio-input__clear" aria-label="关闭" @click="clearError">✕</button>
    </template>
    <template v-else>
      <span class="broca-audio-input__dot" />
      <span v-if="partialText">{{ partialText }}</span>
      <span v-else>正在聆听…</span>
    </template>
  </div>
</template>

<style scoped>
.broca-audio-input__tool {
  min-width: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.broca-audio-input__icon {
  width: 18px;
  height: 18px;
  display: block;
}
.broca-audio-input__tool.is-recording {
  color: var(--broca-color-danger, #f56c6c);
}

/* 状态条挂在工具条上方：工具条本身是 absolute 定位的浮层（见 ChatInput 的
 * `__actions`），所以这里用 `bottom: 100%` 贴住它的上沿，不改变输入区高度。 */
.broca-audio-input__status {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  display: flex;
  align-items: center;
  gap: var(--broca-space-2, 8px);
  max-width: 320px;
  padding: var(--broca-space-1, 4px) var(--broca-space-2, 8px);
  border-radius: var(--broca-radius-md, 8px);
  font-size: 0.9em;
  white-space: nowrap;
  background: rgba(64, 158, 255, 0.08);
  color: var(--broca-color-primary, #409eff);
}
.broca-audio-input__status.is-error {
  background: rgba(245, 108, 108, 0.1);
  color: var(--broca-color-danger, #f56c6c);
  white-space: normal;
}
.broca-audio-input__clear {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.broca-audio-input__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--broca-color-primary, #409eff);
  animation: broca-audio-input-blink 1s ease-in-out infinite;
}
@keyframes broca-audio-input-blink {
  50% {
    opacity: 0.3;
  }
}
</style>
