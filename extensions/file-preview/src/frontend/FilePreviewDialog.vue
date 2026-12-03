<script setup lang="ts">
/**
 * 文件内容预览 / 编辑弹窗（Web 文件浏览器 / 任何宿主可复用）。
 *
 * 背景：`9df7101 项目结构调整` 把旧 Web 的 `FilePreview.vue` 与 `FileBrowser.vue`
 * 的编辑能力一起丢掉了，于是「预览不了内容」、也「改不了文件」。这里按当前架构
 * 重建：取数走共享 `previewFile` 协议（文本 UTF-8 / 媒体 base64），保存走
 * `platform.http`（`PUT /files/edit`，扩展私有接口不占共享 op 表），渲染走
 * `UiDialog` + 设计令牌，无第三方 UI 依赖。
 *
 * 滚动条：整块内容只由 `UiDialog` 的 body 负责纵向滚动（旧实现给代码块和 `<pre>`
 * 各加了一层 `overflow:auto`，于是出现「双滚动条」）；代码块只保留横向滚动，
 * 因为 `white-space: pre` 的长行必须能横向看。
 */
import { computed, ref, watch } from 'vue'
import { UiButton, UiDialog } from '@broca/ui'
import { usePlatform } from '@broca/protocol'
import {
  fileBaseName,
  fileExtension,
  formatFileSize,
  guessMimeType,
  previewEncoding,
  previewKind,
  textLines,
  toDataUrl,
} from './filePreview.ts'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** 要预览的文件路径（绝对路径，后端按此读取）。 */
    path?: string
    /**
     * 当前会话 id（文件浏览页一直带着）：后端据此把**读取/保存**收敛在会话 workspace 内。
     * 缺省时不设边界（聊天页的消息附件预览走这条，附件可能在 `~/.broca/uploads`）。
     */
    sessionId?: string
  }>(),
  { path: '', sessionId: '' },
)

/**
 * 会话参数：**有值才带**。
 *
 * 两个原因：一是无会话的调用（附件预览）请求体要与改造前逐字一致；二是后端把
 * `session_id` 当边界开关 —— 带上了却解析不出 workspace 就是 403，不能靠 `undefined`
 * 蒙混过去。
 */
function sessionParams(): { session_id?: string } {
  return props.sessionId ? { session_id: props.sessionId } : {}
}

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  /** 保存成功（宿主据此刷新文件列表的 size / modified_time）。 */
  saved: [payload: { path: string; size?: number; modified_time?: number }]
}>()

let platform: ReturnType<typeof usePlatform> | null = null
try {
  platform = usePlatform()
} catch {
  platform = null
}

const loading = ref(false)
const error = ref('')
/** 后端明确说明「不能预览」时的文案（二进制/过大），优先于 error 展示。 */
const notice = ref('')
const text = ref('')
const mediaUrl = ref('')
const mimeType = ref('')
const totalSize = ref<number | undefined>(undefined)

/** 编辑态：`editing` 打开后 `draft` 与 `text` 的差异即「未保存修改」。 */
const editing = ref(false)
const draft = ref('')
const saving = ref(false)

const kind = computed(() => previewKind(props.path, mimeType.value))
const fileName = computed(() => fileBaseName(props.path))
const extension = computed(() => fileExtension(props.path))
const lines = computed(() => textLines(text.value))
/** 单行超长文件（压缩后的 JSON、min.js）不适合画行号栏。 */
const showLineNumbers = computed(() => lines.value.lines.length > 1 && lines.value.omitted === 0)
/** 只有按文本读到内容的文件才可编辑（二进制/媒体/超限一律只读）。 */
const editable = computed(() => !loading.value && !error.value && !notice.value && text.value !== '')
const dirty = computed(() => editing.value && draft.value !== text.value)

function reset(): void {
  error.value = ''
  notice.value = ''
  text.value = ''
  mediaUrl.value = ''
  mimeType.value = ''
  totalSize.value = undefined
  editing.value = false
  draft.value = ''
  saving.value = false
}

