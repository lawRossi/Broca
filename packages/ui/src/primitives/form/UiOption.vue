<script setup lang="ts">
/**
 * Declarative option partner for UiSelect. UiSelect reads label/value/disabled
 * from the vnode without mounting it, so the same markup also works standalone.
 */
import { computed, ref } from 'vue'
import { useControlState } from './context'
import type { BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

defineOptions({ name: 'UiOption' })

const props = withDefaults(
  defineProps<{
    label?: string
    value?: BrocaValue
    disabled?: boolean
    selected?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { disabled: false, selected: false },
)

const emit = defineEmits<{ select: [value: BrocaValue | undefined] }>()
const { disabled: disabledByContext, invalid, required } = useControlState(props)
const hovered = ref(false)
const focused = ref(false)
const isDisabled = computed(() => disabledByContext.value || props.disabled)
const text = computed(() => props.label ?? (props.value === undefined ? '' : String(props.value)))

const classes = computed(() => [
  {
    'ui-option--hover': hovered.value,
    'ui-option--focus': focused.value,
    'ui-option--disabled': isDisabled.value,
    'ui-option--selected': props.selected,
    'ui-option--error': invalid.value,
  },
])

function choose() {
  if (!isDisabled.value) emit('select', props.value)
}
</script>

<template>
  <span
    class="ui-option"
    :class="classes"
    role="option"
    tabindex="0"
    :aria-selected="selected ? 'true' : 'false'"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-required="required ? 'true' : undefined"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focus="focused = true"
    @blur="focused = false"
    @click="choose"
    @keydown.enter.prevent="choose"
    @keydown.space.prevent="choose"
    >{{ text }}</span
  >
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-option {
  display: block;
  padding: var(--broca-space-2) var(--broca-space-3);
  border-radius: var(--broca-radius-sm);
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
}
.ui-option--hover {
  background: var(--broca-color-surface-raised);
}
.ui-option--focus {
  outline: none;
  box-shadow: var(--broca-focus-ring);
}
.ui-option--selected {
  background: var(--broca-color-primary-soft);
  color: var(--broca-color-primary-strong);
}
.ui-option--disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ui-option--error {
  border: 1px solid var(--broca-color-danger);
}
</style>
