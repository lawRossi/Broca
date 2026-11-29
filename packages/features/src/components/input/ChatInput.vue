<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import { BrocaCapabilitiesKey, UiButton, UiInput } from '@broca/ui'
import type { StoragePort } from '@broca/protocol'
import {
  applyCompletion,
  detectCompletionToken,
  resolveOptions,
  type CompletionOption,
  type CompletionSource,
  type CompletionToken,
} from './completion.ts'
import type { AsrAdapter, AsrAdapterEvent, AttachmentAdapter, UploadedFileData } from './attachment.ts'

interface PendingFile {
  id: number
  file: File
  name: string
  status: 'pending' | 'uploading' | 'success' | 'error'
  uploadedData?: UploadedFileData
  error?: string
}

const props = withDefaults(
  defineProps<{
    modelValue?: string
    placeholder?: string
    disabled?: boolean
    busy?: boolean
    sources?: readonly CompletionSource[]
    maxLength?: number
    /** Optional platform bridges — omitted in unit tests / capability-disabled hosts. */
    attachmentAdapter?: AttachmentAdapter
    asr?: AsrAdapter
    draftStorage?: StoragePort
    draftKey?: string
    /** When false, the input is disabled and placeholder changes (Web runner awareness). */
    runnerAlive?: boolean
    /** Target agent name displayed above the input (e.g. "发送给: Bob"). */
    targetAgent?: string
  }>(),
  {
    modelValue: '',
    disabled: false,
    busy: false,
    sources: () => [],
    maxLength: 4000,
    attachmentAdapter: undefined,
    asr: undefined,
    draftStorage: undefined,
    draftKey: undefined,
    runnerAlive: true,
    targetAgent: '',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** Backwards-compatible text-only send (existing hosts). */
  send: [value: string]
  /** Full send payload including uploaded attachments (new shared hosts). */
  sendWithFiles: [payload: { text: string; files: readonly UploadedFileData[] }]
  stop: []
  completion: [option: CompletionOption]
  voice: []
  'voice-text': [text: string]
}>()

const text = ref(props.modelValue)
const composing = ref(false)
const options = ref<readonly CompletionOption[]>([])
const activeIndex = ref(-1)
const token = ref<CompletionToken | null>(null)

// Attachment queue (drag & drop + preview + upload progress).
const pendingFiles = ref<PendingFile[]>([])
let nextFileId = 1

// Draft persistence via injected StoragePort.
const DRAFT_PREFIX = 'broca.draft.input.'

function draftStoreKey(): string {
  return props.draftKey ? `${DRAFT_PREFIX}${props.draftKey}` : ''
}

// Voice state via injected ASR adapter.
const isVoiceRecording = ref(false)
const voicePartialText = ref('')
const voiceError = ref('')
/** 宿主侧音频采集能力（`voiceInputSupported`）：null = 未知（保持可点，对齐 main）。 */
const hostVoiceSupported = ref<boolean | null>(null)
let detachAsr: (() => void) | undefined

watch(
  () => props.modelValue,
  (value) => {
    if (value !== text.value) text.value = value
  },
)

onMounted(async () => {
  const key = draftStoreKey()
  if (key && props.draftStorage) {
    const restored = props.draftStorage.get<string>(key)
    if (typeof restored === 'string' && restored) {
      text.value = restored
      emit('update:modelValue', restored)
    }
  }
  if (props.asr) {
    detachAsr = props.asr.onEvent((event: AsrAdapterEvent) => {
      switch (event.type) {
        case 'partial':
          // 只做预览，不写输入框（对齐 main：partial 会随后被 final 覆盖）。
          voicePartialText.value = event.text ?? ''
          emit('voice-text', event.text ?? '')
          break
        case 'final':
          // main 的行为：final 直接追加到输入框，并清掉 partial 预览。
          voicePartialText.value = ''
          appendVoiceText(event.text ?? '')
          emit('voice-text', event.text ?? '')
          break
        case 'error':
          voiceError.value = event.error || event.text || '语音识别错误'
          isVoiceRecording.value = false
          voicePartialText.value = ''
          break
        case 'voiceInputStopped':
          // 宿主主动停止（VS Code 扩展停止采集）：把残余 partial 落到输入框。
          isVoiceRecording.value = false
          commitVoicePartial()
          break
        case 'voiceInputSupported':
          hostVoiceSupported.value = event.supported ?? null
          if (event.error) voiceError.value = event.error
          break
        case 'status':
        default:
          // loading → ready 无需 UI 反馈。
          break
      }
    })
  }
})

onUnmounted(() => {
  detachAsr?.()
  detachAsr = undefined
  // 卸载时不要在后台继续采集麦克风。
  if (isVoiceRecording.value) {
    isVoiceRecording.value = false
    void props.asr?.stop()
  }
})

watch(text, (value) => {
  const key = draftStoreKey()
  if (!key || !props.draftStorage) return
  if (value) props.draftStorage.set(key, value)
  else props.draftStorage.remove(key)
})

function setText(value: string): void {
  text.value = value
  emit('update:modelValue', value)
}

async function onValue(value: string): Promise<void> {
  setText(value)
  const found = detectCompletionToken(value)
  token.value = found
  options.value = found ? await resolveOptions(props.sources, found) : []
  // Pre-highlight the first match (matches main, which defaults selectedIndex=0
  // when the list appears) so Enter accepts the top item without an arrow press.
  activeIndex.value = options.value.length > 0 ? 0 : -1
}

async function choose(option: CompletionOption): Promise<void> {
  if (!token.value) return
  const { start } = token.value
  const trigger = token.value.trigger
  // Directory completion (label ends with `/`): keep the trigger + trailing slash
  // with NO trailing space so the token stays active, then re-resolve to drill
  // down into the next directory level (matches main's `#dir/` drill-down).
  if (option.label.endsWith('/')) {
    const next = `${text.value.slice(0, start)}${trigger}${option.label}`
    setText(next)
    const found = detectCompletionToken(next)
    token.value = found
    options.value = found ? await resolveOptions(props.sources, found) : []
    activeIndex.value = options.value.length > 0 ? 0 : -1
    return
  }
  // Leaf (file / mention / command): replace the token and close the list.
  setText(applyCompletion(text.value, token.value, option))
  options.value = []
  token.value = null
  activeIndex.value = -1
  emit('completion', option)
}

function move(delta: number): void {
  if (!options.value.length) return
  const count = options.value.length
  activeIndex.value = activeIndex.value < 0 ? (delta > 0 ? 0 : count - 1) : (activeIndex.value + delta + count) % count
}

function onDragOver(event: DragEvent): void {
  if (!props.attachmentAdapter) return
  event.preventDefault()
}

async function onDrop(event: DragEvent): Promise<void> {
  if (!props.attachmentAdapter) return
  event.preventDefault()
  const files = Array.from(event.dataTransfer?.files ?? [])
  await addFiles(files)
}

/**
 * 剪贴板粘贴文件/截图（对齐 main 的 `handlePaste`）。
 *
 * 截图粘贴时浏览器给的名字常为空或固定 `image.png`，用 `pasted-<ts>.<ext>`
 * 重命名，避免多次粘贴互相覆盖。剪贴板里同时有纯文本时不拦截默认行为，
 * 让文字照常进输入框。
 */
async function onPaste(event: ClipboardEvent): Promise<void> {
  if (!props.attachmentAdapter || isInputDisabled.value) return
  const items = event.clipboardData?.items
  if (!items || !items.length) return

  const files: File[] = []
  let hasStringItem = false

  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (!file) continue
      if (!file.name || file.name === 'image.png') {
        const ext = file.type.split('/')[1] || 'png'
        files.push(new File([file], `pasted-${Date.now()}.${ext}`, { type: file.type }))
      } else {
        files.push(file)
      }
    } else if (item.kind === 'string') {
      hasStringItem = true
    }
  }

  if (!files.length) return
  // 纯文件剪贴板（截图）：阻止默认，避免向 textarea 插入无效内容。
  if (!hasStringItem) event.preventDefault()
  await addFiles(files)
}

