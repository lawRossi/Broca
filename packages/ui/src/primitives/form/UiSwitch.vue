<script setup lang="ts">
import { computed, ref } from 'vue'
import { useControlState } from './context'
import type { BrocaSize, ErrorState } from './context'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { modelValue: false, size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

const { disabled: disabledByContext, invalid, required, controlId, describedBy } = useControlState(props)
const hovered = ref(false)
const focused = ref(false)
const isDisabled = computed(() => disabledByContext.value)
const isOn = computed(() => Boolean(props.modelValue))
const classes = computed(() => [
  `ui-switch--${props.size}`,
  {
    'ui-switch--on': isOn.value,
    'ui-switch--hover': hovered.value,
    'ui-switch--focus': focused.value,
    'ui-switch--disabled': isDisabled.value,
    'ui-switch--error': invalid.value,
  },
])

function toggle() {
  if (isDisabled.value) return
  const value = !isOn.value
  emit('update:modelValue', value)
  emit('change', value)
}
</script>

<template>
  <button
    :id="controlId"
    type="button"
    class="ui-switch"
    :class="classes"
    role="switch"
    :aria-checked="isOn ? 'true' : 'false'"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-required="required ? 'true' : undefined"
    :aria-describedby="describedBy"
    :disabled="isDisabled"
    @click="toggle"
    @keydown.enter.prevent="toggle"
    @keydown.space.prevent="toggle"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focus="focused = true"
    @blur="focused = false"
  >
    <span class="ui-switch__thumb" aria-hidden="true" />
  </button>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-switch {
  box-sizing: border-box;
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  width: 40px;
  height: 22px;
  min-height: 0;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--broca-color-border, #cdd3dc);
  cursor: pointer;
  transition: background var(--broca-transition-fast, 0.15s ease);
}
.ui-switch--small {
  width: 34px;
  height: 20px;
}
.ui-switch--large {
  width: 48px;
  height: 26px;
}
.ui-switch--on {
  background: var(--broca-color-primary, #3b82f6);
}
.ui-switch--hover:not(.ui-switch--disabled) {
  background: var(--broca-color-border-strong, #b6bdc7);
}
.ui-switch--on.ui-switch--hover:not(.ui-switch--disabled) {
  background: var(--broca-color-primary-strong, #2563eb);
}
.ui-switch:focus {
  outline: none;
}
.ui-switch:focus-visible {
  box-shadow: var(--broca-focus-ring);
}
.ui-switch--disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ui-switch--error {
  box-shadow: 0 0 0 1px var(--broca-color-danger, #ef4444);
}
.ui-switch__thumb {
  box-sizing: border-box;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.25),
    0 0 0 0.5px rgba(15, 23, 42, 0.06);
  transition: transform var(--broca-transition-fast, 0.15s ease);
}
.ui-switch--small .ui-switch__thumb {
  width: 16px;
  height: 16px;
}
.ui-switch--large .ui-switch__thumb {
  width: 22px;
  height: 22px;
}
/* Travel = track inner width − thumb width (border-box, 2px padding each side). */
.ui-switch--on .ui-switch__thumb {
  transform: translateX(18px);
}
.ui-switch--small.ui-switch--on .ui-switch__thumb {
  transform: translateX(14px);
}
.ui-switch--large.ui-switch--on .ui-switch__thumb {
  transform: translateX(22px);
}
</style>
