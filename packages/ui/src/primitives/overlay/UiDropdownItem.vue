<script setup lang="ts">
import { inject } from 'vue'
import { DROPDOWN_CONTEXT } from './dropdown-context.ts'

const props = withDefaults(defineProps<{ command?: unknown; disabled?: boolean; divided?: boolean }>(), {
  disabled: false,
  divided: false,
})

const dropdown = inject(DROPDOWN_CONTEXT, null)

function activate(): void {
  if (props.disabled) return
  dropdown?.select(props.command)
}
</script>

<template>
  <button
    type="button"
    class="ui-dropdown-item"
    :class="{ 'ui-dropdown-item--divided': divided }"
    role="menuitem"
    :aria-disabled="disabled || undefined"
    :tabindex="disabled ? -1 : 0"
    :disabled="disabled"
    @click="activate"
    @keydown.enter="activate"
    @keydown.space.prevent="activate"
  >
    <slot />
  </button>
</template>

<style scoped>
.ui-dropdown-item {
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 0;
  border-radius: var(--broca-radius-sm);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ui-dropdown-item:focus-visible {
  background: var(--broca-color-primary-soft);
  outline: var(--broca-focus-ring);
}

@media (hover: hover) {
  .ui-dropdown-item:hover {
    background: var(--broca-color-primary-soft);
    outline: var(--broca-focus-ring);
  }
}
.ui-dropdown-item[disabled] {
  opacity: 0.5;
  cursor: not-allowed;
}
.ui-dropdown-item--divided {
  border-top: 1px solid var(--broca-color-border);
}
</style>