const fileInputRef = ref<HTMLInputElement | null>(null)

async function addFiles(files: File[]): Promise<void> {
  for (const file of files) {
    const record: PendingFile = { id: nextFileId++, file, name: file.name, status: 'pending' }
    pendingFiles.value.push(record)
  }
  await uploadPendingFiles()
}

function pickFiles(): void {
  fileInputRef.value?.click()
}

// 唯一的附件入口就是这里的 📎（聊天头部那个重复的「附件」按钮已移除）。
// 仍把选择器暴露出去，便于宿主自建入口时复用同一套上传流程。
defineExpose({ pickFiles })

async function onFileInput(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  await addFiles(Array.from(target.files ?? []))
  target.value = ''
}

async function uploadPendingFiles(): Promise<void> {
  const adapter = props.attachmentAdapter
  if (!adapter) return
  await Promise.all(
    pendingFiles.value
      .filter((record) => record.status === 'pending')
      .map(async (record) => {
        record.status = 'uploading'
        try {
          record.uploadedData = await adapter.upload(record.file)
          record.status = 'success'
        } catch (error) {
          record.status = 'error'
          record.error = error instanceof Error ? error.message : String(error)
        }
      }),
  )
}

function removePendingFile(id: number): void {
  pendingFiles.value = pendingFiles.value.filter((record) => record.id !== id)
}

