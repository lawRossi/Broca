<script setup lang="ts">
/**
 * 与 Web 版 Agent 配置弹窗对齐的多选输入组件。
 *
 * 行为对应 <el-select multiple filterable default-first-option :reserve-keyword="false">：
 * - 已选项以 tag 形式显示在输入框内，tag 上的 × 可移除；
 * - 输入框内直接输入即可过滤候选列表；
 * - 回车优先选中第一条匹配项；无匹配项时不做任何操作（不允许自定义新建）；
 * - 选中后清空搜索词，下拉保持展开，方便连续多选；
 * - 点击组件外部自动收起下拉。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  addValue,
  buildDropdownItems,
  removeValue,
  resolveEnterTarget,
  toggleValue,
  type SelectOption,
} from '../utils/multiSelect'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    options: string[]
    placeholder?: string
  }>(),
  { placeholder: '选择或输入名称' }
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const rootEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLInputElement | null>(null)
const open = ref(false)
const keyword = ref('')

const dropdownItems = computed<SelectOption[]>(() =>
  buildDropdownItems(props.options, keyword.value, props.modelValue)
)

function activate() {
  open.value = true
  inputEl.value?.focus()
}

function commit(next: string[]) {
  emit('update:modelValue', next)
}

function onOptionClick(item: SelectOption) {
  commit(toggleValue(props.modelValue, item.value))
  keyword.value = '' // :reserve-keyword="false"
  inputEl.value?.focus()
}

function onEnter() {
  const target = resolveEnterTarget(keyword.value, props.options)
  if (target) commit(addValue(props.modelValue, target))
  keyword.value = ''
  inputEl.value?.focus()
}

function onBackspace() {
  if (!keyword.value && props.modelValue.length) {
    commit(removeValue(props.modelValue, props.modelValue[props.modelValue.length - 1]))
  }
}

function onRemove(value: string) {
  commit(removeValue(props.modelValue, value))
}

function handleDocumentClick(e: MouseEvent) {
  if (rootEl.value && !rootEl.value.contains(e.target as Node)) {
    open.value = false
    keyword.value = ''
  }
}

onMounted(() => document.addEventListener('click', handleDocumentClick))
onUnmounted(() => document.removeEventListener('click', handleDocumentClick))
</script>

<template>
  <div ref="rootEl" class="ms-select" @click="activate">
    <div class="ms-control">
      <span v-for="value in modelValue" :key="value" class="ms-tag">
        {{ value }}
        <span class="ms-tag-remove" title="移除" @click.stop="onRemove(value)">×</span>
      </span>
      <input
        ref="inputEl"
        v-model="keyword"
        class="ms-input"
        :placeholder="modelValue.length ? '' : placeholder"
        @keydown.enter.prevent="onEnter"
        @keydown.backspace="onBackspace"
        @focus="open = true"
      />
      <span class="ms-caret" :class="{ 'ms-caret-open': open }">▾</span>
    </div>
    <div v-if="open" class="ms-dropdown">
      <div v-if="!dropdownItems.length" class="ms-empty">无匹配项</div>
      <div
        v-for="item in dropdownItems"
        :key="item.value"
        class="ms-option"
        :class="{ 'ms-option-selected': item.selected }"
        @click.stop="onOptionClick(item)"
      >
        <span class="ms-option-check">{{ item.selected ? '✓' : '' }}</span>
        <span class="ms-option-label">{{ item.label }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ms-select {
  position: relative;
  width: 100%;
}

.ms-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 3px 22px 3px 6px;
  background: var(--input-background, var(--bg-primary));
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: text;
  box-sizing: border-box;
}

.ms-control:hover,
.ms-select:focus-within .ms-control {
  border-color: var(--focus-border);
}

.ms-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 1px 5px;
  background: rgba(0, 127, 212, 0.15);
  color: var(--text-link);
  font-size: 11px;
  border-radius: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ms-tag-remove {
  cursor: pointer;
  font-weight: bold;
  color: var(--text-secondary);
  line-height: 1;
}

.ms-tag-remove:hover {
  color: var(--error-fg);
}

.ms-input {
  flex: 1;
  min-width: 60px;
  padding: 2px 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
}

.ms-input::placeholder {
  color: var(--text-secondary);
  opacity: 0.7;
}

.ms-caret {
  position: absolute;
  top: 50%;
  right: 7px;
  transform: translateY(-50%);
  color: var(--text-secondary);
  font-size: 10px;
  pointer-events: none;
  transition: transform 0.15s ease;
}

.ms-caret-open {
  transform: translateY(-50%) rotate(180deg);
}

.ms-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 210;
  max-height: 180px;
  overflow-y: auto;
  background: var(--bg-primary, #252526);
  border: 1px solid var(--border-color, #3c3c3c);
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.ms-option {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}

.ms-option:hover {
  background: var(--list-hover-background, rgba(255, 255, 255, 0.06));
}

.ms-option-check {
  flex-shrink: 0;
  width: 12px;
  color: var(--text-link);
  font-size: 11px;
}

.ms-option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ms-empty {
  padding: 8px 10px;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
</style>
