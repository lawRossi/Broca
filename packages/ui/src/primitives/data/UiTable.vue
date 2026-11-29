<script setup lang="ts">
import { computed, provide, reactive, ref } from 'vue'
import type { TableColumn, TableContext } from './table-context.ts'
import { TABLE_CONTEXT } from './table-context.ts'

type Row = Record<string, unknown>

const props = withDefaults(
  defineProps<{
    data: readonly Row[]
    stripe?: boolean
    border?: boolean
    size?: 'small' | 'default' | 'large'
    loading?: boolean
    emptyText?: string
  }>(),
  { stripe: false, border: false, size: 'default', loading: false, emptyText: 'No data' },
)

const emit = defineEmits<{ 'row-click': [row: Row] }>()
const columns = reactive<TableColumn[]>([])
const sort = ref<{ prop: string; direction: 'ascending' | 'descending' } | null>(null)

provide<TableContext>(TABLE_CONTEXT, {
  register(column) {
    const index = columns.findIndex((item) => item.label === column.label && item.prop === column.prop)
    if (index >= 0) columns[index] = column
    else columns.push(column)
  },
  unregister(label) {
    const index = columns.findIndex((item) => item.label === label)
    if (index >= 0) columns.splice(index, 1)
  },
})

const rows = computed(() => {
  if (!sort.value) return props.data
  const { prop, direction } = sort.value
  const sign = direction === 'ascending' ? 1 : -1
  return [...props.data].sort((a, b) => {
    const left = String(a[prop] ?? '')
    const right = String(b[prop] ?? '')
    return left.localeCompare(right) * sign
  })
})

function toggleSort(column: TableColumn): void {
  if (!column.sortable || !column.prop) return
  const prop = column.prop
  const direction = sort.value?.prop === prop && sort.value.direction === 'ascending' ? 'descending' : 'ascending'
  sort.value = { prop, direction }
}

function ariaSort(column: TableColumn): 'none' | 'ascending' | 'descending' {
  if (!column.sortable) return 'none'
  const current = sort.value
  if (!current) return 'none'
  return current.prop === column.prop ? current.direction : 'none'
}

function cell(row: Row, column: TableColumn): string {
  return column.prop ? String(row[column.prop] ?? '') : ''
}
</script>

<template>
  <div class="ui-table" :class="[`ui-table--${size}`, { 'ui-table--stripe': stripe, 'ui-table--border': border }]">
    <div class="ui-table__columns" aria-hidden="true"><slot /></div>
    <table role="table">
      <thead>
        <tr role="row">
          <th
            v-for="column in columns"
            :key="`${column.prop ?? ''}-${column.label}`"
            role="columnheader"
            :aria-sort="ariaSort(column)"
            :class="column.className"
            :style="{ width: column.width, minWidth: column.minWidth }"
          >
            <button
              v-if="column.sortable"
              type="button"
              class="ui-table__sort"
              @click="toggleSort(column)"
              @keydown.enter.prevent="toggleSort(column)"
              @keydown.space.prevent="toggleSort(column)"
            >
              {{ column.label }} <span aria-hidden="true">{{ ariaSort(column) === 'descending' ? '▼' : '▲' }}</span>
            </button>
            <template v-else>{{ column.label }}</template>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, index) in rows"
          :key="index"
          role="row"
          tabindex="0"
          @click="emit('row-click', row)"
          @keydown.enter="emit('row-click', row)"
        >
          <td
            v-for="column in columns"
            :key="`${column.prop ?? ''}-${column.label}`"
            role="gridcell"
            :class="column.className"
          >
            <slot
              :name="`cell-${column.prop ?? column.label}`"
              :row="row"
              :value="column.prop ? row[column.prop] : undefined"
            >
              {{ cell(row, column) }}
            </slot>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-if="loading" class="ui-table__state" role="status">Loading…</div>
    <div v-else-if="rows.length === 0" class="ui-table__state">{{ emptyText }}</div>
  </div>
</template>

<style scoped>
.ui-table {
  width: 100%;
  overflow: auto;
  color: var(--broca-color-fg);
  background: var(--broca-color-surface);
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  padding: var(--broca-space-2) var(--broca-space-3);
  text-align: left;
  border-bottom: 1px solid var(--broca-color-border);
}
.ui-table--small th,
.ui-table--small td {
  padding: var(--broca-space-1) var(--broca-space-2);
  font-size: var(--broca-text-sm);
}
.ui-table--border th,
.ui-table--border td {
  border: 1px solid var(--broca-color-border);
}
.ui-table--stripe tbody tr:nth-child(even) {
  background: var(--broca-color-surface-raised);
}
.ui-table__sort {
  min-height: var(--broca-touch-min);
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.ui-table__sort:focus-visible {
  outline: var(--broca-focus-ring);
}
.ui-table__columns {
  display: none;
}
.ui-table__state {
  padding: var(--broca-space-6);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
</style>
