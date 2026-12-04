<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, provide, ref } from 'vue'
import { formContextKey, formItemContextKey, isEmptyValue, nextId } from './context'
import type { ErrorState, FormItemContext, LabelPosition } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    label?: string
    prop?: string
    required?: boolean
    disabled?: boolean
    error?: ErrorState
    labelWidth?: string
    labelPosition?: LabelPosition
  }>(),
  { label: '', required: false },
)

const form = inject(formContextKey, null)
const id = nextId('ui-form-item')
const errorId = `${id}-error`
const controlId = ref(`${id}-control`)
const localInvalid = ref(false)
const localMessage = ref('')
const hovered = ref(false)
const focused = ref(false)
const invalid = computed(() => Boolean(props.error) || localInvalid.value)
const message = computed(() => {
  if (typeof props.error === 'string') return props.error
  if (localMessage.value) return localMessage.value
  if (!invalid.value) return ''
  return props.required ? `${props.label || 'This field'} is required` : 'Invalid value'
})
const disabled = computed(() => Boolean(props.disabled) || Boolean(form?.disabled.value))
const position = computed(() => props.labelPosition ?? form?.labelPosition.value ?? 'top')
const resolvedLabelWidth = computed(() => props.labelWidth || form?.labelWidth.value || '')
const classes = computed(() => [
  `ui-form-item--${position.value}`,
  {
    'ui-form-item--hover': hovered.value,
    'ui-form-item--focus': focused.value,
    'ui-form-item--disabled': disabled.value,
    'ui-form-item--error': invalid.value,
  },
])

function setInvalid(value: boolean, text?: string) {
  localInvalid.value = value
  localMessage.value = text ?? ''
}
function validate(): boolean {
  if (!props.required) return !invalid.value
  if (form) {
    const value = form.getModelValue(props.prop ?? '')
    if (isEmptyValue(value)) {
      setInvalid(true, `${props.label || 'This field'} is required`)
      return false
    }
  }
  if (invalid.value && !props.error) setInvalid(false)
  return true
}
function reset() {
  setInvalid(false)
}

const itemContext: FormItemContext = {
  id,
  errorId,
  label: computed(() => props.label),
  required: computed(() => Boolean(props.required)),
  disabled,
  invalid,
  message,
  controlId,
  setInvalid,
}
provide(formItemContextKey, itemContext)
onMounted(() => form?.registerItem({ id, validate, reset }))
onUnmounted(() => form?.unregisterItem(id))
defineExpose({ validate, reset })
</script>

<template>
  <div
    class="ui-form-item"
    :class="classes"
    :aria-invalid="invalid ? 'true' : undefined"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <label
      v-if="label"
      :for="controlId"
      class="ui-form-item__label"
      :style="resolvedLabelWidth ? { width: resolvedLabelWidth } : undefined"
    >
      {{ label }}<span v-if="required" class="ui-form-item__required" aria-hidden="true"> *</span>
    </label>
    <div class="ui-form-item__content">
      <slot />
      <p v-if="invalid && message" :id="errorId" class="ui-form-item__error" role="alert">{{ message }}</p>
    </div>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-form-item {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.ui-form-item--left,
.ui-form-item--right {
  flex-direction: row;
  align-items: flex-start;
}
.ui-form-item--right .ui-form-item__label {
  text-align: right;
}
.ui-form-item__label {
  color: var(--broca-color-fg);
  font-weight: var(--broca-font-medium);
  font-size: var(--broca-text-sm);
}
.ui-form-item--left .ui-form-item__label,
.ui-form-item--right .ui-form-item__label {
  flex: none;
  padding: var(--broca-space-2) var(--broca-space-3) 0 0;
}
.ui-form-item__required {
  color: var(--broca-color-danger);
}
.ui-form-item__content {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  flex: 1;
  min-width: 0;
}
.ui-form-item--focus .ui-form-item__label {
  color: var(--broca-color-focus);
}
.ui-form-item--disabled {
  opacity: 0.7;
}
.ui-form-item--error .ui-form-item__label {
  color: var(--broca-color-danger);
}
.ui-form-item__error {
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
