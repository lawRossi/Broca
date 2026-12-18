<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ConfirmRequest } from './confirm.ts'
import { focusFirst, trapTab } from './focus.ts'

const props = defineProps<{ request: ConfirmRequest }>()
const emit = defineEmits<{ resolve: [result: boolean] }>()

const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null

watch(
  () => props.request.id,
  async () => {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    await nextTick()
    if (panel.value) focusFirst(panel.value)
  },
  { immediate: true },
)

onBeforeUnmount(() => previousFocus?.focus())

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation()
    emit('resolve', false)
  } else if (panel.value) {
    trapTab(panel.value, event)
  }
}
</script>

<template>
  <div class="ui-overlay ui-confirm-overlay" @keydown="onKeydown">
    <div
      ref="panel"
      class="ui-confirm"
      role="alertdialog"
      aria-modal="true"
      :aria-label="request.title"
      :aria-describedby="`ui-confirm-message-${request.id}`"
    >
      <h2>{{ request.title }}</h2>
      <p :id="`ui-confirm-message-${request.id}`">{{ request.message }}</p>
      <div class="ui-confirm__actions">
        <button type="button" @click="emit('resolve', false)">{{ request.cancelText }}</button>
        <button type="button" class="ui-confirm__accept" @click="emit('resolve', true)">
          {{ request.confirmText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ui-confirm-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--broca-color-overlay);
  z-index: 1300;
}
.ui-confirm {
  /* 同上：`width` 是外尺寸，padding + border 不能额外加出去（webview 里会宽 34px）。 */
  box-sizing: border-box;
  width: min(420px, 90vw);
  padding: var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  box-shadow: var(--broca-shadow-lg);
}
.ui-confirm__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--broca-space-2);
  margin-top: var(--broca-space-4);
}
.ui-confirm__actions button {
  min-height: var(--broca-touch-min);
  padding: 0 var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  cursor: pointer;
}
.ui-confirm__actions button.ui-confirm__accept {
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast);
}
</style>
