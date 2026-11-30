<script setup lang="ts">
/**
 * Task 1.2 — named-slot mount for `slot` contributions (`header-actions`, `dialogs`, …).
 *
 * Renders the contribution components directly: **no wrapper element**, and nothing at
 * all while the slot has no contribution, so `<ExtensionSlot name="dialogs" />` is a
 * DOM no-op until an extension actually contributes there.
 *
 * `scope` is forwarded with `v-bind`, which is the only input channel for slot
 * contributions (same rule as `screen`).
 */
import { computed } from 'vue'
import type { SlotName } from '@broca/ui'
import { useExtensionRegistryOrNull } from './keys'

const props = defineProps<{
  name: SlotName
  scope?: Record<string, unknown>
}>()

const registry = useExtensionRegistryOrNull()
const entries = computed(() => registry?.contributionsFor(props.name) ?? [])
</script>

<template>
  <component
    :is="entry.component"
    v-for="entry in entries"
    :key="`${entry.extensionId}:${entry.id}`"
    v-bind="props.scope ?? {}"
  />
</template>
