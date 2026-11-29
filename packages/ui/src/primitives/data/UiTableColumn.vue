<script setup lang="ts">
import { inject, onBeforeUnmount, watch } from 'vue'
import { TABLE_CONTEXT } from './table-context.ts'

const props = withDefaults(
  defineProps<{
    prop?: string
    label?: string
    width?: string
    minWidth?: string
    fixed?: boolean | string
    className?: string
    sortable?: boolean
  }>(),
  { label: '', sortable: false },
)

const table = inject(TABLE_CONTEXT, null)
const column = () => ({
  prop: props.prop,
  label: props.label || props.prop || '',
  width: props.width,
  minWidth: props.minWidth,
  fixed: props.fixed,
  className: props.className,
  sortable: props.sortable,
})

watch(
  () => [props.prop, props.label, props.width, props.minWidth, props.fixed, props.className, props.sortable],
  () => table?.register(column()),
  { immediate: true },
)
onBeforeUnmount(() => table?.unregister(props.label || props.prop || ''))
</script>

<template>
  <span class="ui-table-column-slot"><slot /></span>
</template>

<style scoped>
.ui-table-column-slot {
  display: none;
}
</style>
