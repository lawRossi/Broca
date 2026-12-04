<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { formContextKey } from './context'
import type { ErrorState, FormItemApi, LabelPosition } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    model?: Record<string, unknown>
    labelWidth?: string
    labelPosition?: LabelPosition
    disabled?: boolean
    error?: ErrorState
  }>(),
  { labelWidth: '', labelPosition: 'top' },
)

const emit = defineEmits<{ submit: [event: SubmitEvent] }>()
const hovered = ref(false)
const focused = ref(false)
const items = new Map<string, FormItemApi>()
const disabled = computed(() => Boolean(props.disabled))
const invalid = computed(() => Boolean(props.error))
const labelWidth = computed(() => props.labelWidth)
const labelPosition = computed(() => props.labelPosition)
const classes = computed(() => [
  `ui-form--${props.labelPosition}`,
  {
    'ui-form--hover': hovered.value,
    'ui-form--focus': focused.value,
    'ui-form--disabled': disabled.value,
    'ui-form--error': invalid.value,
  },
])

function getModelValue(path: string): unknown {
  if (!props.model || !path) return undefined
  return path.split('.').reduce<unknown>((current, key) => {
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    return (current as Record<string, unknown>)[key]
  }, props.model)
}
function registerItem(item: FormItemApi) {
  items.set(item.id, item)
}
function unregisterItem(id: string) {
  items.delete(id)
}
function validate(): boolean {
  let valid = true
  for (const item of items.values()) {
    if (!item.validate()) valid = false
  }
  return valid && !invalid.value
}
function reset() {
  for (const item of items.values()) item.reset()
}
function onSubmit(event: Event) {
  emit('submit', event as SubmitEvent)
}
provide(formContextKey, { disabled, labelWidth, labelPosition, getModelValue, registerItem, unregisterItem })
defineExpose({ validate, reset })
</script>

<template>
  <form
    class="ui-form"
    :class="classes"
    :aria-disabled="disabled ? 'true' : undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    @submit="onSubmit"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <slot />
  </form>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.5 var(--broca-font-sans);
}
.ui-form--hover {
  border-color: var(--broca-color-border);
}
.ui-form--focus {
  outline: none;
}
.ui-form--disabled {
  opacity: 0.7;
}
.ui-form--error {
  border: 1px solid var(--broca-color-danger);
  border-radius: var(--broca-radius-md);
}
</style>
