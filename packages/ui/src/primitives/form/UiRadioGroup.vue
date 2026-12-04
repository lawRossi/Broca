<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { nextId, radioGroupContextKey, useControlState, valueEquals } from './context'
import type { BrocaSize, BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: BrocaValue | null
    name?: string
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: BrocaValue]
  change: [value: BrocaValue]
}>()

const { disabled, invalid, required, describedBy, message } = useControlState(props)
const generatedName = nextId('ui-radio-group')
const resolvedName = computed(() => props.name || generatedName)
const hovered = ref(false)
const focused = ref(false)
const selected = computed<BrocaValue | undefined>(() => {
  const value = props.modelValue
  return value === null || value === undefined || value === '' ? undefined : value
})
const classes = computed(() => [
  `ui-radio-group--${props.size}`,
  {
    'ui-radio-group--hover': hovered.value,
    'ui-radio-group--focus': focused.value,
    'ui-radio-group--disabled': disabled.value,
    'ui-radio-group--error': invalid.value,
  },
])

function isChecked(value: BrocaValue | undefined) {
  return valueEquals(selected.value, value)
}
function choose(value: BrocaValue) {
  if (disabled.value || isChecked(value)) return
  emit('update:modelValue', value)
  emit('change', value)
}
function onKeydown(event: KeyboardEvent) {
  if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
  event.preventDefault()
  const radios = Array.from(
    (event.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>(
      '[role="radio"]:not([aria-disabled="true"])',
    ),
  )
  if (!radios.length) return
  const target = event.target as HTMLElement | null
  const focusedIndex = radios.findIndex((radio) => radio === target || radio === document.activeElement)
  const checkedIndex = radios.findIndex((radio) => radio.checked)
  const current = focusedIndex >= 0 ? focusedIndex : checkedIndex
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
  const next = radios[(current + step + radios.length) % radios.length]!
  next.focus()
  // Radios listen on `change`; dispatch it directly so arrow-key navigation
  // behaves the same in browsers and jsdom (no native click synthesis needed).
  next.dispatchEvent(new Event('change', { bubbles: true }))
}
provide(radioGroupContextKey, { selected, disabled, name: resolvedName, isChecked, choose })
</script>

<template>
  <div
    class="ui-radio-group"
    :class="classes"
    role="radiogroup"
    :aria-disabled="disabled ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-required="required ? 'true' : undefined"
    :aria-describedby="describedBy"
    @keydown="onKeydown"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <slot />
    <p v-if="invalid && message" class="ui-radio-group__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-radio-group {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
}
.ui-radio-group--focus {
  outline: none;
}
.ui-radio-group--disabled {
  opacity: 0.65;
}
.ui-radio-group__error {
  width: 100%;
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
