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
const generatedName = nextId('ui-radio')
const hovered = ref(false)
const focused = ref(false)
const inGroup = computed(() => group !== null && props.value !== undefined)
const isDisabled = computed(() => disabledByContext.value || Boolean(group?.disabled.value))
const checked = computed(() => (inGroup.value ? group!.isChecked(props.value) : Boolean(props.modelValue)))
const resolvedName = computed(() => props.name || group?.name.value || generatedName)
const classes = computed(() => [
  `ui-radio--${props.size}`,
  {
    'ui-radio--hover': hovered.value,
    'ui-radio--focus': focused.value,
    'ui-radio--checked': checked.value,
    'ui-radio--disabled': isDisabled.value,
    'ui-radio--error': invalid.value,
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
  <label class="ui-radio" :class="classes" @mouseenter="hovered = isRealHover($event)" @mouseleave="hovered = false">
    <input
      class="ui-radio__native"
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
    <span class="ui-radio__dot" aria-hidden="true" />
    <span class="ui-radio__label"><slot /></span>
    <span v-if="invalid && message" class="ui-radio__error" role="alert">{{ message }}</span>
  </label>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-radio {
  /* 见 UiCheckbox：原生 input 是 absolute，必须由根节点兜住包含块，否则逃出滚动容器。 */
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: var(--broca-touch-min);
  color: var(--broca-color-fg);
  font: var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
}
.ui-radio--small {
  min-height: 28px;
  font-size: var(--broca-text-xs);
}
.ui-radio__native {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.ui-radio__dot {
  display: inline-flex;
  flex: none;
  /* 必须显式 border-box：Web 端有 `broca-web/frontend/src/styles/web-base.css` 的全局
     reset 兜底，但 VS Code webview **不加载**那份 CSS（它只有 documentShell.css 的
     文档层重置），于是选中态的 `border: 5px` 会走 content-box → 16px 的圆点被撑成 26px，
     在 VS Code 里就是「会话类型单选框明显偏大」（2026-11 回归）。
     共享组件不能指望宿主注入的全局 reset。 */
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-full);
  background: var(--broca-color-surface);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
.ui-radio--checked .ui-radio__dot {
  border: 5px solid var(--broca-color-primary);
}
.ui-radio--hover .ui-radio__dot {
  border-color: var(--broca-color-primary-strong);
}
.ui-radio--focus .ui-radio__dot {
  box-shadow: var(--broca-focus-ring);
}
.ui-radio--disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ui-radio--error .ui-radio__dot {
  border-color: var(--broca-color-danger);
}
.ui-radio__error {
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
