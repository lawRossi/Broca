<script setup lang="ts">
import type { ToastType } from './toast.ts'

withDefaults(defineProps<{ message: string; type?: ToastType }>(), { type: 'info' })
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div
    class="ui-toast"
    :class="`ui-toast--${type}`"
    role="status"
    :aria-live="type === 'error' ? 'assertive' : 'polite'"
  >
    <span class="ui-toast__marker" aria-hidden="true" />
    <span class="ui-toast__message">{{ message }}</span>
    <button type="button" class="ui-toast__close" aria-label="Dismiss notification" @click="emit('close')">×</button>
  </div>
</template>

<style scoped>
.ui-toast {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  box-shadow: var(--broca-shadow-md);
}
.ui-toast__marker {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: var(--broca-radius-full);
  background: var(--broca-color-info);
}
.ui-toast--success .ui-toast__marker {
  background: var(--broca-color-success);
}
.ui-toast--warning .ui-toast__marker {
  background: var(--broca-color-warning);
}
.ui-toast--error .ui-toast__marker {
  background: var(--broca-color-danger);
}
.ui-toast__close {
  min-width: var(--broca-touch-min);
  min-height: var(--broca-touch-min);
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
}
</style>
