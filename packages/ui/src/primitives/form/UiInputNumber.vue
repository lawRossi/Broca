<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useControlState } from './context'
import type { BrocaSize, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: number | null
    min?: number
    max?: number
    step?: number
    precision?: number
    controls?: boolean
    controlsPosition?: 'right' | 'bottom'
    placeholder?: string
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  {
    modelValue: null,
    step: 1,
    controls: true,
    controlsPosition: 'right',
    size: 'default',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: number | null]
  change: [value: number | null]
  blur: [event: FocusEvent]
}>()

const { disabled, invalid, required, controlId, describedBy, message } = useControlState(props)
const inputEl = ref<HTMLInputElement | null>(null)
const raw = ref(props.modelValue === null || props.modelValue === undefined ? '' : String(props.modelValue))
const hovered = ref(false)
const focused = ref(false)
watch(
  () => props.modelValue,
  (value) => {
    raw.value = value === null || value === undefined ? '' : String(value)
  },
)

const numeric = computed(() => (typeof props.modelValue === 'number' ? props.modelValue : Number.NaN))
const classes = computed(() => [
  `ui-input-number--${props.size}`,
  `ui-input-number--controls-${props.controlsPosition}`,
  {
    'ui-input-number--hover': hovered.value,
    'ui-input-number--focus': focused.value,
    'ui-input-number--disabled': disabled.value,
    'ui-input-number--error': invalid.value,
  },
])

function clamp(value: number): number {
  let result = value
  if (props.min !== undefined) result = Math.max(props.min, result)
  if (props.max !== undefined) result = Math.min(props.max, result)
  if (props.precision !== undefined) result = Number(result.toFixed(props.precision))
  return result
}
function commit(value: string | number) {
  const parsed = typeof value === 'number' ? value : Number(value.trim())
  const next = value === '' || Number.isNaN(parsed) ? null : clamp(parsed)
  raw.value = next === null ? '' : String(next)
  if (next !== props.modelValue) {
    emit('update:modelValue', next)
    emit('change', next)
  }
}
function stepBy(direction: 1 | -1) {
  if (disabled.value) return
  const base = Number.isNaN(numeric.value) ? 0 : numeric.value
  commit(base + direction * props.step)
}
function onBlur(event: FocusEvent) {
  focused.value = false
  commit(raw.value)
  emit('blur', event)
}
function focus() {
  inputEl.value?.focus()
}
defineExpose({ focus })
</script>

<template>
  <div
    class="ui-input-number"
    :class="classes"
    @mouseenter="hovered = isRealHover($event)"
    @mouseleave="hovered = false"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <input
      :id="controlId"
      ref="inputEl"
      class="ui-input-number__input"
      type="text"
      inputmode="decimal"
      role="spinbutton"
      :value="raw"
      :placeholder="placeholder"
      :disabled="disabled"
      :aria-disabled="disabled ? 'true' : undefined"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-required="required ? 'true' : undefined"
      :aria-describedby="describedBy"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="Number.isNaN(numeric) ? undefined : numeric"
      @input="raw = ($event.target as HTMLInputElement).value"
      @change="commit(raw)"
      @keydown.arrow-up.prevent="stepBy(1)"
      @keydown.arrow-down.prevent="stepBy(-1)"
      @blur="onBlur"
    />
    <div v-if="controls && controlsPosition === 'right'" class="ui-input-number__steps">
      <button
        type="button"
        class="ui-input-number__step"
        aria-label="Increase value"
        :disabled="disabled || (max !== undefined && numeric >= max)"
        @click="stepBy(1)"
      >
        +
      </button>
      <button
        type="button"
        class="ui-input-number__step"
        aria-label="Decrease value"
        :disabled="disabled || (min !== undefined && numeric <= min)"
        @click="stepBy(-1)"
      >
        −
      </button>
    </div>
    <div v-if="controls && controlsPosition === 'bottom'" class="ui-input-number__vertical">
      <button type="button" aria-label="Increase value" :disabled="disabled" @click="stepBy(1)">▲</button>
      <button type="button" aria-label="Decrease value" :disabled="disabled" @click="stepBy(-1)">▼</button>
    </div>
    <p v-if="invalid && message" class="ui-input-number__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-input-number {
  display: flex;
  flex-direction: column;
  min-width: 0;
  position: relative;
}
.ui-input-number {
  position: relative;
}
.ui-input-number__input {
  /* 必须自己声明：Web 的全局 reset 在 `web-base.css`（Web-only），VS Code webview
     不加载它 —— 少了这条，`width: 100%` 是 content-box，再叠上 padding + border
     就比容器宽 42px，在模型表这种定宽网格里会直接压到隔壁列上
     （回归：webview 里「上下文窗口」输入框盖住「extra_body」列的按钮）。 */
  box-sizing: border-box;
  width: 100%;
  min-width: 60px;
  min-height: var(--broca-touch-min);
  padding: 0 var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  outline: none;
  font: var(--broca-text-sm) / 1.5 var(--broca-font-sans);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
.ui-input-number--controls-right .ui-input-number__input {
  padding-right: 28px;
}
.ui-input-number--small .ui-input-number__input {
  min-height: 28px;
}
.ui-input-number--large .ui-input-number__input {
  min-height: 48px;
}
.ui-input-number__steps {
  position: absolute;
  top: 1px;
  right: 1px;
  bottom: 1px;
  display: flex;
  flex-direction: column;
  width: 22px;
  border-left: 1px solid var(--broca-color-border);
  border-radius: 0 var(--broca-radius-md) var(--broca-radius-md) 0;
  overflow: hidden;
}
.ui-input-number__step {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  cursor: pointer;
  font: var(--broca-text-xs) / 1 var(--broca-font-sans);
  padding: 0;
}
.ui-input-number__step + .ui-input-number__step {
  border-top: 1px solid var(--broca-color-border);
}
@media (hover: hover) {
  .ui-input-number__step:hover:not(:disabled) {
    background: var(--broca-color-surface);
    color: var(--broca-color-primary-strong);
  }
}
.ui-input-number__step:disabled {
  cursor: not-allowed;
  color: var(--broca-color-fg-muted);
}
.ui-input-number__vertical {
  display: flex;
  flex-direction: column;
}
.ui-input-number__vertical button {
  border: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  cursor: pointer;
  font-size: var(--broca-text-xs);
  padding: var(--broca-space-1);
}
.ui-input-number--hover .ui-input-number__input {
  border-color: var(--broca-color-primary-strong);
}
.ui-input-number--focus .ui-input-number__input {
  border-color: var(--broca-color-focus);
  box-shadow: var(--broca-focus-ring);
}
.ui-input-number--disabled {
  opacity: 0.65;
}
.ui-input-number--error .ui-input-number__input {
  border-color: var(--broca-color-danger);
}
.ui-input-number__error {
  width: 100%;
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
