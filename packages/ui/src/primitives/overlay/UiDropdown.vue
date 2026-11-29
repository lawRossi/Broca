<script setup lang="ts">
import { provide, ref } from 'vue'

import { DROPDOWN_CONTEXT, type DropdownContext } from './dropdown-context.ts'

const props = withDefaults(defineProps<{ trigger?: 'hover' | 'click' | 'contextmenu' }>(), { trigger: 'hover' })
const emit = defineEmits<{ command: [command: unknown] }>()

const open = ref(false)

function select(command: unknown): void {
  emit('command', command)
  open.value = false
}

provide<DropdownContext>(DROPDOWN_CONTEXT, { select, close: () => (open.value = false) })

function toggle(): void {
  if (props.trigger !== 'hover') open.value = !open.value
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    open.value = true
  } else if (event.key === 'Escape') {
    open.value = false
  }
}

function onMouseEnter(): void {
  if (props.trigger === 'hover') open.value = true
}

function onMouseLeave(): void {
  if (props.trigger === 'hover') open.value = false
}
</script>

<template>
  <span class="ui-dropdown" @mouseenter="onMouseEnter" @mouseleave="onMouseLeave" @keydown="onKeydown">
    <span
      class="ui-dropdown__trigger"
      @click="toggle"
      @contextmenu.prevent="props.trigger === 'contextmenu' && (open = true)"
    >
      <slot />
    </span>
    <div v-show="open" class="ui-dropdown__menu" role="menu" @click.stop>
      <slot name="dropdown" />
    </div>
  </span>
</template>

<style scoped>
.ui-dropdown {
  position: relative;
  display: inline-flex;
}
.ui-dropdown__menu {
  position: absolute;
  z-index: 1100;
  top: 100%;
  left: 0;
  min-width: 160px;
  padding: var(--broca-space-1);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  box-shadow: var(--broca-shadow-md);
}
</style>
