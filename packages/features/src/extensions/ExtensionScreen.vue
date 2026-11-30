<script setup lang="ts">
/**
 * Task 1.2 — whole-screen mount for `screen` contributions.
 *
 * `scope` is bound with `v-bind` onto the contribution component: this is the **only**
 * way a host passes screen input (the Web `/files?path=…` deep link relies on it), and
 * the extension declares those keys as its own props.
 *
 * With no contribution the screen renders an explicit placeholder instead of a blank
 * page: the route still exists (routes are owned by the host), but the feature behind
 * it is provided by an extension that is currently disabled.
 */
import { computed, inject } from 'vue'
import { BrocaNavigationKey } from '../navigation'
import { useExtensionRegistryOrNull } from './keys'

const props = defineProps<{
  name: string
  scope?: Record<string, unknown>
}>()

const registry = useExtensionRegistryOrNull()
const navigation = inject(BrocaNavigationKey, null)
const entry = computed(() => registry?.screenFor(props.name))

function backToChat(): void {
  navigation?.navigate({ screen: 'chat' })
}
</script>

<template>
  <component :is="entry.component" v-if="entry" v-bind="props.scope ?? {}" />
  <div v-else class="broca-extension-screen-missing" data-testid="extension-screen-missing">
    <p class="broca-extension-screen-missing__text">该页面由扩展提供，当前未启用</p>
    <button
      type="button"
      class="broca-extension-screen-missing__back"
      data-testid="extension-screen-missing-back"
      @click="backToChat"
    >
      返回聊天
    </button>
  </div>
</template>

<style scoped>
.broca-extension-screen-missing {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-3);
  min-height: 240px;
  padding: var(--broca-space-6);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
  text-align: center;
}

.broca-extension-screen-missing__back {
  padding: var(--broca-space-2) var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font: inherit;
  cursor: pointer;
}

.broca-extension-screen-missing__back:focus-visible {
  outline: 2px solid var(--broca-color-focus);
  outline-offset: 2px;
}
</style>
