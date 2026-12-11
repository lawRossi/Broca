<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useSlots, watch } from 'vue'
import type { OptionData } from './context'
import { extractOptions, nextId, normalizeOption, useControlState, valueEquals } from './context'
import type { BrocaSize, BrocaValue, ErrorState } from './context'
import { isHoverCapable, isRealHover } from '../hover.ts'
import { DROPDOWN_MAX_HEIGHT, MIN_USABLE_DROPDOWN, availableSpaceBelow, revealInScrollContainer } from '../viewport.ts'

const props = withDefaults(
  defineProps<{
    modelValue?: BrocaValue | BrocaValue[] | null
    options?: Array<string | OptionData>
    placeholder?: string
    multiple?: boolean
    filterable?: boolean
    clearable?: boolean
    disabled?: boolean
    loading?: boolean
    teleported?: boolean
    reserveKeyword?: boolean
    defaultFirstOption?: boolean
    size?: BrocaSize
    required?: boolean
    error?: ErrorState
  }>(),
  { size: 'default' },
)

const emit = defineEmits<{
  'update:modelValue': [value: BrocaValue | BrocaValue[] | null]
  change: [value: BrocaValue | BrocaValue[] | null]
  clear: []
  'visible-change': [open: boolean]
}>()

const { disabled: disabledByContext, invalid, required, controlId, describedBy, message } = useControlState(props)
const slots = useSlots()
const inputEl = ref<HTMLInputElement | null>(null)
const rootEl = ref<HTMLElement | null>(null)
const controlEl = ref<HTMLElement | null>(null)
const open = ref(false)
const query = ref('')
const activeIndex = ref(-1)
const hovered = ref(false)
const focused = ref(false)
const listId = nextId('ui-select-list')
/** 下拉层实测可用高度（见 `updateDropdownSize`）：被滚动祖先裁掉时压到只剩可见的那截。 */
const dropdownMaxHeight = ref<number | null>(null)

/**
 * 触摸端（主指针没有 hover）：点开下拉**不应该**弹软键盘。
 *
 * 回归（移动端创建会话弹窗）：点「LLM 提供商」时 `openList()` 会 `focus()` 那个
 * combobox 输入框（`filterable`），软键盘立刻弹起 —— 用户只是想选一项，却被键盘
 * 挤掉大半屏，弹窗只剩按钮（截图回归）。触摸端因此改成：
 *   - combobox 输入框 `readonly`（聚焦也不弹键盘）+ 打开时不再 `focus()`；
 *   - 要筛选就点列表顶部 sticky 的搜索框，那时候弹键盘才是用户的本意；
 *   - 收起靠外部 `pointerdown`（触摸端没有 blur 可用）。
 */
const touchMode = ref(!isHoverCapable())

const allOptions = computed<OptionData[]>(() => {
  if (props.options?.length) return props.options.map((option, index) => normalizeOption(option, index))
  return extractOptions(slots.default?.() ?? [])
})
const filteredOptions = computed(() => {
  if (!props.filterable || !query.value.trim()) return allOptions.value
  const needle = query.value.trim().toLowerCase()
  return allOptions.value.filter(
    (option) => option.label.toLowerCase().includes(needle) || String(option.value).toLowerCase().includes(needle),
  )
})
const selectedValues = computed<BrocaValue[]>(() => {
  const value = props.modelValue
  if (Array.isArray(value)) return [...value]
  if (value === undefined || value === null || value === '') return []
  return [value]
})
const selectedOptions = computed(() =>
  selectedValues.value.map(
    (value) =>
      allOptions.value.find((option) => valueEquals(option.value, value)) ?? {
        label: String(value),
        value,
        disabled: false,
      },
  ),
)
const displayText = computed(() => selectedOptions.value.map((option) => option.label).join(', '))
const isDisabled = computed(() => disabledByContext.value || Boolean(props.loading))
const hasSelection = computed(() => selectedValues.value.length > 0)
/** Tags are rendered for `multiple`; the text input then only holds the filter keyword. */
const tags = computed(() => (props.multiple ? selectedOptions.value : []))
const inputValue = computed(() => {
  // 触摸端的关键字在列表里的搜索框上输入，combobox 本身只显示已选项。
  if (props.filterable && open.value && !touchMode.value) return query.value
  return props.multiple ? '' : displayText.value
})
const inputPlaceholder = computed(() => (props.multiple && hasSelection.value ? '' : (props.placeholder ?? '')))
const activeId = computed(() =>
  open.value && activeIndex.value >= 0 ? `${listId}-option-${activeIndex.value}` : undefined,
)
const classes = computed(() => [
  `ui-select--${props.size}`,
  {
    'ui-select--multiple': props.multiple,
    'ui-select--hover': hovered.value,
    'ui-select--focus': focused.value,
    'ui-select--open': open.value,
    'ui-select--disabled': isDisabled.value,
    'ui-select--error': invalid.value,
  },
])

