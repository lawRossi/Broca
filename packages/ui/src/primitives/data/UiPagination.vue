<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    currentPage?: number
    pageSize?: number
    pageSizes?: readonly number[]
    total?: number
    layout?: string
    small?: boolean
    background?: boolean
    /** 最多直接展示的页码按钮数量（含首尾页，奇数，>=5），超出用省略号折叠。 */
    pagerCount?: number
  }>(),
  {
    currentPage: 1,
    pageSize: 10,
    pageSizes: () => [10, 20, 50, 100],
    total: 0,
    layout: 'prev, pager, next',
    pagerCount: 7,
  },
)

const emit = defineEmits<{
  'update:currentPage': [value: number]
  'current-change': [value: number]
  'size-change': [value: number]
}>()

const pageCount = computed(() => Math.max(1, Math.ceil(props.total / Math.max(1, props.pageSize))))

/** 页码数量必须是 >=5 的奇数，与 Element Plus 的 pager-count 语义保持一致。 */
const windowSize = computed(() => {
  const raw = Math.floor(props.pagerCount)
  if (!Number.isFinite(raw)) return 7
  const odd = raw % 2 === 0 ? raw + 1 : raw
  return Math.max(5, Math.min(21, odd))
})

/**
 * 窗口化页码：始终保留首页与末页，中间固定 `windowSize - 2` 个页码，
 * 超出部分折叠为省略号，避免页数多时渲染出一长串按钮。
 */
const pagerItems = computed<Array<number | 'ellipsis'>>(() => {
  const count = pageCount.value
  const size = windowSize.value
  if (count <= size) {
    return Array.from({ length: count }, (_, index) => index + 1)
  }
  const middle = size - 2
  const current = Math.min(count, Math.max(1, props.currentPage))
  // 让当前页尽量居中，同时保证窗口落在 [2, count - 1] 区间内
  const start = Math.max(2, Math.min(current - Math.floor(middle / 2), count - middle))
  const items: Array<number | 'ellipsis'> = [1]
  if (start > 2) items.push('ellipsis')
  for (let page = start; page < start + middle; page += 1) items.push(page)
  if (start + middle < count) items.push('ellipsis')
  items.push(count)
  return items
})

/** 点击省略号时按一个窗口的距离跳转，快速跨越多页。 */
function jumpEllipsis(direction: -1 | 1): void {
  const middle = windowSize.value - 2
  go(props.currentPage + direction * middle)
}

function go(page: number): void {
  const next = Math.min(pageCount.value, Math.max(1, page))
  if (next === props.currentPage) return
  emit('update:currentPage', next)
  emit('current-change', next)
}

function changeSize(event: Event): void {
  const size = Number((event.target as HTMLSelectElement).value)
  emit('size-change', size)
}
</script>

<template>
  <nav
    class="ui-pagination"
    :class="{ 'ui-pagination--small': small, 'ui-pagination--background': background }"
    aria-label="Pagination"
  >
    <span v-if="layout.includes('total')" class="ui-pagination__total">Total {{ total }}</span>
    <label v-if="layout.includes('sizes')" class="ui-pagination__sizes">
      <span class="ui-pagination__sr">Page size</span>
      <select :value="pageSize" @change="changeSize">
        <option v-for="size in pageSizes" :key="size" :value="size">{{ size }} / page</option>
      </select>
    </label>
    <button type="button" :disabled="currentPage <= 1" aria-label="Previous page" @click="go(currentPage - 1)">
      ‹
    </button>
    <span class="ui-pagination__pages">
      <template v-for="(item, index) in pagerItems" :key="`${item}-${index}`">
        <button
          v-if="item === 'ellipsis'"
          type="button"
          class="ui-pagination__ellipsis"
          :aria-label="index === 1 ? 'Jump to previous pages' : 'Jump to next pages'"
          @click="jumpEllipsis(index === 1 ? -1 : 1)"
        >
          …
        </button>
        <button
          v-else
          type="button"
          :aria-current="item === currentPage ? 'page' : undefined"
          :aria-label="`Page ${item}`"
          :class="{ 'is-active': item === currentPage }"
          @click="go(item)"
        >
          {{ item }}
        </button>
      </template>
    </span>
    <button type="button" :disabled="currentPage >= pageCount" aria-label="Next page" @click="go(currentPage + 1)">
      ›
    </button>
    <label v-if="layout.includes('jumper')" class="ui-pagination__jumper">
      <span class="ui-pagination__sr">Jump to page</span>
      <input
        type="number"
        min="1"
        :max="pageCount"
        :value="currentPage"
        @change="go(Number(($event.target as HTMLInputElement).value))"
      />
    </label>
  </nav>
</template>

<style scoped>
.ui-pagination {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  color: var(--broca-color-fg);
}
.ui-pagination button,
.ui-pagination select,
.ui-pagination input {
  min-height: var(--broca-touch-min);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: inherit;
}
.ui-pagination__pages {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.ui-pagination__pages > button {
  min-width: 2rem;
  padding-inline: var(--broca-space-1);
}
.ui-pagination button.is-active {
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast);
}
.ui-pagination__ellipsis {
  border-color: transparent;
  background: transparent;
  letter-spacing: 0.05em;
}
.ui-pagination__pages > button.ui-pagination__ellipsis {
  min-width: auto;
}
.ui-pagination button:focus-visible {
  outline: var(--broca-focus-ring);
}
.ui-pagination--background button {
  background: var(--broca-color-surface-raised);
}
.ui-pagination--background .ui-pagination__ellipsis {
  background: transparent;
}
.ui-pagination--small button {
  min-height: calc(var(--broca-touch-min) * 0.75);
}
.ui-pagination__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
}
</style>
