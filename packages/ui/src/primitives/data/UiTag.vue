<script setup lang="ts">
withDefaults(
  defineProps<{
    type?: 'primary' | 'success' | 'warning' | 'danger' | 'info'
    size?: 'small' | 'default' | 'large'
    effect?: 'light' | 'dark' | 'plain'
    closable?: boolean
  }>(),
  { type: 'primary', size: 'default', effect: 'light', closable: false },
)
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <span class="ui-tag" :class="[`ui-tag--${type}`, `ui-tag--${size}`, `ui-tag--${effect}`]" role="status">
    <slot />
    <button v-if="closable" type="button" aria-label="Remove tag" @click="emit('close')">×</button>
  </span>
</template>

<style scoped>
.ui-tag {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-1) var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  font-size: var(--broca-text-sm);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
}
.ui-tag--primary {
  border-color: var(--broca-color-primary);
}
.ui-tag--success {
  border-color: var(--broca-color-success);
}
.ui-tag--warning {
  border-color: var(--broca-color-warning);
}
.ui-tag--danger {
  border-color: var(--broca-color-danger);
}
.ui-tag--info {
  border-color: var(--broca-color-info);
}
.ui-tag--dark {
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast);
}
.ui-tag--plain {
  background: transparent;
}
.ui-tag--small {
  font-size: var(--broca-text-xs);
}
.ui-tag--large {
  font-size: var(--broca-text-base);
}
.ui-tag button {
  min-width: var(--broca-touch-min);
  min-height: var(--broca-touch-min);
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
</style>
