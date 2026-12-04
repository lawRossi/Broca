<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { UiButton, UiDialog, UiIcon, UiInput } from '@broca/ui'

/**
 * Shared Agent 提问弹窗 — 布局/文案与 `main` 分支 Web 版一致：
 * ❓ + 问题正文、快捷回答卡片（名称 + 说明 + 箭头）、自定义回答（Ctrl+Enter 提交）、
 * 取消（回传空答案表示不回答）/ 提交（空内容禁用）。Web 与 VS Code 共用同一实现。
 *
 * 与 `main` 分支的 `el-dialog` 保持一致的行为：非模态 + 可拖拽 + 不响应 Esc/遮罩关闭。
 */
const props = withDefaults(
  defineProps<{
    visible: boolean
    question: string
    options?: readonly { name: string; description: string }[]
    requestId?: string
    /** 移动端：宽度 90%、输入框 2 行、字号 16px（避免 iOS 聚焦自动放大）。 */
    mobile?: boolean
  }>(),
  { options: () => [], mobile: false },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  answer: [value: string]
}>()

const answer = ref('')
const width = computed(() => (props.mobile ? '90%' : '520px'))
const hasOptions = computed(() => props.options.length > 0)
const canSubmit = computed(() => answer.value.trim().length > 0)

watch(
  () => props.visible,
  (open) => {
    if (!open) answer.value = ''
  },
)

function finish(value: string): void {
  emit('answer', value)
  emit('update:visible', false)
  answer.value = ''
}

function submit(): void {
  if (!canSubmit.value) return
  finish(answer.value.trim())
}

/** 取消 = 回传空答案（与 `main` 分支 Web 版 `submitAnswer('')` 一致）。 */
function cancel(): void {
  finish('')
}

function choose(name: string): void {
  finish(name)
}
</script>

<template>
  <UiDialog
    :model-value="visible"
    title="Agent 提问"
    :width="width"
    :show-close="false"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :modal="false"
    align-center
    draggable
    data-testid="agent-query-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="broca-agent-query">
      <div class="broca-agent-query__head">
        <div class="broca-agent-query__icon" aria-hidden="true">❓</div>
        <div class="broca-agent-query__question" role="alert">{{ question }}</div>
      </div>

      <section v-if="hasOptions" class="broca-agent-query__section broca-agent-query__section--options">
        <p class="broca-agent-query__label">快捷回答:</p>
        <div class="broca-agent-query__options">
          <button
            v-for="(option, index) in options"
            :key="option.name"
            type="button"
            class="broca-agent-query__option"
            :data-testid="`agent-query-option-${index}`"
            @click="choose(option.name)"
          >
            <span class="broca-agent-query__option-text">
              <span class="broca-agent-query__option-name">{{ option.name }}</span>
              <span v-if="option.description" class="broca-agent-query__option-desc">{{ option.description }}</span>
            </span>
            <UiIcon name="ArrowRight" class="broca-agent-query__option-arrow" :size="14" aria-hidden="true" />
          </button>
        </div>
      </section>

      <section class="broca-agent-query__section">
        <p class="broca-agent-query__label">自定义回答:</p>
        <UiInput
          v-model="answer"
          type="textarea"
          :rows="mobile ? 2 : 3"
          placeholder="输入你的回答... (Ctrl+Enter 提交)"
          aria-label="自定义回答"
          data-testid="agent-query-input"
          @keydown.ctrl.enter.prevent="submit"
        />
      </section>
    </div>
    <template #footer>
      <UiButton data-testid="agent-query-cancel" @click="cancel">取消</UiButton>
      <UiButton type="primary" :disabled="!canSubmit" data-testid="agent-query-submit" @click="submit">提交</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-agent-query {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-agent-query__head {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-3);
}
.broca-agent-query__icon {
  font-size: 1.875rem;
  line-height: 1;
  flex-shrink: 0;
}
.broca-agent-query__question {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: break-word;
  font-size: var(--broca-text-sm);
  line-height: 1.5;
  color: var(--broca-color-fg);
}
.broca-agent-query__section {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-agent-query__label {
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg);
}
.broca-agent-query__options {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-agent-query__option {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--broca-space-2);
  min-height: 52px;
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--broca-transition-fast),
    background var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-agent-query__option:hover {
    border-color: var(--broca-color-primary);
    background: var(--broca-color-primary-soft);
    box-shadow: var(--broca-shadow-sm);
  }
}
.broca-agent-query__option:focus-visible {
  outline: var(--broca-focus-ring);
}
.broca-agent-query__option-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.broca-agent-query__option-name {
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
  color: var(--broca-color-fg);
  word-break: break-word;
  overflow-wrap: break-word;
}
.broca-agent-query__option-desc {
  margin-top: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  word-break: break-word;
  overflow-wrap: break-word;
}
.broca-agent-query__option-arrow {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--broca-color-fg-muted);
  transition:
    color var(--broca-transition-fast),
    transform var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-agent-query__option:hover .broca-agent-query__option-arrow {
    color: var(--broca-color-primary);
    transform: translateX(2px);
  }
}
/* iOS Safari 对 < 16px 的 textarea 聚焦时会自动放大页面 */
.broca-agent-query :deep(.ui-input__native) {
  font-size: var(--broca-text-base);
}
</style>