watch(
  () => filteredOptions.value.length,
  (length) => {
    if (activeIndex.value >= length) activeIndex.value = length ? 0 : -1
  },
)

function setOpen(value: boolean) {
  if (open.value === value) return
  open.value = value
  emit('visible-change', value)
  if (value) {
    bindDropdownTracking()
    if (touchMode.value) bindDismiss()
    void nextTick(updateDropdownSize)
  } else {
    if (!props.reserveKeyword) query.value = ''
    dropdownMaxHeight.value = null
    unbindDropdownTracking()
    unbindDismiss()
    if (touchMode.value) focused.value = false
  }
}
function openList() {
  if (isDisabled.value) return
  touchMode.value = !isHoverCapable()
  focused.value = true
  // 触摸端不聚焦 combobox：聚焦文本输入框等于主动招来软键盘（回归：点下拉弹键盘）。
  if (!touchMode.value) inputEl.value?.focus()
  setOpen(true)
}

/**
 * 触摸端的「点别处收起」。
 *
 * 桌面靠 combobox 的 blur 收列表；触摸端为了不弹键盘根本没有焦点，blur 永远不会来，
 * 列表就会一直挂在那里。
 */
let dismissHandler: ((event: Event) => void) | null = null
function bindDismiss(): void {
  if (dismissHandler || typeof document === 'undefined') return
  dismissHandler = (event: Event) => {
    const target = event.target
    if (target instanceof Node && rootEl.value?.contains(target)) return
    setOpen(false)
  }
  document.addEventListener('pointerdown', dismissHandler, true)
}
function unbindDismiss(): void {
  if (!dismissHandler) return
  document.removeEventListener('pointerdown', dismissHandler, true)
  dismissHandler = null
}

let dropdownFrame = 0
/**
 * 量一次下拉层的可用高度。
 *
 * 下拉层是**绝对定位**（相对控件），会被最近的滚动祖先裁掉 —— 移动端创建会话弹窗
 * 键盘弹起后正文只剩两百来像素，12 个提供商里有 9 个落在 `.ui-dialog__body` 的裁剪
 * 区外：列表自己虽然 `overflow-y: auto`，可视高度还是 240px，用户既点不到也滚不到。
 * 所以打开时（以及滚动/视口变化时）把 `max-height` 压到「控件下方到裁剪边界」的实际
 * 空间，并把控件先滚进可视区，列表就能完整展开。
 */
function updateDropdownSize(): void {
  if (!open.value) return
  revealInScrollContainer(controlEl.value)
  let space = availableSpaceBelow(controlEl.value, { max: DROPDOWN_MAX_HEIGHT })
  // 下方放不下一张能用的列表（移动端弹窗正文只有两百来像素时很常见）：把控件顶到
  // 滚动容器上沿，给下拉层腾空间，再量一次。
  if (space < MIN_USABLE_DROPDOWN) {
    revealInScrollContainer(controlEl.value, { align: 'start' })
    space = availableSpaceBelow(controlEl.value, { max: DROPDOWN_MAX_HEIGHT })
  }
  dropdownMaxHeight.value = space
}
function scheduleDropdownSize(): void {
  if (typeof window === 'undefined') return
  cancelAnimationFrame(dropdownFrame)
  dropdownFrame = requestAnimationFrame(updateDropdownSize)
}
function bindDropdownTracking(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('resize', scheduleDropdownSize)
  window.addEventListener('scroll', scheduleDropdownSize, true)
  window.visualViewport?.addEventListener('resize', scheduleDropdownSize)
}
function unbindDropdownTracking(): void {
  if (typeof window === 'undefined') return
  window.removeEventListener('resize', scheduleDropdownSize)
  window.removeEventListener('scroll', scheduleDropdownSize, true)
  window.visualViewport?.removeEventListener('resize', scheduleDropdownSize)
  cancelAnimationFrame(dropdownFrame)
}

