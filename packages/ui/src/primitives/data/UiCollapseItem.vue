<script setup lang="ts">
import { inject } from 'vue'

const props = defineProps<{ name: string; title: string; disabled?: boolean }>()
const collapse = inject<{ isOpen(name: string): boolean; toggle(name: string): void } | null>('ui-collapse', null)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!props.disabled) collapse?.toggle(props.name)
  }
}
</script>

<template>
  <section class="ui-collapse-item">
    <h3>
      <button
        type="button"
        class="ui-collapse-item__header"
        :aria-expanded="collapse?.isOpen(name) ?? false"
        :aria-controls="`ui-collapse-${name}`"
        :disabled="disabled"
        :tabindex="disabled ? -1 : 0"
        @click="!disabled && collapse?.toggle(name)"
        @keydown="onKeydown"
      >
        <span aria-hidden="true">{{ collapse?.isOpen(name) ? '−' : '+' }}</span> {{ title }}
      </button>
    </h3>
    <div v-show="collapse?.isOpen(name)" :id="`ui-collapse-${name}`" role="region" :aria-label="title">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.ui-collapse-item + .ui-collapse-item {
  border-top: 1px solid var(--broca-color-border);
}
.ui-collapse-item__header {
  /* `width: 100%` + 左右 padding：webview 没有全局 border-box reset，不声明就会
     比容器宽 2×space-3。 */
  box-sizing: border-box;
  width: 100%;
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ui-collapse-item__header:focus-visible {
  outline: var(--broca-focus-ring);
}
.ui-collapse-item > div {
  padding: 0 var(--broca-space-3) var(--broca-space-3);
}
</style>
