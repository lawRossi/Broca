<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Component } from 'vue'
import { useControlState } from './context'
import type { BrocaSize, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: string | number
    type?: string
    placeholder?: string
    rows?: number
    autosize?: boolean | { minRows?: number; maxRows?: number }
    maxlength?: number
    showWordLimit?: boolean
    clearable?: boolean
    showPassword?: boolean
    prefixIcon?: Component
    readonly?: boolean
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  {
    type: 'text',
    size: 'default',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  input: [value: string]
  change: [value: string]
  focus: [event: FocusEvent]
  blur: [event: FocusEvent]
  clear: []
}>()

const { disabled, invalid, required, controlId, describedBy, message } = useControlState(props)
const inputEl = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const hovered = ref(false)
const focused = ref(false)
const passwordVisible = ref(false)

const currentValue = computed(() =>
  props.modelValue === undefined || props.modelValue === null ? '' : String(props.modelValue),
)
const isTextarea = computed(() => props.type === 'textarea')
const resolvedType = computed(() => {
  if (isTextarea.value) return 'textarea'
  if (props.showPassword) return passwordVisible.value ? 'text' : 'password'
  return props.type
})
const textareaRows = computed(() => {
  if (typeof props.autosize === 'object') return props.autosize.minRows ?? props.rows ?? 2
  return props.rows ?? 2
})
const textareaStyle = computed<Record<string, string>>(() => {
  if (typeof props.autosize !== 'object') return {}
  const style: Record<string, string> = {}
  if (props.autosize.minRows) style.minHeight = `${props.autosize.minRows * 1.5}em`
  if (props.autosize.maxRows) style.maxHeight = `${props.autosize.maxRows * 1.5}em`
  return style
})
const hasValue = computed(() => currentValue.value.length > 0)
const classes = computed(() => [
  `ui-input--${props.size}`,
  {
    'ui-input--hover': hovered.value,
    'ui-input--focus': focused.value,
    'ui-input--disabled': disabled.value,
    'ui-input--readonly': Boolean(props.readonly),
    'ui-input--error': invalid.value,
    'ui-input--textarea': isTextarea.value,
  },
])

function valueFrom(event: Event): string {
  return (event.target as HTMLInputElement | HTMLTextAreaElement).value
}
function onInput(event: Event) {
  if (disabled.value || props.readonly) return
  const value = valueFrom(event)
  emit('update:modelValue', value)
  emit('input', value)
}
function onChange(event: Event) {
  if (disabled.value || props.readonly) return
  emit('change', valueFrom(event))
}
function onFocus(event: FocusEvent) {
  focused.value = true
  emit('focus', event)
}
function onBlur(event: FocusEvent) {
  focused.value = false
  emit('blur', event)
}
function clear() {
  emit('update:modelValue', '')
  emit('input', '')
  emit('change', '')
  emit('clear')
  focus()
}
function focus() {
  inputEl.value?.focus()
}
function blur() {
  inputEl.value?.blur()
}
defineExpose({ focus, blur })
</script>

<template>
  <div
    class="ui-input"
    :class="classes"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <div class="ui-input__control">
      <component :is="prefixIcon" v-if="prefixIcon" class="ui-input__prefix" :size="14" aria-hidden="true" />
      <textarea
        v-if="isTextarea"
        :id="controlId"
        ref="inputEl"
        class="ui-input__native"
        :value="currentValue"
        :placeholder="placeholder"
        :rows="textareaRows"
        :style="textareaStyle"
        :maxlength="maxlength"
        :disabled="disabled"
        :readonly="readonly"
        :aria-disabled="disabled ? 'true' : undefined"
        :aria-invalid="invalid ? 'true' : undefined"
        :aria-required="required ? 'true' : undefined"
        :aria-describedby="describedBy"
        @input="onInput"
        @change="onChange"
        @focus="onFocus"
        @blur="onBlur"
      />
      <input
        v-else
        :id="controlId"
        ref="inputEl"
        class="ui-input__native"
        :type="resolvedType"
        :value="currentValue"
        :placeholder="placeholder"
        :maxlength="maxlength"
        :disabled="disabled"
        :readonly="readonly"
        :aria-disabled="disabled ? 'true' : undefined"
        :aria-invalid="invalid ? 'true' : undefined"
        :aria-required="required ? 'true' : undefined"
        :aria-describedby="describedBy"
        @input="onInput"
        @change="onChange"
        @focus="onFocus"
        @blur="onBlur"
      />
      <button
        v-if="clearable && hasValue && !disabled && !readonly"
        type="button"
        class="ui-input__clear"
        aria-label="Clear input"
        @click="clear"
      >
        ×
      </button>
      <button
        v-if="showPassword && !isTextarea"
        type="button"
        class="ui-input__password"
        :aria-label="passwordVisible ? 'Hide password' : 'Show password'"
        :aria-pressed="passwordVisible ? 'true' : 'false'"
        @click="passwordVisible = !passwordVisible"
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
          <circle cx="12" cy="12" r="3" />
          <line v-if="passwordVisible" x1="3" y1="21" x2="21" y2="3" />
        </svg>
      </button>
    </div>
    <span v-if="showWordLimit && maxlength" class="ui-input__count">{{ currentValue.length }}/{{ maxlength }}</span>
    <p v-if="invalid && message" class="ui-input__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-input {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.ui-input__control {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: var(--broca-touch-min);
  padding: 0 var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
.ui-input--small .ui-input__control {
  min-height: 28px;
}
.ui-input--large .ui-input__control {
  min-height: 48px;
}
.ui-input--textarea .ui-input__control {
  align-items: stretch;
  padding: var(--broca-space-2) var(--broca-space-3);
}
.ui-input--hover .ui-input__control {
  border-color: var(--broca-color-primary-strong);
}
.ui-input--focus .ui-input__control {
  border-color: var(--broca-color-focus);
  box-shadow: var(--broca-focus-ring);
  outline: none;
}
.ui-input--disabled .ui-input__control {
  background: var(--broca-color-surface-raised);
  opacity: 0.65;
  cursor: not-allowed;
}
/* 只读：视觉上与可编辑区分（灰底、默认光标、不响应 hover 高亮），但文字仍可选中复制 */
.ui-input--readonly .ui-input__control {
  background: var(--broca-color-surface-raised);
  cursor: default;
}
.ui-input--readonly .ui-input__native {
  cursor: default;
  color: var(--broca-color-fg-muted);
  resize: none;
}
.ui-input--readonly.ui-input--hover .ui-input__control {
  border-color: var(--broca-color-border);
}
.ui-input--error .ui-input__control {
  border-color: var(--broca-color-danger);
}
.ui-input--error.ui-input--focus .ui-input__control {
  box-shadow: var(--broca-focus-ring);
}
.ui-input__native {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  font: var(--broca-text-sm) / 1.5 var(--broca-font-sans);
  resize: vertical;
}
.ui-input__native::placeholder {
  color: var(--broca-color-fg-muted);
}
.ui-input__clear,
.ui-input__password {
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  font-size: var(--broca-text-sm);
  padding: var(--broca-space-1);
}
.ui-input__password {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
@media (hover: hover) {
  .ui-input__password:hover {
    color: var(--broca-color-fg);
  }
}
.ui-input__prefix {
  color: var(--broca-color-fg-muted);
}
.ui-input__count {
  align-self: flex-end;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.ui-input__error {
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
