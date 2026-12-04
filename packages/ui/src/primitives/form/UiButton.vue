<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Component } from 'vue'
import { useControlState } from './context'
import type { BrocaSize, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    type?: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info'
    size?: BrocaSize
    nativeType?: 'button' | 'submit' | 'reset'
    loading?: boolean
    plain?: boolean
    link?: boolean
    text?: boolean
    circle?: boolean
    icon?: Component
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  {
    type: 'default',
    size: 'default',
    nativeType: 'button',
  },
)

const emit = defineEmits<{ click: [event: MouseEvent] }>()

const { disabled: isDisabledByForm, invalid, required } = useControlState(props)
const hovered = ref(false)
const focused = ref(false)
const isDisabled = computed(() => isDisabledByForm.value || props.loading)

const classes = computed(() => [
  `ui-button--${props.type}`,
  `ui-button--${props.size}`,
  {
    'ui-button--hover': hovered.value,
    'ui-button--focus': focused.value,
    'ui-button--disabled': isDisabled.value,
    'ui-button--loading': props.loading,
    'ui-button--plain': props.plain,
    'ui-button--link': props.link,
    'ui-button--text': props.text,
    'ui-button--circle': props.circle,
    'ui-button--error': invalid.value,
  },
])

function onClick(event: MouseEvent) {
  if (isDisabled.value) return
  emit('click', event)
}
</script>

<template>
  <button
    :type="nativeType"
    class="ui-button"
    :class="classes"
    :disabled="isDisabled"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :aria-busy="loading ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-required="required ? 'true' : undefined"
    @click="onClick"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focus="focused = true"
    @blur="focused = false"
  >
    <span v-if="loading" class="ui-button__spinner" aria-hidden="true" />
    <component :is="icon" v-else-if="icon" class="ui-button__icon" :size="14" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-2);
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-2) var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font: var(--broca-font-medium) var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
  transition:
    background var(--broca-transition-fast),
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast),
    color var(--broca-transition-fast);
}
.ui-button--small {
  min-height: 28px;
  padding: var(--broca-space-1) var(--broca-space-2);
  font-size: var(--broca-text-xs);
}
.ui-button--large {
  min-height: 48px;
  padding: var(--broca-space-3) var(--broca-space-6);
  font-size: var(--broca-text-base);
}
.ui-button--primary,
.ui-button--success,
.ui-button--warning,
.ui-button--danger,
.ui-button--info {
  border-color: transparent;
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast);
}
.ui-button--success {
  background: var(--broca-color-success);
}
.ui-button--warning {
  background: var(--broca-color-warning);
}
.ui-button--danger {
  background: var(--broca-color-danger);
}
.ui-button--info {
  background: var(--broca-color-info);
}
.ui-button--plain,
.ui-button--link,
.ui-button--text {
  border-color: transparent;
  background: transparent;
  color: var(--broca-color-primary);
}
.ui-button--link.ui-button--hover {
  text-decoration: underline;
}
.ui-button--circle {
  border-radius: var(--broca-radius-full);
  padding: var(--broca-space-2);
}
.ui-button--hover:not(.ui-button--disabled) {
  border-color: var(--broca-color-primary-strong);
  background: var(--broca-color-primary-soft);
  color: var(--broca-color-primary-strong);
}
.ui-button--primary.ui-button--hover:not(.ui-button--disabled),
.ui-button--success.ui-button--hover:not(.ui-button--disabled),
.ui-button--warning.ui-button--hover:not(.ui-button--disabled),
.ui-button--danger.ui-button--hover:not(.ui-button--disabled),
.ui-button--info.ui-button--hover:not(.ui-button--disabled) {
  filter: brightness(0.94);
  color: var(--broca-color-primary-contrast);
}
.ui-button--focus:not(.ui-button--disabled) {
  outline: none;
  box-shadow: var(--broca-focus-ring);
}
.ui-button--disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.ui-button--error {
  border-color: var(--broca-color-danger);
}
.ui-button--error.ui-button--hover:not(.ui-button--disabled) {
  background: transparent;
  color: var(--broca-color-danger);
}
.ui-button__spinner {
  width: 1em;
  height: 1em;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--broca-radius-full);
  animation: ui-button-spin 0.7s linear infinite;
}
@keyframes ui-button-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
