<script setup lang="ts">
/**
 * Shared unified-diff dialog for turn “变更文件” links (Web + VS Code).
 *
 * Clicking a changed file in a `TurnCard` emits `openDiff(turnId, filePath)`; the
 * host opens this dialog, which fetches the diff via the shared `getFileDiff`
 * protocol op and renders it exactly like the pre-refactor `ChatTurnCard` modal.
 */
import { computed, ref, watch } from 'vue'
import { UiDialog } from '@broca/ui'
import { usePlatform } from '@broca/protocol'
import { fileBaseName } from '../file/filePreview.ts'
import { parseUnifiedDiff, type UnifiedDiffLine } from './diffModel.ts'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    sessionId?: string
    turnId?: string
    filePath?: string
  }>(),
  { sessionId: '', turnId: '', filePath: '' },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

let platform: ReturnType<typeof usePlatform> | null = null
try {
  platform = usePlatform()
} catch {
  platform = null
}

const loading = ref(false)
const error = ref('')
const diffContent = ref('')

const lines = computed<UnifiedDiffLine[]>(() => parseUnifiedDiff(diffContent.value))
/** 标题只放文件名；完整路径放正文的小字里，窄屏不会被长路径撑成三四行。 */
const diffTitle = computed(() => fileBaseName(props.filePath) || props.filePath)

async function load(): Promise<void> {
  const { sessionId, turnId, filePath } = props
  if (!filePath) return
  loading.value = true
  error.value = ''
  diffContent.value = ''
  const api = platform?.apiClient
  if (!api) {
    error.value = '文件服务不可用'
    loading.value = false
    return
  }
  try {
    const res = await api.call('getFileDiff', {
      session_id: sessionId,
      turn_id: turnId,
      path: filePath,
    })
    diffContent.value = res?.diff ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

// Fetch whenever the dialog opens; refetch if the target file changes while open.
watch(
  () => [props.modelValue, props.filePath, props.turnId] as const,
  ([open, filePath], prev) => {
    if (!open) return
    const [wasOpen, prevFile] = prev ?? [false, undefined]
    if (!wasOpen || filePath !== prevFile) void load()
  },
  { immediate: true },
)
</script>

<template>
  <UiDialog
    :model-value="modelValue"
    :title="`Diff: ${diffTitle}`"
    width="80%"
    top="5vh"
    data-testid="diff-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="loading" class="broca-diff-dialog__loading" data-testid="diff-loading">加载中...</div>
    <div v-else-if="error" class="broca-diff-dialog__error" data-testid="diff-error">{{ error }}</div>
    <div v-else class="broca-diff-dialog__body">
      <p class="broca-diff-dialog__path" :title="filePath">{{ filePath }}</p>
      <div class="broca-diff-dialog__view" data-testid="diff-view">
        <div v-if="!lines.length" class="broca-diff-dialog__empty" data-testid="diff-empty">(无变更)</div>
        <div
          v-for="(line, idx) in lines"
          :key="idx"
          class="broca-diff-dialog__line"
          :class="`broca-diff-dialog__line--${line.type}`"
          data-testid="diff-line"
        >
          <span class="broca-diff-dialog__num">{{ line.lineNum ?? '' }}</span><span
            class="broca-diff-dialog__content"
            >{{ line.text }}</span
          >
        </div>
      </div>
    </div>
  </UiDialog>
</template>

<style scoped>
.broca-diff-dialog__loading,
.broca-diff-dialog__error {
  padding: var(--broca-space-6);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-diff-dialog__error {
  color: var(--broca-color-danger, #dc2626);
}
.broca-diff-dialog__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.broca-diff-dialog__path {
  margin: 0;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs, 0.75rem);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-diff-dialog__view {
  /* Diff fills are tuned for the light surface; dark themes override the three
     local vars below (see the `[data-broca-theme]` rules at the end). */
  --diff-add-bg: rgba(22, 163, 74, 0.16);
  --diff-del-bg: rgba(220, 38, 38, 0.16);
  --diff-add-accent: var(--broca-color-success, #16a34a);
  --diff-del-accent: var(--broca-color-danger, #dc2626);
  --diff-head-bg: rgba(0, 0, 0, 0.06);
  background: var(--broca-color-surface-raised, #f8f9fa);
  border: 1px solid var(--broca-color-border, #e0e0e0);
  border-radius: var(--broca-radius-sm, 4px);
  font-family: var(--broca-font-mono, 'Consolas', 'Courier New', monospace);
  font-size: 12px;
  line-height: 1.6;
  max-height: 70vh;
  overflow: auto;
}
.broca-diff-dialog__empty {
  padding: var(--broca-space-4);
  color: var(--broca-color-fg-muted);
}
.broca-diff-dialog__line {
  display: flex;
  padding: 0 8px;
  min-height: 1.6em;
  width: max-content;
  min-width: 100%;
}
.broca-diff-dialog__num {
  display: inline-block;
  width: 64px;
  flex-shrink: 0;
  text-align: right;
  color: var(--broca-color-fg-muted, #555);
  padding-right: 12px;
  user-select: none;
}
.broca-diff-dialog__content {
  white-space: pre;
  flex: 1;
  color: var(--broca-color-fg, #1a1a1a);
}
/* Left accent bar survives the flat-fill look on any surface and makes the
   added/removed lines distinguishable even when the tint reads faintly. */
.broca-diff-dialog__line--add {
  background: var(--diff-add-bg);
  box-shadow: inset 3px 0 0 var(--diff-add-accent);
}
.broca-diff-dialog__line--del {
  background: var(--diff-del-bg);
  box-shadow: inset 3px 0 0 var(--diff-del-accent);
}
.broca-diff-dialog__line--add .broca-diff-dialog__content,
.broca-diff-dialog__line--del .broca-diff-dialog__content {
  font-weight: 500;
}
.broca-diff-dialog__line--head {
  background: var(--diff-head-bg);
  font-weight: 600;
}

/* Dark surfaces swallow a 16% tint, so raise the fill opacity and keep the
   saturated token accents; the tint then clearly reads as green vs. red. */
:root[data-broca-theme='dark'] .broca-diff-dialog__view,
:root[data-broca-theme='vscode-follow'] .broca-diff-dialog__view {
  --diff-add-bg: rgba(52, 211, 153, 0.3);
  --diff-del-bg: rgba(248, 113, 113, 0.3);
  --diff-head-bg: rgba(255, 255, 255, 0.08);
}
/* 窄屏：行号栏收窄、行内边距收紧，把有限宽度尽量留给代码本身。
 * diff 的行仍保持不换行 + 横向滚动（换行会破坏 diff 行的对齐语义）。 */
@media (max-width: 640px) {
  .broca-diff-dialog__view {
    max-height: calc(100dvh - 180px);
  }
  .broca-diff-dialog__line {
    padding: 0 6px;
  }
  .broca-diff-dialog__num {
    width: 36px;
    padding-right: 6px;
  }
}
</style>
