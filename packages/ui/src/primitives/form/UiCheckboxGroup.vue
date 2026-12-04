<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { checkboxGroupContextKey, useControlState, valueEquals } from './context'
import type { BrocaSize, BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: BrocaValue[]
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: BrocaValue[]]
  change: [value: BrocaValue[]]
}>()

const { disabled, invalid, required, describedBy, message } = useControlState(props)
const hovered = ref(false)
const focused = ref(false)
const values = computed<readonly BrocaValue[]>(() => (Array.isArray(props.modelValue) ? props.modelValue : []))
const classes = computed(() => [
  `ui-checkbox-group--${props.size}`,
  {
    'ui-checkbox-group--hover': hovered.value,
    'ui-checkbox-group--focus': focused.value,
    'ui-checkbox-group--disabled': disabled.value,
    'ui-checkbox-group--error': invalid.value,
  },
])

function isChecked(value: BrocaValue | undefined) {
  return value !== undefined && values.value.some((current) => valueEquals(current, value))
}
function toggle(value: BrocaValue) {
  if (disabled.value) return
  const next = isChecked(value)
    ? values.value.filter((current) => !valueEquals(current, value))
    : [...values.value, value]
  emit('update:modelValue', next)
  emit('change', next)
}
provide(checkboxGroupContextKey, { values, disabled, isChecked, toggle })
</script>

<template>
  <div
    class="ui-checkbox-group"
    :class="classes"
    role="group"
    :aria-disabled="disabled ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-required="required ? 'true' : undefined"
    :aria-describedby="describedBy"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <slot />
    <p v-if="invalid && message" class="ui-checkbox-group__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-checkbox-group {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.ui-checkbox-group--focus {
  outline: none;
}
.ui-checkbox-group--disabled {
  opacity: 0.65;
}
.ui-checkbox-group__error {
  width: 100%;
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