onBeforeUnmount(() => {
  unbindDismiss()
  unbindDropdownTracking()
})
function onInput(event: Event) {
  if (isDisabled.value || !props.filterable) return
  query.value = (event.target as HTMLInputElement).value
  activeIndex.value = query.value ? 0 : -1
  setOpen(true)
}
function onFocus() {
  focused.value = true
  if (isDisabled.value) return
  setOpen(true)
}
function onBlur() {
  // 触摸端列表开着时不要跟着 blur 收起：用户点列表顶部的搜索框会让 combobox 先 blur，
  // 一收列表手指就落空了（收起交给「点别处」的 pointerdown）。
  if (touchMode.value && open.value) return
  focused.value = false
  setOpen(false)
  activeIndex.value = -1
}
function select(option: OptionData) {
  if (isDisabled.value || option.disabled) return
  let next: BrocaValue | BrocaValue[] | null
  if (props.multiple) {
    const values = selectedValues.value
    next = values.some((value) => valueEquals(value, option.value))
      ? values.filter((value) => !valueEquals(value, option.value))
      : [...values, option.value]
  } else {
    next = option.value
    setOpen(false)
  }
  if (!props.reserveKeyword) query.value = ''
  emit('update:modelValue', next)
  emit('change', next)
}
function removeTag(value: BrocaValue): void {
  if (isDisabled.value) return
  const next = selectedValues.value.filter((item) => !valueEquals(item, value))
  emit('update:modelValue', next)
  emit('change', next)
}
function clear(event?: MouseEvent) {
  if (isDisabled.value) return
  event?.stopPropagation()
  const next: BrocaValue | BrocaValue[] | null = props.multiple ? [] : ''
  query.value = ''
  emit('update:modelValue', next)
  emit('change', next)
  emit('clear')
}
function onKeydown(event: KeyboardEvent) {
  if (isDisabled.value) return
  const length = filteredOptions.value.length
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
    case 'Home':
      if (open.value && length) {
        event.preventDefault()
        activeIndex.value = 0
      }
      break
    case 'End':
      if (open.value && length) {
        event.preventDefault()
        activeIndex.value = length - 1
      }
      break
    case 'Enter':
      event.preventDefault()
      if (!open.value) {
        setOpen(true)
        break
      }
      if (activeIndex.value >= 0 && filteredOptions.value[activeIndex.value])
        select(filteredOptions.value[activeIndex.value]!)
      else if (props.defaultFirstOption && filteredOptions.value[0]) select(filteredOptions.value[0])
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
    case ' ':
      if (!props.filterable && !open.value) {
        event.preventDefault()
        setOpen(true)
      }
      break
    default:
      break
  }
}
function focus() {
  inputEl.value?.focus()
}
/** 触摸端没有 hover：别把「键盘光标」粘在手指点过的那一行上（列表常开时尤其明显）。 */
function onOptionHover(index: number, event: Event): void {
  if (isRealHover(event)) activeIndex.value = index
}

defineExpose({ focus })
</script>

