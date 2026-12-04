<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { nextId, useControlState, valueEquals } from './context'
import type { AutocompleteItem, BrocaSize, BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    suggestions?: AutocompleteItem[]
    triggerOnFocus?: boolean
    clearable?: boolean
    placeholder?: string
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  {
    modelValue: '',
    suggestions: () => [],
    triggerOnFocus: true,
    size: 'default',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  select: [suggestion: AutocompleteItem]
  clear: []
}>()

const { disabled, invalid, required, controlId, describedBy, message } = useControlState(props)
const inputEl = ref<HTMLInputElement | null>(null)
const open = ref(false)
const activeIndex = ref(-1)
const hovered = ref(false)
const focused = ref(false)
const listId = nextId('ui-autocomplete-list')

interface NormalizedSuggestion {
  label: string
  value: BrocaValue
  raw: AutocompleteItem
}
const normalized = computed<NormalizedSuggestion[]>(() =>
  props.suggestions.map((suggestion) => {
    if (typeof suggestion === 'string') return { label: suggestion, value: suggestion, raw: suggestion }
    return {
      label: suggestion.label ?? String(suggestion.value),
      value: suggestion.value,
      raw: suggestion,
    }
  }),
)
const filtered = computed(() => {
  const query = props.modelValue.trim().toLowerCase()
  if (!query) return normalized.value
  return normalized.value.filter(
    (item) => item.label.toLowerCase().includes(query) || String(item.value).toLowerCase().includes(query),
  )
})
const activeId = computed(() =>
  open.value && activeIndex.value >= 0 ? `${listId}-option-${activeIndex.value}` : undefined,
)
const classes = computed(() => [
  `ui-autocomplete--${props.size}`,
  {
    'ui-autocomplete--hover': hovered.value,
    'ui-autocomplete--focus': focused.value,
    'ui-autocomplete--open': open.value,
    'ui-autocomplete--disabled': disabled.value,
    'ui-autocomplete--error': invalid.value,
  },
])

watch(
  () => filtered.value.length,
  (length) => {
    if (activeIndex.value >= length) activeIndex.value = length ? 0 : -1
  },
)

function setOpen(value: boolean) {
  open.value = value
  if (!value) activeIndex.value = -1
}
function onInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  emit('update:modelValue', value)
  activeIndex.value = value ? 0 : -1
  setOpen(Boolean(value) || props.triggerOnFocus)
}
function onFocus() {
  focused.value = true
  if (props.triggerOnFocus) setOpen(true)
}
function onBlur() {
  focused.value = false
  setOpen(false)
}
function select(item: NormalizedSuggestion) {
  emit('update:modelValue', String(item.value))
  emit('select', item.raw)
  setOpen(false)
  focus()
}
function clear() {
  emit('update:modelValue', '')
  emit('clear')
  setOpen(false)
  focus()
}
function onKeydown(event: KeyboardEvent) {
  if (disabled.value) return
  const length = filtered.value.length
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      if (!open.value) setOpen(true)
      activeIndex.value = length ? (activeIndex.value + 1 + length) % length : -1
      break
    case 'ArrowUp':
      event.preventDefault()
      if (!open.value) setOpen(true)
      activeIndex.value = length ? (activeIndex.value - 1 + length) % length : -1
      break
    case 'Enter':
      if (open.value && activeIndex.value >= 0 && filtered.value[activeIndex.value]) {
        event.preventDefault()
        select(filtered.value[activeIndex.value]!)
      }
      break
    case 'Escape':
      if (open.value) {
        event.preventDefault()
        setOpen(false)
      }
      break
    case 'Tab':
      setOpen(false)
      break
    default:
      break
  }
}
function focus() {
  inputEl.value?.focus()
}
function isActive(item: NormalizedSuggestion) {
  return activeIndex.value >= 0 && valueEquals(filtered.value[activeIndex.value]?.value, item.value)
}
/** 触摸端没有 hover：别把「键盘光标」粘在手指点过的那一行上（列表常开时尤其明显）。 */
function onOptionHover(index: number, event: Event): void {
  if (isRealHover(event)) activeIndex.value = index
}

