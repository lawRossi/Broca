<script setup lang="ts">
import { computed } from 'vue'
import { UiButton, UiDialog, UiInput } from '@broca/ui'
import { validateConfigText } from './extensionConfigText.ts'
import type { ExtensionConfigEditorState } from './extensionConfigText.ts'

/**
 * Task 2.2 — 扩展配置文件编辑器（哑视图：只收发 props/emits，不 fetch、不校验后再请求）。
 *
 * 状态全部由 `useSettingsWorkspace` 持有（Task 2.3），这里只负责「把 state 画出来」：
 * 路径只读展示（让用户知道改的是哪个文件）、textarea 编原文、内联错误、三个按钮。
 * 「保存」始终可点（除非正在保存）：内容非法时不发请求，但把**原因**内联显示出来 ——
 * 一个点不动的按钮只会让用户猜「为什么不能保存」。校验与拦截都在 `useSettingsWorkspace`。
 *
 * 沿用 `UiDialog` + `UiInput type="textarea"`：`packages/ui` 是零运行时依赖包
 * （`pnpm verify:arch` 强校验），不能引入 monaco / codemirror。
 */
const props = defineProps<{
  state: ExtensionConfigEditorState | null
}>()

const emit = defineEmits<{
  close: []
  'update:content': [value: string]
  save: []
  format: []
}>()

const canSave = computed(() => props.state !== null && !props.state.saving)
const canFormat = computed(() => canSave.value && validateConfigText(props.state?.content ?? '') === null)
</script>

<template>
  <UiDialog
    :model-value="state !== null"
    :title="`配置 · ${state?.name ?? ''}`"
    width="46rem"
    top="8vh"
    @close="emit('close')"
  >
    <div class="extension-config">
      <p class="extension-config__path" data-testid="extension-config-path">{{ state?.path }}</p>
      <UiInput
        type="textarea"
        :rows="16"
        :model-value="state?.content ?? ''"
        spellcheck="false"
        data-testid="extension-config-textarea"
        @update:model-value="(value: string) => emit('update:content', value)"
      />
      <p v-if="state?.error" class="extension-config__error" data-testid="extension-config-error">
        {{ state.error }}
      </p>
    </div>

    <template #footer>
      <UiButton size="small" :disabled="!canFormat" data-testid="extension-config-format" @click="emit('format')">
        格式化
      </UiButton>
      <UiButton size="small" data-testid="extension-config-cancel" @click="emit('close')">取消</UiButton>
      <UiButton
        type="primary"
        size="small"
        :loading="state?.saving"
        :disabled="!canSave"
        data-testid="extension-config-save"
        @click="emit('save')"
      >
        保存
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.extension-config {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.extension-config__path {
  margin: 0;
  font: var(--broca-text-xs) / 1.5 var(--broca-font-mono, var(--broca-font-sans));
  color: var(--broca-color-fg-muted);
  word-break: break-all;
}
.extension-config__error {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-danger);
}
</style>