function uploadedFiles(): readonly UploadedFileData[] {
  return pendingFiles.value
    .filter((record) => record.status === 'success' && record.uploadedData)
    .map((record) => record.uploadedData!)
}

const isInputDisabled = computed(() => props.disabled || !props.runnerAlive || isUploading.value)
const placeholder = computed(() => {
  if (!props.runnerAlive) return '进程未运行，无法发送消息'
  return props.placeholder || '输入/执行命令，@指定agent，#引用文件'
})
const isUploading = computed(() => pendingFiles.value.some((r) => r.status === 'uploading'))

function submit(): void {
  if (isInputDisabled.value) return
  // 空输入框按 Enter 不能误中止正在运行的 Agent（停止按钮本身直接 emit('stop')）。
  if (!text.value.trim() && !uploadedFiles().length && !isVoiceRecording.value) return
  if (props.busy) {
    emit('stop')
    return
  }
  // 录音中直接发送：先落残句再停止采集（对齐 main）。
  if (isVoiceRecording.value) {
    commitVoicePartial()
    isVoiceRecording.value = false
    void props.asr?.stop()
  }
  // Keep failed attachments visible; block sending until they are removed/retried.
  if (pendingFiles.value.some((record) => record.status === 'error')) return
  const cleanText = text.value.trim()
  const files = uploadedFiles()
  // 有文本或已上传成功的附件即可发送（纯附件发送对齐 main）。
  if (!cleanText && !files.length) return
  emit('send', cleanText)
  emit('sendWithFiles', { text: cleanText, files })
  const key = draftStoreKey()
  if (key && props.draftStorage) props.draftStorage.remove(key)
  pendingFiles.value = []
  setText('')
}