<template>
  <div ref="rootEl" class="ui-select" :class="classes" :aria-busy="loading ? 'true' : undefined">
    <div
      ref="controlEl"
      class="ui-select__control"
      @mouseenter="hovered = isRealHover($event)"
      @mouseleave="hovered = false"
    >
      <div class="ui-select__values" @click="openList">
        <span v-for="tag in tags" :key="String(tag.value)" class="ui-select__tag">
          <span class="ui-select__tag-label">{{ tag.label }}</span>
          <button
            v-if="!isDisabled"
            type="button"
            class="ui-select__tag-remove"
            :aria-label="`Remove ${tag.label}`"
            @mousedown.prevent
            @click.stop="removeTag(tag.value)"
          >
            ×
          </button>
        </span>
        <input
          :id="controlId"
          ref="inputEl"
          class="ui-select__input"
          role="combobox"
          type="text"
          autocomplete="off"
          :readonly="!filterable || touchMode"
          :value="inputValue"
          :placeholder="inputPlaceholder"
          :disabled="isDisabled"
          aria-haspopup="listbox"
          :aria-expanded="open ? 'true' : 'false'"
          :aria-controls="listId"
          :aria-activedescendant="activeId"
          :aria-disabled="isDisabled ? 'true' : undefined"
          :aria-invalid="invalid ? 'true' : undefined"
          :aria-required="required ? 'true' : undefined"
          :aria-describedby="describedBy"
          @input="onInput"
          @keydown="onKeydown"
          @focus="onFocus"
          @blur="onBlur"
          @click="openList"
        />
      </div>
      <button
        v-if="clearable && hasSelection && !isDisabled"
        type="button"
        class="ui-select__clear"
        aria-label="Clear selection"
        @mousedown.prevent
        @click="clear"
      >
        ×
      </button>
      <span class="ui-select__arrow" aria-hidden="true">▾</span>
    </div>
    <!--
      下拉层必须吞掉这次 click（stop + prevent）：<li> 不是 interactive content，
      若该点击落到外层 `<label>`（例如设置面板的字段包裹），label 的 activation
      behavior 会把点击转发给内部第一个 labelable 控件（即 combobox input），触发
      openList() 立刻重新打开列表 —— 表现为「选中后菜单不收起来」。
      - stop：普通冒泡处理（如宿主监听 click）不会收到下拉内部点击；
      - prevent：activation target 是在构建 event path 时确定的、与冒泡无关，
        `stopPropagation()` 拦不住 label 的转发，只有取消 click（canceled flag）
        才能让 label 的 activation behavior 不执行。
      回归用例见 UiSelect.test.ts「选中后必定收起列表」。
    -->
    <ul
      v-if="open"
      :id="listId"
      class="ui-select__dropdown"
      role="listbox"
      :aria-multiselectable="multiple ? 'true' : undefined"
      :style="dropdownMaxHeight === null ? undefined : { maxHeight: `${dropdownMaxHeight}px` }"
      @click.stop.prevent
    >
      <!--
        触摸端的筛选入口：combobox 在触摸端是 readonly（点开不弹键盘），关键字只能
        在这里输入。sticky 保证列表滚动时搜索框还在。不聚焦、不弹键盘 —— 用户主动点
        进来才弹。
      -->
      <li v-if="touchMode && filterable" class="ui-select__search-item" role="presentation">
        <input
          class="ui-select__search"
          type="search"
          inputmode="search"
          autocomplete="off"
          placeholder="搜索..."
          aria-label="搜索选项"
          :value="query"
          @input="onInput"
          @keydown="onKeydown"
        />
      </li>
      <li
        v-for="(option, index) in filteredOptions"
        :id="`${listId}-option-${index}`"
        :key="`${String(option.value)}-${index}`"
        class="ui-select__option"
        :class="{
          'ui-select__option--active': index === activeIndex,
          'ui-select__option--selected': selectedValues.some((v) => valueEquals(v, option.value)),
        }"
        role="option"
        :aria-selected="selectedValues.some((v) => valueEquals(v, option.value)) ? 'true' : 'false'"
        :aria-disabled="option.disabled ? 'true' : undefined"
        @mouseenter="onOptionHover(index, $event)"
        @mousedown.prevent
        @click="select(option)"
      >
        <span class="ui-select__check" aria-hidden="true">{{
          selectedValues.some((v) => valueEquals(v, option.value)) ? '✓' : ''
        }}</span><span class="ui-select__option-label">{{ option.label }}</span>
      </li>
      <li v-if="!filteredOptions.length" class="ui-select__empty" role="option" aria-disabled="true">No options</li>
    </ul>
    <p v-if="invalid && message" class="ui-select__error" role="alert">{{ message }}</p>
  </div>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-select {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ui-select__control {
  display: flex;
  align-items: center;
  min-height: var(--broca-touch-min);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  transition:
    border-color var(--broca-transition-fast),
    box-shadow var(--broca-transition-fast);
}
.ui-select--small .ui-select__control {
  min-height: 28px;
}
.ui-select--large .ui-select__control {
  min-height: 48px;
}
.ui-select--hover .ui-select__control {
  border-color: var(--broca-color-primary-strong);
}
.ui-select--focus .ui-select__control,
.ui-select--open .ui-select__control {
  border-color: var(--broca-color-focus);
  box-shadow: var(--broca-focus-ring);
  outline: none;
}
.ui-select--disabled .ui-select__control {
  background: var(--broca-color-surface-raised);
  opacity: 0.65;
  cursor: not-allowed;
}
.ui-select--error .ui-select__control {
  border-color: var(--broca-color-danger);
}
.ui-select__values {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  cursor: text;
}
.ui-select--multiple .ui-select__values {
  flex-wrap: wrap;
  gap: var(--broca-space-1);
  padding: var(--broca-space-1) 0 var(--broca-space-1) var(--broca-space-1);
}
.ui-select__input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  padding: 0 var(--broca-space-3);
  background: transparent;
  color: inherit;
  font: var(--broca-text-sm) / 1.5 var(--broca-font-sans);
}
.ui-select--multiple .ui-select__input {
  flex: 1 1 60px;
  min-width: 60px;
  padding: 0 var(--broca-space-1);
  min-height: 20px;
}
/* 已选项以 tag 展示，便于一眼看出选了哪些（与 main 分支 MultiSelect 一致） */
.ui-select__tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  padding: 1px var(--broca-space-1) 1px var(--broca-space-2);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-primary-soft);
  color: var(--broca-color-primary-strong);
  font-size: var(--broca-text-xs);
  line-height: 1.6;
}
.ui-select__tag-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ui-select__tag-remove {
  min-width: 0;
  min-height: 0;
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: var(--broca-text-xs);
  line-height: 1;
  opacity: 0.7;
}
@media (hover: hover) {
  .ui-select__tag-remove:hover {
    opacity: 1;
  }
}
.ui-select__input::placeholder {
  color: var(--broca-color-fg-muted);
}
.ui-select__clear,
.ui-select__arrow {
  padding: 0 var(--broca-space-2);
  color: var(--broca-color-fg-muted);
  background: transparent;
}
.ui-select__clear {
  border: 0;
  cursor: pointer;
  font-size: var(--broca-text-lg);
}
.ui-select__dropdown {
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
/* 触摸端的搜索行：贴在列表顶部，列表滚动时不跟着滚走。 */
.ui-select__search-item {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 0 0 var(--broca-space-1);
  background: var(--broca-color-surface);
}
.ui-select__search {
  width: 100%;
  box-sizing: border-box;
  min-height: var(--broca-touch-min);
  padding: 0 var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  /* iOS 上 < 16px 的输入框聚焦会放大页面。 */
  font-size: max(16px, var(--broca-text-sm));
}
.ui-select__option {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-2) var(--broca-space-3);
  border-radius: var(--broca-radius-sm);
  cursor: pointer;
  font-size: var(--broca-text-sm);
}
.ui-select__check {
  flex-shrink: 0;
  width: 1em;
  color: var(--broca-color-primary-strong);
  font-size: var(--broca-text-xs);
}
.ui-select__option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ui-select__option--active {
  background: var(--broca-color-surface-raised);
}

@media (hover: hover) {
  .ui-select__option:hover {
    background: var(--broca-color-surface-raised);
  }
}
.ui-select__option--selected {
  color: var(--broca-color-primary-strong);
  background: var(--broca-color-primary-soft);
}
.ui-select__option[aria-disabled='true'] {
  opacity: 0.5;
  cursor: not-allowed;
}
.ui-select__empty {
  padding: var(--broca-space-2) var(--broca-space-3);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
}
.ui-select__error {
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
}
</style>