async function load(): Promise<void> {
  const path = props.path
  reset()
  if (!path) return

  const api = platform?.apiClient
  if (!api) {
    error.value = '文件服务不可用'
    return
  }

  // 类型未知（无扩展名等）仍按文本试一次：后端才是最终裁决者。
  const initialKind = previewKind(path)
  const encoding = previewEncoding(initialKind)

  loading.value = true
  try {
    const res = await api.call('previewFile', { path, encoding, ...sessionParams() })
    const payload = (res ?? {}) as {
      size?: number
      preview?: string | null
      content_base64?: string
      mime_type?: string
      message?: string
    }
    totalSize.value = payload.size
    mimeType.value = payload.mime_type ?? ''

    if (encoding === 'base64') {
      if (!payload.content_base64) {
        notice.value = payload.message ?? '该文件无法以媒体形式预览'
        return
      }
      mediaUrl.value = toDataUrl(payload.content_base64, payload.mime_type || guessMimeType(path, initialKind))
      return
    }

    if (typeof payload.preview === 'string') {
      text.value = payload.preview
      return
    }
    notice.value = payload.message ?? '该文件无法以文本形式预览'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

/** 打开时加载；打开状态下换文件则重新加载（与 `DiffDialog` 的取数时机一致）。 */
watch(
  () => [props.modelValue, props.path] as const,
  ([open, path], prev) => {
    if (!open) return
    const [wasOpen, prevPath] = prev ?? [false, '']
    if (!wasOpen || path !== prevPath) void load()
  },
  { immediate: true },
)

const feedback = (): ReturnType<typeof usePlatform>['feedback'] | null => platform?.feedback ?? null

function confirm(message: string): Promise<boolean> {
  const port = feedback()
  if (!port) return Promise.resolve(true)
  return port.confirm(message)
}

function startEdit(): void {
  if (!editable.value) return
  draft.value = text.value
  editing.value = true
}

async function cancelEdit(): Promise<void> {
  if (dirty.value && !(await confirm('有未保存的修改，确定放弃吗？'))) return
  draft.value = text.value
  editing.value = false
}

async function save(): Promise<void> {
  const path = props.path
  // 保存走 `platform.http`（扩展私有接口不再占用共享 op 表的 `editFile` 条目）；
  // 取数仍走 `previewFile`，那是核心也在消费的共享面。
  const http = platform?.http
  if (!path || !http || saving.value) return
  // 与后端限制一致（10MB）：先在前端拦一次，避免白跑一趟。
  const size = new TextEncoder().encode(draft.value).length
  if (size > 10 * 1024 * 1024) {
    error.value = `文件内容过大（${(size / 1024 / 1024).toFixed(2)}MB > 10MB）`
    return
  }
  if (draft.value.trim() === '' && !(await confirm('内容为空，确定保存空文件吗？'))) return

  saving.value = true
  error.value = ''
  try {
    // `query` 里的 `path` 传**原值**：序列化（`URLSearchParams`）归端口，自己再
    // `encodeURIComponent` 一次就是双重编码（`%2520`），服务端解出来是字面量 `%20`。
    // `session_id` 必须跟着走 —— 后端 `_guard_session_workspace` 只在给了它时才生效，
    // 漏掉就等于静默关掉「不许爬出会话工作区」的 403 边界。
    const res = (await http.put<{ size?: number; modified_time?: number }>(
      '/files/edit',
      { content: draft.value },
      { query: { path, ...sessionParams() } },
    )) as { size?: number; modified_time?: number } | undefined
    text.value = draft.value
    editing.value = false
    totalSize.value = res?.size ?? size
    feedback()?.info(`已保存 ${fileName.value}`)
    emit('saved', { path, size: res?.size, modified_time: res?.modified_time })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

async function close(): Promise<void> {
  if (dirty.value && !(await confirm('有未保存的修改，确定关闭吗？'))) return
  emit('update:modelValue', false)
}

/** 点遮罩/× 与点「关闭」同一条路径，避免绕过未保存确认。 */
async function onModel(value: boolean): Promise<void> {
  if (value) {
    emit('update:modelValue', true)
    return
  }
  await close()
}
</script>

<template>
  <UiDialog
    :model-value="modelValue"
    :title="`${editing ? '编辑' : '预览'}：${fileName || '文件'}`"
    :width="kind === 'image' || kind === 'video' ? '80%' : '70%'"
    top="5vh"
    data-testid="file-preview-dialog"
    @update:model-value="onModel"
  >
    <div class="broca-file-preview">
      <p v-if="path" class="broca-file-preview__meta" data-testid="file-preview-path">
        <code>{{ path }}</code>
        <span v-if="extension" class="broca-file-preview__badge" data-testid="file-preview-ext">{{ extension }}</span>
        <span v-if="totalSize !== undefined" class="broca-file-preview__size" data-testid="file-preview-size">
          {{ formatFileSize(totalSize) }}
        </span>
        <span v-if="dirty" class="broca-file-preview__dirty" data-testid="file-preview-dirty">未保存</span>
        <!-- 截断提示放 meta 行：放在内容区下方会让预览态比编辑态多一行，高度又对不上 -->
        <span v-if="lines.omitted" class="broca-file-preview__truncated" data-testid="file-preview-omitted">
          仅显示前 {{ lines.lines.length }} 行（省略 {{ lines.omitted }} 行）
        </span>
      </p>

      <p v-if="loading" class="broca-file-preview__hint" data-testid="file-preview-loading">加载中…</p>
      <p v-else-if="error" class="broca-file-preview__error" data-testid="file-preview-error">{{ error }}</p>
      <p v-else-if="notice" class="broca-file-preview__hint" data-testid="file-preview-notice">{{ notice }}</p>

      <textarea
        v-else-if="editing"
        v-model="draft"
        class="broca-file-preview__editor"
        data-testid="file-preview-editor"
        spellcheck="false"
        :aria-label="`编辑 ${fileName}`"
      />

      <div v-else-if="mediaUrl && kind === 'image'" class="broca-file-preview__media" data-testid="file-preview-image">
        <img :src="mediaUrl" :alt="fileName" />
      </div>
      <div v-else-if="mediaUrl && kind === 'video'" class="broca-file-preview__media" data-testid="file-preview-video">
        <video :src="mediaUrl" controls />
      </div>
      <div v-else-if="mediaUrl && kind === 'audio'" class="broca-file-preview__media" data-testid="file-preview-audio">
        <audio :src="mediaUrl" controls />
      </div>

      <div v-else-if="text !== ''" class="broca-file-preview__code" data-testid="file-preview-text">
        <div v-if="showLineNumbers" class="broca-file-preview__gutter" aria-hidden="true">
          <span v-for="n in lines.lines.length" :key="n">{{ n }}</span>
        </div>
        <pre class="broca-file-preview__pre">{{ lines.lines.join('\n') }}</pre>
      </div>

      <p v-else class="broca-file-preview__hint" data-testid="file-preview-empty">该文件没有可预览的内容</p>
    </div>

    <template #footer>
      <template v-if="editing">
        <UiButton size="small" data-testid="file-preview-cancel" :disabled="saving" @click="cancelEdit">取消</UiButton>
        <UiButton size="small" data-testid="file-preview-save" :disabled="saving || !dirty" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </UiButton>
      </template>
      <template v-else>
        <UiButton v-if="editable" size="small" data-testid="file-preview-edit" @click="startEdit">编辑</UiButton>
        <UiButton size="small" data-testid="file-preview-close" @click="close">关闭</UiButton>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-file-preview {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  min-height: 120px;
}
.broca-file-preview__meta {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  margin: 0;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs, 0.75rem);
  word-break: break-all;
}
.broca-file-preview__badge {
  padding: 0 6px;
  border-radius: var(--broca-radius-sm, 4px);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  font-family: var(--broca-font-mono, monospace);
  white-space: nowrap;
}
.broca-file-preview__size {
  white-space: nowrap;
}
.broca-file-preview__dirty {
  color: var(--broca-color-warning, #f5a524);
  white-space: nowrap;
}
.broca-file-preview__hint {
  margin: 0;
  padding: var(--broca-space-6) 0;
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-file-preview__error {
  margin: 0;
  padding: var(--broca-space-6) 0;
  text-align: center;
  color: var(--broca-color-danger, #e5484d);
}
/*
 * 预览 / 编辑 / 媒体共用同一个内容区高度。
 *
 * 之前预览跟着内容高度走、编辑是 `min-height: 55vh` 的 textarea，于是点「编辑」
 * 弹窗会抽高——同一份文件在两个状态下高度不一致。现在统一成
 * `--broca-file-preview-body-height`，切换时高度不动；内容超出时由这一段自己
 * 滚动（**只有这一层** `overflow`，避免旧的「容器 + <pre>」双层滚动条）。
 *
 * 取值用「视口高度 - 弹窗固定开销」而不是百分比，这样它永远吃得下可用空间、
 * 又不会把 `UiDialog` 撑出 body 滚动条（否则内容区与 body 各一条 = 双滚动条）：
 * 弹窗 `max-height: 95vh - 16px`，头部 57 + footer 53 + body padding 32 +
 * meta 行 30 ≈ 172px，这里预留 200px 留出安全余量。
 */
.broca-file-preview {
  --broca-file-preview-body-height: clamp(200px, calc(95vh - 200px), 760px);
}
.broca-file-preview__media {
  display: flex;
  align-items: center;
  justify-content: center;
  height: var(--broca-file-preview-body-height);
  box-sizing: border-box;
  padding: var(--broca-space-3);
  border-radius: var(--broca-radius-md, 8px);
  background: var(--broca-color-surface-raised);
}
.broca-file-preview__media img,
.broca-file-preview__media video {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.broca-file-preview__media audio {
  width: 100%;
}
.broca-file-preview__code {
  display: flex;
  gap: var(--broca-space-2);
  height: var(--broca-file-preview-body-height);
  box-sizing: border-box;
  overflow: auto;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
  background: var(--broca-color-surface-raised);
  padding: var(--broca-space-2);
}
.broca-file-preview__gutter {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  position: sticky;
  left: 0;
  padding-right: var(--broca-space-2);
  border-right: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg-muted);
  font-family: var(--broca-font-mono, monospace);
  font-size: var(--broca-text-xs, 0.75rem);
  line-height: 1.5;
  text-align: right;
  user-select: none;
}
.broca-file-preview__pre {
  margin: 0;
  flex: 1 1 auto;
  white-space: pre;
  font-family: var(--broca-font-mono, monospace);
  font-size: var(--broca-text-sm, 0.875rem);
  line-height: 1.5;
}
.broca-file-preview__editor {
  width: 100%;
  height: var(--broca-file-preview-body-height);
  resize: none;
  padding: var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  font-family: var(--broca-font-mono, monospace);
  font-size: var(--broca-text-sm, 0.875rem);
  line-height: 1.5;
  box-sizing: border-box;
}
.broca-file-preview__editor:focus-visible {
  outline: var(--broca-focus-ring);
}
.broca-file-preview__truncated {
  color: var(--broca-color-warning, #f5a524);
  white-space: nowrap;
}
/* 窄屏：路径独占一行并换行，长代码行换行显示而不是逼用户横向拖；
 * 行号栏在换行后不再与逻辑行对齐，所以直接隐藏（桌面端保持不变）。 */
@media (max-width: 640px) {
  .broca-file-preview {
    --broca-file-preview-body-height: clamp(180px, calc(100vh - 260px), 560px);
    --broca-file-preview-body-height: clamp(180px, calc(100dvh - 260px), 560px);
  }
  .broca-file-preview__meta {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 6px 8px;
  }
  .broca-file-preview__meta code {
    flex: 1 1 100%;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .broca-file-preview__truncated {
    white-space: normal;
  }
  .broca-file-preview__media {
    padding: 8px;
  }
  .broca-file-preview__code {
    gap: 0;
    padding: 8px;
  }
  .broca-file-preview__gutter {
    display: none;
  }
  .broca-file-preview__pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    font-size: 0.8125rem;
  }
  .broca-file-preview__editor {
    /* iOS Safari 聚焦 <16px 输入框会缩放整页 */
    font-size: 16px;
  }
}
</style>
