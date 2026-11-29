<script setup lang="ts">
import { inject, onBeforeUnmount, watch } from 'vue'

const props = withDefaults(defineProps<{ name: string; label: string; disabled?: boolean }>(), { disabled: false })
const tabs = inject<{
  register(pane: { name: string; label: string; disabled?: boolean }): void
  unregister(name: string): void
  active: { value: string }
} | null>('ui-tabs', null)

watch(
  () => [props.name, props.label, props.disabled],
  () => tabs?.register({ name: props.name, label: props.label, disabled: props.disabled }),
  { immediate: true },
)
onBeforeUnmount(() => tabs?.unregister(props.name))
</script>

<template>
  <section v-show="tabs?.active.value === name" :id="`ui-tabpanel-${name}`" role="tabpanel" :aria-label="label">
    <slot />
  </section>
</template>
