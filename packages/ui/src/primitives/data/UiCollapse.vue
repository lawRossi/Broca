<script setup lang="ts">
import { provide, ref, watch } from 'vue'

type Active = string | string[]

const props = withDefaults(defineProps<{ modelValue?: Active; accordion?: boolean }>(), { accordion: false })
const emit = defineEmits<{ 'update:modelValue': [value: Active] }>()

const internal = ref<Active>(props.modelValue ?? (props.accordion ? '' : []))

watch(
  () => props.modelValue,
  (value) => {
    if (value !== undefined) internal.value = value
  },
)

function isOpen(name: string): boolean {
  return Array.isArray(internal.value) ? internal.value.includes(name) : internal.value === name
}

function toggle(name: string): void {
  let next: Active
  if (props.accordion) {
    next = isOpen(name) ? '' : name
  } else {
    const set = new Set(Array.isArray(internal.value) ? internal.value : internal.value ? [internal.value] : [])
    if (set.has(name)) set.delete(name)
    else set.add(name)
    next = [...set]
  }
  internal.value = next
  emit('update:modelValue', next)
}

provide('ui-collapse', { isOpen, toggle })
</script>

<template>
  <div class="ui-collapse"><slot /></div>
</template>

<style scoped>
.ui-collapse {
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
}
</style>