defineExpose({ focus })
</script>

<template>
  <div
    class="ui-autocomplete"
    :class="classes"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
  >
    <div class="ui-autocomplete__control">
      <input
        :id="controlId"
        ref="inputEl"
        class="ui-autocomplete__input"
        role="combobox"
        type="text"
        autocomplete="off"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        :value="modelValue"
        :placeholder="placeholder"
        :disabled="disabled"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="listId"
        :aria-activedescendant="activeId"
        :aria-disabled="disabled ? 'true' : undefined"
        :aria-invalid="invalid ? 'true' : undefined"
        :aria-required="required ? 'true' : undefined"
        :aria-describedby="describedBy"
        @input="onInput"
        @keydown="onKeydown"
        @focus="onFocus"
        @blur="onBlur"
      />
      <button
        v-if="clearable && modelValue && !disabled"
        type="button"
        class="ui-autocomplete__clear"
        aria-label="Clear input"
        @mousedown.prevent
        @click="clear"
      >
        ×
      </button>
    </div>
    <ul v-if="open && filtered.length" :id="listId" class="ui-autocomplete__dropdown" role="listbox">
      <li
        v-for="(item, index) in filtered"
        :id="`${listId}-option-${index}`"
        :key="`${String(item.value)}-${index}`"
        class="ui-autocomplete__option"
        :class="{ 'ui-autocomplete__option--active': index === activeIndex }"
        role="option"
        :aria-selected="isActive(item) ? 'true' : 'false'"
        @mousedown.prevent
        @click="select(item)"
        @mouseenter="onOptionHover(index, $event)"
      >
        <slot name="default" :item="item.raw" :index="index">{{ item.label }}</slot>
      </li>
    </ul>
    <p v-if="invalid && message" class="ui-autocomplete__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-autocomplete {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ui-autocomplete__control {
  display: flex;
  align-items: center;
  min-height: var(--broca-touch-min);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
.ui-autocomplete--small .ui-autocomplete__control {
  min-height: 28px;
}
.ui-autocomplete--large .ui-autocomplete__control {
  min-height: 48px;
}
.ui-autocomplete--hover .ui-autocomplete__control {
  border-color: var(--broca-color-primary-strong);
}
.ui-autocomplete--focus .ui-autocomplete__control,
.ui-autocomplete--open .ui-autocomplete__control {
  border-color: var(--broca-color-focus);
  box-shadow: var(--broca-focus-ring);
  outline: none;
}
.ui-autocomplete--disabled .ui-autocomplete__control {
  background: var(--broca-color-surface-raised);
  opacity: 0.65;
}
.ui-autocomplete--error .ui-autocomplete__control {
  border-color: var(--broca-color-danger);
}
.ui-autocomplete__input {
  flex: 1;
  min-width: 0;
  padding: 0 var(--broca-space-3);
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.5 var(--broca-font-sans);
}
.ui-autocomplete__clear {
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  padding: var(--broca-space-2);
}
.ui-autocomplete__dropdown {
  position: absolute;
  z-index: 10;
  inset-inline: 0;
  top: calc(100% + var(--broca-space-1));
  max-height: 240px;
  overflow-y: auto;
  margin: 0;
  padding: var(--broca-space-1);
  list-style: none;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  box-shadow: var(--broca-shadow-md);
}
.ui-autocomplete__option {
  padding: var(--broca-space-2) var(--broca-space-3);
  border-radius: var(--broca-radius-sm);
  cursor: pointer;
  font-size: var(--broca-text-sm);
}
.ui-autocomplete__option--active {
  background: var(--broca-color-surface-raised);
}
.ui-autocomplete__error {
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