function onKeydown(event: KeyboardEvent): void {
  if (options.value.length) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(-1)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      options.value = []
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const option = options.value[activeIndex.value < 0 ? 0 : activeIndex.value]
      if (option) choose(option)
      return
    }
  }
  // C01: never send while an IME composition is in progress.
  if (composing.value || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

async function toggleVoice(): Promise<void> {
  if (!props.asr) {
    emit('voice')
    return
  }
  if (isVoiceRecording.value) {
    // 残余 partial 落盘后再停（对齐 main 的 stopVoiceRecording(true)）。
    commitVoicePartial()
    isVoiceRecording.value = false
    await props.asr.stop()
    return
  }
  voiceError.value = ''
  if (!props.asr.supported || hostVoiceSupported.value === false) {
    voiceError.value =
      hostVoiceSupported.value === false
        ? '当前环境不支持语音输入（未检测到可用音频采集）'
        : 'Voice input is not supported.'
    return
  }
  try {
    await props.asr.start()
    isVoiceRecording.value = true
  } catch (error) {
    voiceError.value = error instanceof Error ? error.message : String(error)
    isVoiceRecording.value = false
  }
}

/** 把 final/残余 partial 追加到输入框（main 的 `input += text` 语义）。 */
function appendVoiceText(chunk: string): void {
  if (!chunk) return
  setText(text.value ? `${text.value}${chunk}` : chunk)
}

function commitVoicePartial(): void {
  if (voicePartialText.value) {
    appendVoiceText(voicePartialText.value)
    voicePartialText.value = ''
  }
}

watch(
  () => props.busy,
  (busy) => {
    if (!busy && voicePartialText.value) commitVoicePartial()
  },
)

const canSend = computed(
  () =>
    !isInputDisabled.value &&
    (props.busy || text.value.trim().length > 0 || pendingFiles.value.some((r) => r.status === 'success')),
)
// Voice is available when the host provides native audio OR an ASR adapter (Web
// uses a WebSocket ASR bridge even though `nativeAudio` is false). This matches
// main, which always renders the mic button (disabled when unsupported).
const capabilities = inject(BrocaCapabilitiesKey, { has: () => false })
const voiceVisible = computed(() => capabilities.has('nativeAudio') || Boolean(props.asr))
const voiceAvailable = computed(() => Boolean(props.asr?.supported) && hostVoiceSupported.value !== false)
const micDisabled = computed(() => !props.runnerAlive || isInputDisabled.value)
/** 麦克风按钮提示：不可用时说明原因（对齐 main 的 micTooltip）。 */
const voiceTitle = computed(() => {
  if (!props.runnerAlive) return '进程未运行'
  if (hostVoiceSupported.value === false) return '当前环境不支持语音输入（未检测到可用音频采集）'
  if (props.asr && !props.asr.supported) return '当前环境不支持语音输入'
  return isVoiceRecording.value ? '点击停止录音' : '点击开始语音输入'
})

function clearVoiceError(): void {
  voiceError.value = ''
}

/** Lightweight per-type glyph for attachment previews (aligns with main). */
function fileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return '🖼️'
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) return '🎬'
  if (['mp3', 'wav', 'flac', 'm4a'].includes(ext)) return '🎵'
  if (ext === 'pdf') return '📕'
  if (['zip', 'tar', 'gz', '7z'].includes(ext)) return '📦'
  return '📄'
}

