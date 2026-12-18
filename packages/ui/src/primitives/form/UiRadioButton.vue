<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { nextId, radioGroupContextKey, useControlState } from './context'
import type { BrocaSize, BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    value?: BrocaValue
    modelValue?: boolean
    name?: string
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: BrocaValue | boolean]
  change: [value: BrocaValue | boolean]
}>()

const group = inject(radioGroupContextKey, null)
const { disabled: disabledByContext, invalid, required, describedBy, message } = useControlState(props)
const generatedName = nextId('ui-radio-button')
const hovered = ref(false)
const focused = ref(false)
const inGroup = computed(() => group !== null && props.value !== undefined)
const isDisabled = computed(() => disabledByContext.value || Boolean(group?.disabled.value))
const checked = computed(() => (inGroup.value ? group!.isChecked(props.value) : Boolean(props.modelValue)))
const resolvedName = computed(() => props.name || group?.name.value || generatedName)
const classes = computed(() => [
  `ui-radio-button--${props.size}`,
  {
    'ui-radio-button--hover': hovered.value,
    'ui-radio-button--focus': focused.value,
    'ui-radio-button--checked': checked.value,
    'ui-radio-button--disabled': isDisabled.value,
    'ui-radio-button--error': invalid.value,
  },
])

function activate() {
  if (isDisabled.value) return
  if (inGroup.value) {
    group!.choose(props.value!)
    return
  }
  const value: BrocaValue | boolean = props.value ?? !props.modelValue
  emit('update:modelValue', value)
  emit('change', value)
}
</script>

<template>
  <label
    class="ui-radio-button"
    :class="classes"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
  >
    <input
      class="ui-radio-button__native"
      type="radio"
      role="radio"
      :name="resolvedName"
      :value="value"
      :checked="checked"
      :disabled="isDisabled"
      :aria-checked="checked ? 'true' : 'false'"
      :aria-disabled="isDisabled ? 'true' : undefined"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-required="required ? 'true' : undefined"
      :aria-describedby="describedBy"
      @change="activate"
      @keydown.enter.prevent="activate"
      @keydown.space.prevent="activate"
      @focus="focused = true"
      @blur="focused = false"
    />
    <span class="ui-radio-button__label"><slot /></span>
    <span v-if="invalid && message" class="ui-radio-button__error" role="alert">{{ message }}</span>
  </label>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-radio-button {
  /* 见 UiCheckbox：原生 input 是 absolute，必须由根节点兜住包含块，否则逃出滚动容器。 */
  position: relative;
  display: inline-flex;
  align-items: center;
  min-height: var(--broca-touch-min);
}
.ui-radio-button__native {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.ui-radio-button__label {
  display: inline-flex;
  align-items: center;
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-1) var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
  transition:
    background var(--broca-transition-fast),
    border-color var(--broca-transition-fast);
}
.ui-radio-button--small .ui-radio-button__label {
  min-height: 28px;
  font-size: var(--broca-text-xs);
}
.ui-radio-button--large .ui-radio-button__label {
  min-height: 48px;
  font-size: var(--broca-text-base);
}
.ui-radio-button--hover .ui-radio-button__label {
  border-color: var(--broca-color-primary-strong);
}
.ui-radio-button--focus .ui-radio-button__label {
  box-shadow: var(--broca-focus-ring);
}
.ui-radio-button--checked .ui-radio-button__label {
  border-color: var(--broca-color-primary);
  background: var(--broca-color-primary-soft);
  color: var(--broca-color-primary-strong);
  font-weight: var(--broca-font-medium);
}
.ui-radio-button--disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ui-radio-button--error .ui-radio-button__label {
  border-color: var(--broca-color-danger);
}
.ui-radio-button__error {
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
