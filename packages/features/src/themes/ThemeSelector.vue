<script setup lang="ts">
/**
 * Task 3.6 — shared theme selector (C14).
 * Uses @broca/ui primitives (UiSelect) so the shared layer does not introduce a
 * second design system. No platform imports beyond the injected platform id.
 *
 * 三选项、按平台命名（R1.4 三态模式）：
 * - Web：跟随系统 / 浅色 / 深色
 * - VS Code：跟随 IDE / 浅色 / 深色
 * 选中值来自 `theme.mode()`，所以「跟随」模式不会因为当前主题恰好是 dark 就显示成「深色」。
 */
import { computed, inject } from 'vue'
import { usePlatform } from '@broca/protocol'
import { UiSelect } from '@broca/ui'
import { ThemeApiKey } from './ThemeProvider'
import { useTheme, VSCODE_FOLLOW } from './useTheme'

const ctx = usePlatform()
// ThemeProvider (installed by createBrocaPlugin) owns the single shared theme API;
// the fallback keeps the selector mountable in unit tests without the plugin.
const theme = inject(ThemeApiKey, null) ?? useTheme()

const FOLLOW_VALUE = { system: '__system', ide: '__ide' } as const

const followOption = computed(() =>
  ctx.platform === 'vscode'
    ? { label: '跟随 IDE', value: FOLLOW_VALUE.ide }
    : { label: '跟随系统', value: FOLLOW_VALUE.system },
)

/** 内建主题（浅色/深色/跟随 IDE 的实现）不进列表；第三方注册主题按名字追加在后面。 */
const BUILTIN_IDS: readonly string[] = ['light', 'dark', VSCODE_FOLLOW]
const options = computed(() => [
  { ...followOption.value, disabled: false },
  { label: '浅色', value: 'light', disabled: false },
  { label: '深色', value: 'dark', disabled: false },
  ...theme.options.value
    .filter((option) => !BUILTIN_IDS.includes(option.id))
    .map((option) => ({ label: option.label, value: option.id, disabled: false })),
])

const selected = computed(() => {
  const mode = theme.mode()
  if (mode === 'ide' || mode === 'system') return followOption.value.value
  return theme.current.value
})

function onChange(value: unknown) {
  const id = String(value)
  if (id === FOLLOW_VALUE.system) theme.followSystem()
  else if (id === FOLLOW_VALUE.ide) theme.followIDE()
  else theme.setTheme(id)
}
</script>

<template>
  <label class="broca-theme-selector">
    <span>主题</span>
    <UiSelect
      :model-value="selected"
      :options="options"
      aria-label="主题"
      data-testid="theme-select"
      @update:model-value="onChange"
    />
  </label>
</template>

<style scoped>
.broca-theme-selector {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
}
</style>
