<script setup lang="ts">
/**
 * 列表分页条（定时任务 / 任务管理共用）。
 *
 * `@broca/ui` 的 `UiPagination` 文案是英文（`Total 12` / `20 / page`），
 * 而 `main` 分支 web 版用 Element Plus 的 `total, sizes, prev, pager, next`
 * 中文文案；这里按同样布局手写，保证两端一致且与 main 视觉对齐。
 */
import { computed, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    currentPage?: number
    pageSize?: number
    total?: number
    pageSizes?: readonly number[]
  }>(),
  { currentPage: 1, pageSize: 20, total: 0, pageSizes: () => [10, 20, 50, 100] },
)

const emit = defineEmits<{
  'update:currentPage': [value: number]
  'update:pageSize': [value: number]
}>()

const pageCount = computed(() => Math.max(1, Math.ceil(props.total / Math.max(1, props.pageSize))))

/** 最多展示 7 个页码，超出用省略号折叠。 */
const pages = computed<Array<number | '…'>>(() => {
  const count = pageCount.value
  const current = props.currentPage
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1)
  const list: Array<number | '…'> = [1]
  const start = Math.max(2, current - 2)
  const end = Math.min(count - 1, current + 2)
  if (start > 2) list.push('…')
  for (let page = start; page <= end; page += 1) list.push(page)
  if (end < count - 1) list.push('…')
  list.push(count)
  return list
})

const size = ref(props.pageSize)
watch(
  () => props.pageSize,
  (value) => {
    size.value = value
  },
)

function go(page: number): void {
  const next = Math.min(pageCount.value, Math.max(1, page))
  if (next !== props.currentPage) emit('update:currentPage', next)
}

function changeSize(event: Event): void {
  const value = Number((event.target as HTMLSelectElement).value)
  size.value = value
  if (value !== props.pageSize) emit('update:pageSize', value)
}
</script>

<template>
  <div class="broca-pagination" data-testid="list-pagination">
    <span class="broca-pagination__total">共 {{ total }} 条</span>
    <span class="broca-pagination__sizes">
      每页
      <select :value="size" aria-label="每页条数" @change="changeSize">
        <option v-for="option in pageSizes" :key="option" :value="option">{{ option }}</option>
      </select>
      条
    </span>
    <div class="broca-pagination__pager">
      <button type="button" :disabled="currentPage <= 1" aria-label="上一页" @click="go(currentPage - 1)">‹</button>
      <template v-for="(page, index) in pages" :key="`${page}-${index}`">
        <span v-if="page === '…'" class="broca-pagination__ellipsis">…</span>
        <button
          v-else
          type="button"
          :class="{ 'is-active': page === currentPage }"
          :aria-current="page === currentPage ? 'page' : undefined"
          @click="go(page)"
        >
          {{ page }}
        </button>
      </template>
      <button type="button" :disabled="currentPage >= pageCount" aria-label="下一页" @click="go(currentPage + 1)">
        ›
      </button>
    </div>
  </div>
</template>

<style scoped>
.broca-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3) var(--broca-space-4);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-pagination__sizes select {
  min-height: 1.75rem;
  margin-inline: var(--broca-space-1);
  padding: 0 var(--broca-space-1);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 6px);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
}
.broca-pagination__pager {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-pagination__pager button {
  min-width: 1.75rem;
  min-height: 1.75rem;
  padding: 0 var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 6px);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm, 0.875rem);
  cursor: pointer;
}
.broca-pagination__pager button:hover:not(:disabled) {
  border-color: var(--broca-color-primary);
  color: var(--broca-color-primary);
}
.broca-pagination__pager button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.broca-pagination__pager button.is-active {
  border-color: var(--broca-color-primary);
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast, #fff);
}
.broca-pagination__ellipsis {
  padding-inline: var(--broca-space-1);
}
@media (max-width: 640px) {
  .broca-pagination {
    justify-content: center;
    gap: var(--broca-space-2);
  }
  .broca-pagination__total {
    display: none;
  }
}
</style>
