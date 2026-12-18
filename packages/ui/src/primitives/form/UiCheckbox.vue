<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from 'vue'
import { checkboxGroupContextKey, useControlState } from './context'
import type { BrocaSize, BrocaValue, ErrorState } from './context'
import { isRealHover } from '../hover.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    value?: BrocaValue
    indeterminate?: boolean
    size?: BrocaSize
    disabled?: boolean
    required?: boolean
    error?: ErrorState
  }>(),
  { modelValue: false, indeterminate: false, size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean | BrocaValue[]]
}>()

const group = inject(checkboxGroupContextKey, null)
const { disabled: disabledByContext, invalid, required, describedBy, message } = useControlState(props)
const inputEl = ref<HTMLInputElement | null>(null)
const hovered = ref(false)
const focused = ref(false)
const inGroup = computed(() => group !== null && props.value !== undefined)
const isDisabled = computed(() => disabledByContext.value || Boolean(group?.disabled.value))
const checked = computed(() => (inGroup.value ? group!.isChecked(props.value) : Boolean(props.modelValue)))
const ariaChecked = computed(() => (props.indeterminate ? 'mixed' : checked.value ? 'true' : 'false'))
const classes = computed(() => [
  `ui-checkbox--${props.size}`,
  {
    'ui-checkbox--hover': hovered.value,
    'ui-checkbox--focus': focused.value,
    'ui-checkbox--checked': checked.value,
    'ui-checkbox--indeterminate': props.indeterminate,
    'ui-checkbox--disabled': isDisabled.value,
    'ui-checkbox--error': invalid.value,
  },
])

onMounted(() => {
  if (inputEl.value) inputEl.value.indeterminate = props.indeterminate
})
watch(
  () => props.indeterminate,
  (value) => {
    if (inputEl.value) inputEl.value.indeterminate = value
  },
)

function toggle() {
  if (isDisabled.value) return
  if (inGroup.value) {
    group!.toggle(props.value!)
    return
  }
  const next = !checked.value
  emit('update:modelValue', next)
  emit('change', next)
}
</script>

<template>
  <label class="ui-checkbox" :class="classes" @mouseenter="hovered = isRealHover($event)" @mouseleave="hovered = false">
    <input
      ref="inputEl"
      class="ui-checkbox__native"
      type="checkbox"
      role="checkbox"
      :checked="checked"
      :aria-checked="ariaChecked"
      :disabled="isDisabled"
      :aria-disabled="isDisabled ? 'true' : undefined"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-required="required ? 'true' : undefined"
      :aria-describedby="describedBy"
      @change="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
      @focus="focused = true"
      @blur="focused = false"
    />
    <span class="ui-checkbox__box" aria-hidden="true" />
    <span class="ui-checkbox__label"><slot /></span>
    <span v-if="invalid && message" class="ui-checkbox__error" role="alert">{{ message }}</span>
  </label>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-checkbox {
  /* 视觉隐藏的原生 input 是 `position: absolute`：没有定位祖先时它的包含块是
     初始包含块，会**逃出**最近的滚动容器（表格/横向滚动条）并被算进文档的
     scrollable overflow —— 移动端 Safari 会因此把整页缩小到能放下它。 */
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: var(--broca-touch-min);
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
}
.ui-checkbox--small {
  min-height: 28px;
  font-size: var(--broca-text-xs);
}
.ui-checkbox__native {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.ui-checkbox__box {
  /* 同 UiRadio 的圆点：16px 是含边框的外尺寸，不能靠 Web-only 的全局 reset 兜底
     （VS Code webview 不加载 web-base.css）。 */
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-surface);
  transition:
    border-color var(--broca-transition-fast),
    background var(--broca-transition-fast);
}
.ui-checkbox--hover .ui-checkbox__box {
  border-color: var(--broca-color-primary-strong);
}
.ui-checkbox--focus .ui-checkbox__box {
  box-shadow: var(--broca-focus-ring);
}
.ui-checkbox--checked .ui-checkbox__box,
.ui-checkbox--indeterminate .ui-checkbox__box {
  border-color: var(--broca-color-primary);
  background: var(--broca-color-primary);
}
.ui-checkbox--checked .ui-checkbox__box::after {
  content: '';
  width: 4px;
  height: 8px;
  border: solid var(--broca-color-primary-contrast);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg) translateY(-1px);
}
.ui-checkbox--indeterminate .ui-checkbox__box::after {
  content: '';
  width: 8px;
  height: 2px;
  background: var(--broca-color-primary-contrast);
}
.ui-checkbox--disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ui-checkbox--error .ui-checkbox__box {
  border-color: var(--broca-color-danger);
}
.ui-checkbox__error {
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