function formatSize(bytes?: number): string {
  if (bytes == null || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
</script>

<template>
  <div
    class="broca-chat-input"
    data-testid="chat-input"
    data-font-size="16px"
    @compositionstart="composing = true"
    @compositionend="composing = false"
    @dragover="onDragOver"
    @drop="onDrop"
    @paste="onPaste"
  >
    <!-- Target agent -->
    <div class="broca-chat-input__to">
      发送给:
      <span class="broca-chat-input__target" :data-target="targetAgent || 'Assistant'">{{
        targetAgent || 'Assistant'
      }}</span>
    </div>

    <!-- Voice status bar (partial transcript + errors) -->
    <div
      v-if="isVoiceRecording || voiceError"
      class="broca-chat-input__voice-status"
      :class="{ 'is-error': Boolean(voiceError) }"
      data-testid="voice-status"
    >
      <template v-if="voiceError">
        <span aria-hidden="true">⚠️</span>
        <span role="alert">{{ voiceError }}</span>
        <button type="button" class="broca-chat-input__voice-clear" aria-label="关闭" @click="clearVoiceError">
          ✕
        </button>
      </template>
      <template v-else>
        <span class="broca-chat-input__voice-dot" />
        <span v-if="voicePartialText">{{ voicePartialText }}</span>
        <span v-else>正在聆听…</span>
      </template>
    </div>

    <!-- Attachment preview (C05/C07) -->
    <div v-if="pendingFiles.length" class="broca-chat-input__attachments" data-testid="attachment-preview">
      <div
        v-for="record in pendingFiles"
        :key="record.id"
        class="broca-chat-input__attachment"
        :class="`is-${record.status}`"
        :data-testid="`attachment-${record.status}`"
      >
        <span class="broca-chat-input__attachment-icon" aria-hidden="true">{{ fileIcon(record.name) }}</span>
        <div class="broca-chat-input__attachment-info">
          <div class="broca-chat-input__attachment-name">{{ record.name }}</div>
          <div class="broca-chat-input__attachment-meta">
            <span v-if="formatSize(record.file.size)">{{ formatSize(record.file.size) }}</span>
            <span v-if="record.status === 'uploading'"> - 上传中…</span>
            <span v-else-if="record.status === 'success'"> - 已上传</span>
            <span v-else-if="record.status === 'error'" class="is-error"> - {{ record.error }}</span>
          </div>
        </div>
        <UiButton
          v-if="record.status !== 'uploading'"
          size="small"
          text
          :aria-label="`Remove ${record.name}`"
          @click="removePendingFile(record.id)"
          >✕</UiButton
        >
      </div>
    </div>

    <!-- Input + floating action bar (aligns with main's top-right glass toolbar) -->
    <div class="broca-chat-input__body">
      <div
        v-if="options.length"
        class="broca-chat-input__suggestions"
        :data-trigger="token?.trigger ?? ''"
        role="listbox"
        aria-label="Input suggestions"
        data-testid="completion-list"
      >
        <button
          v-for="(option, index) in options"
          :key="option.id"
          type="button"
          role="option"
          :aria-selected="index === activeIndex"
          :class="{ 'is-active': index === activeIndex }"
          @click="choose(option)"
        >
          <span class="broca-chat-input__suggestion-prefix" aria-hidden="true">{{ token?.trigger }}</span>
          <span class="broca-chat-input__suggestion-text">
            <span class="broca-chat-input__suggestion-name"
              ><bdi>{{ option.label }}</bdi></span
            >
            <small v-if="token?.trigger === '/' && option.description" class="broca-chat-input__suggestion-desc">{{
              option.description
            }}</small>
          </span>
        </button>
      </div>

      <UiInput
        type="textarea"
        :model-value="text"
        :placeholder="placeholder"
        :disabled="isInputDisabled"
        :maxlength="maxLength"
        :autosize="{ minRows: 1, maxRows: 6 }"
        aria-label="Chat message"
        data-testid="chat-input-textarea"
        @input="onValue"
        @keydown="onKeydown"
      />

      <input ref="fileInputRef" type="file" multiple class="broca-chat-input__file" @change="onFileInput" />

      <div class="broca-chat-input__actions">
        <UiButton
          v-if="attachmentAdapter"
          size="small"
          data-testid="attach-file-button"
          :disabled="isInputDisabled"
          aria-label="上传文件"
          class="broca-chat-input__tool"
          @click="pickFiles"
          >📎</UiButton
        >
        <UiButton
          v-if="voiceVisible"
          size="small"
          data-testid="voice-button"
          :disabled="micDisabled || busy || (Boolean(asr) && !voiceAvailable)"
          class="broca-chat-input__tool"
          :class="{ 'is-recording': isVoiceRecording }"
          :title="voiceTitle"
          :aria-label="isVoiceRecording ? '停止录音' : '语音输入'"
          @click="toggleVoice"
        >
          <svg
            v-if="isVoiceRecording"
            class="broca-chat-input__mic-icon"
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
            class="broca-chat-input__mic-icon"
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
        <span v-else data-testid="voice-hidden" />
        <UiButton
          v-if="busy"
          type="danger"
          class="broca-chat-input__submit"
          data-testid="stop-button"
          :disabled="isInputDisabled"
          @click="emit('stop')"
          >停止</UiButton
        >
        <UiButton
          v-else
          type="primary"
          class="broca-chat-input__submit"
          data-testid="send-button"
          :disabled="!canSend"
          @click="submit"
          >发送</UiButton
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Card container — aligns with main (white card: rounded, border, shadow, padding). */
.broca-chat-input {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  font-size: 16px;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
  padding: var(--broca-space-2) var(--broca-space-3);
}
/* C01: 16px prevents mobile Safari zoom-on-focus; extra top padding leaves room
   for the floating action toolbar. The inner control keeps its own native border
   (light grey, blue on focus) so the input area reads as a distinct bordered box
   inside the card — matching main's element-plus inset-shadow border. */
.broca-chat-input :deep(textarea.ui-input__native) {
  font-size: 16px;
  padding-top: 22px;
}
/* On focus, keep a single blue border as the focus indicator and drop the extra
   focus ring (box-shadow) — otherwise the blue border + ring read as a double
   border. Scoped via __body for higher specificity than UiInput's own rule. */
.broca-chat-input .broca-chat-input__body :deep(.ui-input--focus .ui-input__control) {
  box-shadow: none;
}

.broca-chat-input__body {
  position: relative;
}

/* Floating action toolbar over the top-right of the input (main's glass pill). */
.broca-chat-input__actions {
  position: absolute;
  top: -14px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 4px;
  z-index: 10;
  padding: 3px;
  background: var(--broca-color-surface);
  background: color-mix(in srgb, var(--broca-color-surface) 82%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid var(--broca-color-border);
  border-radius: 10px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}
.broca-chat-input__tool {
  min-width: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.broca-chat-input__mic-icon {
  width: 18px;
  height: 18px;
  display: block;
}
.broca-chat-input__actions .is-recording {
  color: var(--broca-color-danger, #f56c6c);
}

.broca-chat-input__to {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  display: flex;
  align-items: center;
  gap: 4px;
}
.broca-chat-input__target {
  font-weight: 500;
  color: var(--broca-color-primary, #409eff);
}
.broca-chat-input__file {
  display: none;
}

.broca-chat-input__suggestions {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  z-index: 20;
  margin-bottom: 4px;
  max-height: 12rem;
  overflow-y: auto;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  padding: 4px 0;
}
.broca-chat-input__suggestions button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: 0;
  border-bottom: 1px solid var(--broca-color-border);
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-size: 0.95em;
  color: var(--broca-color-fg);
}
.broca-chat-input__suggestions button:last-child {
  border-bottom: 0;
}
.broca-chat-input__suggestions button:hover {
  background: rgba(15, 23, 42, 0.04);
}
.broca-chat-input__suggestions button.is-active {
  background: rgba(64, 158, 255, 0.12);
}
.broca-chat-input__suggestion-prefix {
  flex-shrink: 0;
  width: 1em;
  text-align: center;
  font-weight: 700;
  font-family: var(--broca-font-mono, ui-monospace, SFMono-Regular, monospace);
}
.broca-chat-input__suggestions[data-trigger='@'] .broca-chat-input__suggestion-prefix {
  color: #2563eb;
}
.broca-chat-input__suggestions[data-trigger='/'] .broca-chat-input__suggestion-prefix {
  color: #16a34a;
}
.broca-chat-input__suggestions[data-trigger='#'] .broca-chat-input__suggestion-prefix {
  color: #f97316;
}
.broca-chat-input__suggestion-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.broca-chat-input__suggestion-name {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-chat-input__suggestions[data-trigger='/'] .broca-chat-input__suggestion-name,
.broca-chat-input__suggestions[data-trigger='#'] .broca-chat-input__suggestion-name {
  font-family: var(--broca-font-mono, ui-monospace, SFMono-Regular, monospace);
  font-weight: 400;
}
/* Long file paths: abbreviate the FRONT (keep the trailing filename visible) by
   clipping with a leading ellipsis. `direction: rtl` moves the overflow clip to the
   left; the inner <bdi> keeps the path itself in LTR order so separators never
   reorder. Scoped to file (`#`) completions only. */
.broca-chat-input__suggestions[data-trigger='#'] .broca-chat-input__suggestion-name {
  direction: rtl;
  text-align: left;
}
.broca-chat-input__suggestions[data-trigger='#'] .broca-chat-input__suggestion-name > bdi {
  unicode-bidi: isolate;
  direction: ltr;
}
.broca-chat-input__suggestion-desc {
  font-size: 12px;
  color: var(--broca-color-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Attachment preview (icon + name + size/status). */
.broca-chat-input__attachments {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
}
.broca-chat-input__attachment {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-1) var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
  background: var(--broca-color-surface-raised);
}
.broca-chat-input__attachment.is-error {
  border-color: var(--broca-color-danger, #f56c6c);
}
.broca-chat-input__attachment.is-success {
  border-color: var(--broca-color-success, #67c23a);
}
.broca-chat-input__attachment-icon {
  font-size: 1.1em;
  flex-shrink: 0;
}
.broca-chat-input__attachment-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.broca-chat-input__attachment-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-chat-input__attachment-meta {
  font-size: 0.85em;
  color: var(--broca-color-fg-muted);
}
.broca-chat-input__attachment-meta .is-error {
  color: var(--broca-color-danger, #f56c6c);
}

/* Voice status bar. */
.broca-chat-input__voice-status {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-1) var(--broca-space-2);
  border-radius: var(--broca-radius-md, 8px);
  font-size: 0.9em;
  background: rgba(64, 158, 255, 0.08);
  color: var(--broca-color-primary, #409eff);
}
.broca-chat-input__voice-status.is-error {
  background: rgba(245, 108, 108, 0.1);
  color: var(--broca-color-danger, #f56c6c);
}
.broca-chat-input__voice-clear {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.broca-chat-input__voice-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--broca-color-primary, #409eff);
  animation: broca-voice-blink 1s ease-in-out infinite;
}
@keyframes broca-voice-blink {
  50% {
    opacity: 0.3;
  }
}

/* 窄屏把输入区压扁一点，给消息列表多留一屏高度。textarea 必须保持 16px
 * （否则 iOS Safari 聚焦时会缩放整页），所以只收紧内边距 / 行高 / 间距。 */
@media (max-width: 640px) {
  .broca-chat-input {
    gap: 6px;
    padding: 6px 10px;
  }
  .broca-chat-input :deep(.ui-input__control) {
    min-height: 36px;
    padding: 4px 8px;
  }
  .broca-chat-input :deep(textarea.ui-input__native) {
    padding-top: 18px;
    line-height: 1.35;
  }
  .broca-chat-input__actions {
    /* 浮动工具条上移并收紧，别压在 textarea 第一行文字上。 */
    top: -20px;
    right: 6px;
    gap: 2px;
    padding: 2px;
  }
  .broca-chat-input__tool {
    min-width: 28px;
    min-height: 28px;
  }
  /* 粗指针设备上 UiButton 会继承 44px 触摸高度，桌面尺寸下按钮过大遮住输入文字。 */
  .broca-chat-input__actions .broca-chat-input__submit {
    min-height: 28px;
    padding: 0 8px;
    font-size: 0.75rem;
    line-height: 1.2;
  }
  .broca-chat-input__to {
    font-size: 0.6875rem;
  }
}
</style>
