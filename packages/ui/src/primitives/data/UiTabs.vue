<script setup lang="ts">
import { computed, provide, reactive } from 'vue'

interface Pane {
  name: string
  label: string
  disabled?: boolean
}

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const panes = reactive<Pane[]>([])

provide('ui-tabs', {
  register(pane: Pane) {
    const index = panes.findIndex((item) => item.name === pane.name)
    if (index >= 0) panes[index] = pane
    else panes.push(pane)
  },
  unregister(name: string) {
    const index = panes.findIndex((item) => item.name === name)
    if (index >= 0) panes.splice(index, 1)
  },
  active: computed(() => props.modelValue),
})

function select(pane: Pane): void {
  if (pane.disabled) return
  emit('update:modelValue', pane.name)
}

function onKeydown(event: KeyboardEvent, index: number): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
  event.preventDefault()
  const step = event.key === 'ArrowRight' ? 1 : -1
  for (let offset = 1; offset <= panes.length; offset++) {
    const next = panes[(index + step * offset + panes.length * offset) % panes.length]
    if (next && !next.disabled) {
      select(next)
      const list = (event.currentTarget as HTMLElement).closest('[role="tablist"]')
      list?.querySelectorAll<HTMLElement>('[role="tab"]')[panes.indexOf(next)]?.focus()
      return
    }
  }
}
</script>

<template>
  <div class="ui-tabs">
    <div role="tablist" class="ui-tabs__list">
      <button
        v-for="(pane, index) in panes"
        :key="pane.name"
        type="button"
        role="tab"
        :aria-selected="pane.name === modelValue"
        :aria-controls="`ui-tabpanel-${pane.name}`"
        :aria-disabled="pane.disabled || undefined"
        :tabindex="pane.name === modelValue ? 0 : -1"
        :class="{ 'is-active': pane.name === modelValue }"
        @click="select(pane)"
        @keydown="onKeydown($event, index)"
      >
        {{ pane.label }}
      </button>
    </div>
    <slot />
  </div>
</template>

<style scoped>
.ui-tabs__list {
  display: flex;
  gap: var(--broca-space-1);
  border-bottom: 1px solid var(--broca-color-border);
  /* R3.5 / D4: 5 tabs used to be `nowrap` with no scroll container, so the strip
     pushed the page to scrollWidth 399 at a 375px viewport. Scrolling the strip
     itself keeps the page inside the viewport without changing the wide layout
     (no wrap when there is room), so the desktop baselines are unaffected. */
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
}
.ui-tabs__list::-webkit-scrollbar {
  display: none;
}
.ui-tabs__list button {
  flex: 0 0 auto;
  white-space: nowrap;
  min-height: var(--broca-touch-min);
  padding: 0 var(--broca-space-3);
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  /* WCAG AA：`--broca-color-fg-muted`(#909399) 在 `--broca-color-bg`(#f5f7fa) 上只有 2.86:1，
     标签页文案属于正文文本，必须用 `--broca-color-fg`（13:1）才能过 axe color-contrast。 */
  color: var(--broca-color-fg);
  cursor: pointer;
}
.ui-tabs__list button.is-active {
  color: var(--broca-color-primary-strong);
  border-bottom-color: var(--broca-color-primary);
}
.ui-tabs__list button:focus-visible {
  outline: var(--broca-focus-ring);
}
</style>
