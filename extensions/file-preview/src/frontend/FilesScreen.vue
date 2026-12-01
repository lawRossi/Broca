<script setup lang="ts">
import { computed, ref } from 'vue'
import { CapabilityGate, UiButton } from '@broca/ui'
// Task 3.4 — 从 `packages/features` **具名 import**（不用 `ctx.features`：内置扩展阶段
// 共享运行时未补齐，读它会抛 `host runtime globals missing`）；具名 import 可 tree-shake。
import { useScreenNavigation, type NavigationPort } from '@broca/features'

export interface FileRow {
  readonly name: string
  readonly path: string
  readonly is_dir: boolean
  readonly size?: number
  readonly modified_time?: number
  readonly permissions?: string
  readonly readable?: boolean
}

const props = withDefaults(
  defineProps<{
    files: readonly FileRow[]
    currentPath?: string
    parentPath?: string
    /**
     * 浏览边界（后端 `root_path`，带会话时就是会话 workspace）。
     *
     * 面包屑必须裁到边界以内：`/ws/proj/src` 若照旧渲染 `ws` / `proj`，点一下就是一次
     * 越界 403。边界缺失（没有会话）时保持改造前的「从 `/` 开始」行为。
     */
    basePath?: string
    loading?: boolean
    navigation?: NavigationPort | null
  }>(),
  { currentPath: '.', parentPath: undefined, basePath: undefined, loading: false, navigation: undefined },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  open: [path: string, isDir: boolean]
  navigatePath: [path: string]
  navigateUp: []
  openPicker: []
}>()

const nav = useScreenNavigation(emit)
const search = ref('')

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return props.files
  return props.files.filter((f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
})

/** Build breadcrumb segments from the absolute current path, trimmed to `basePath`. */
const crumbs = computed(() => {
  const path = props.currentPath || '.'
  const base = props.basePath && props.basePath !== '/' ? props.basePath.replace(/\/$/, '') : ''
  if (base && (path === base || path.startsWith(`${base}/`))) {
    // 边界内：只列 workspace 以下的部分（workspace 本身由最左侧的根按钮代表）
    return path
      .slice(base.length)
      .split('/')
      .filter(Boolean)
      .map((part, i, parts) => ({ label: part, path: `${base}/${parts.slice(0, i + 1).join('/')}` }))
  }
  if (path === '.' || path === '/') return [] as { label: string; path: string }[]
  const isAbs = path.startsWith('/')
  const parts = path.split('/').filter(Boolean)
  const out: { label: string; path: string }[] = []
  let acc = isAbs ? '' : ''
  parts.forEach((part, i) => {
    acc += (isAbs ? '/' : i === 0 ? '' : '/') + part
    out.push({ label: part, path: isAbs ? acc : parts.slice(0, i + 1).join('/') })
  })
  return out
})

/** 根按钮的字面：有边界时用目录名（用户看到的是「我的项目」而不是笼统的 Root）。 */
const rootLabel = computed(() => {
  const base = (props.basePath || '').replace(/\/$/, '')
  if (!base) return 'Root'
  const name = base.split('/').filter(Boolean).pop()
  return name || base
})

function formatSize(bytes?: number): string {
  if (bytes === undefined || bytes === null) return '-'
  if (bytes === 0) return '0 B'
  const k = 1024
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${units[i]}`
}

function formatTime(seconds?: number): string {
  if (!seconds) return '-'
  const d = new Date(seconds < 1e12 ? seconds * 1000 : seconds)
  if (Number.isNaN(d.getTime())) return '-'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function openRow(file: FileRow): void {
  if (file.is_dir) {
    emit('open', file.path, true)
  } else {
    emit('open', file.path, false)
    nav.go('filePreview', { path: file.path })
  }
}
</script>

<template>
  <section class="broca-files" data-testid="files-screen">
    <header class="broca-files__header">
      <div class="broca-files__title">
        <span class="broca-files__icon" aria-hidden="true">📁</span>
        <h1>File Browser</h1>
        <span class="broca-files__subtitle">Browse and manage files</span>
      </div>
      <div class="broca-files__header-actions">
        <CapabilityGate name="nativeFilePicker">
          <UiButton size="small" data-testid="file-picker" @click="emit('openPicker')">打开文件夹</UiButton>
          <template #fallback><span data-testid="file-picker-hidden" /></template>
        </CapabilityGate>
        <UiButton size="small" @click="nav.go('chat')">返回会话</UiButton>
      </div>
    </header>

    <div class="broca-files__toolbar">
      <UiButton size="small" data-testid="files-up" :disabled="!parentPath" @click="emit('navigateUp')"
        >‹ 返回</UiButton
      >
      <nav class="broca-files__crumbs" aria-label="Breadcrumb">
        <button
          type="button"
          class="broca-files__crumb"
          :title="basePath || 'Root'"
          data-testid="files-crumb-root"
          @click="emit('navigatePath', '.')"
        >
          {{ rootLabel }}
        </button>
        <template v-for="crumb in crumbs" :key="crumb.path">
          <span class="broca-files__sep">/</span>
          <button type="button" class="broca-files__crumb" @click="emit('navigatePath', crumb.path)">
            {{ crumb.label }}
          </button>
        </template>
      </nav>
      <input
        v-model="search"
        class="broca-files__search"
        type="search"
        placeholder="搜索文件..."
        data-testid="files-search"
      />
    </div>

    <div class="broca-files__table-wrap">
      <table class="broca-files__table">
        <thead>
          <tr>
            <th class="col-name">NAME</th>
            <th class="col-size">SIZE</th>
            <th class="col-time">MODIFIED</th>
            <th class="col-perm">PERMISSIONS</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="file in filtered"
            :key="file.path"
            class="broca-files__row"
            data-testid="file-row"
            :title="file.is_dir ? '进入目录' : '预览文件'"
            @click="openRow(file)"
          >
            <td class="col-name">
              <button
                type="button"
                class="broca-files__name"
                data-testid="file-open"
                :aria-label="file.is_dir ? `进入 ${file.name}` : `预览 ${file.name}`"
                @click.stop="openRow(file)"
              >
                <span class="broca-files__file-icon" aria-hidden="true">{{ file.is_dir ? '📁' : '📄' }}</span>
                <span>{{ file.name }}</span>
              </button>
            </td>
            <td class="col-size">{{ file.is_dir ? '-' : formatSize(file.size) }}</td>
            <td class="col-time">{{ formatTime(file.modified_time) }}</td>
            <td class="col-perm">
              <code>{{ file.permissions || '-' }}</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="loading" class="broca-files__empty" role="status">加载中…</p>
      <p v-else-if="!filtered.length" class="broca-files__empty">暂无文件</p>
    </div>
    <slot />
  </section>
</template>

<style scoped>
.broca-files {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-files__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
  flex-wrap: wrap;
}
.broca-files__title {
  display: flex;
  align-items: baseline;
  gap: var(--broca-space-2);
}
.broca-files__title h1 {
  margin: 0;
  font-size: var(--broca-text-xl, 1.25rem);
  font-weight: 600;
}
.broca-files__icon {
  font-size: 1.25rem;
}
.broca-files__subtitle {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-files__header-actions {
  display: flex;
  gap: var(--broca-space-2);
}
.broca-files__toolbar {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  flex-wrap: wrap;
}
.broca-files__crumbs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  flex: 1;
}
.broca-files__crumb {
  border: none;
  background: none;
  color: var(--broca-color-fg);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-files__crumb:hover {
  background: var(--broca-color-surface-raised);
}
.broca-files__sep {
  color: var(--broca-color-fg-muted);
}
.broca-files__search {
  padding: var(--broca-space-1) var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  min-height: 2rem;
}
.broca-files__table-wrap {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 12px);
  overflow: hidden;
}
.broca-files__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-files__table thead th {
  text-align: left;
  padding: var(--broca-space-2) var(--broca-space-3);
  color: var(--broca-color-fg-muted);
  font-weight: 600;
  font-size: var(--broca-text-xs, 0.75rem);
  border-bottom: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised, rgba(120, 140, 180, 0.06));
}
.broca-files__table td {
  padding: var(--broca-space-2) var(--broca-space-3);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-files__row {
  cursor: pointer;
}
.broca-files__row:hover {
  background: var(--broca-color-surface-raised, rgba(120, 140, 180, 0.06));
}
.broca-files__name {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  border: none;
  background: none;
  color: var(--broca-color-fg);
  cursor: pointer;
  padding: 0;
  min-height: 24px;
  text-align: left;
}
.broca-files__name:hover {
  text-decoration: underline;
}
.broca-files__file-icon {
  font-size: 1rem;
}
.col-size,
.col-time,
.col-perm {
  white-space: nowrap;
  color: var(--broca-color-fg-muted);
}
.col-perm code {
  font-family: var(--broca-font-mono, monospace);
}
.broca-files__empty {
  text-align: center;
  color: var(--broca-color-fg-muted);
  padding: var(--broca-space-6) 0;
}
/* 窄屏：多列表格在 375px 下会把文件名挤成单字竖排。操作入口已收进整行点击，
 * 手机上只保留文件名一列，时间与权限本来也是次要信息；搜索框占满一行。 */
@media (max-width: 640px) {
  .broca-files__header {
    flex-wrap: nowrap;
  }
  .broca-files__toolbar {
    gap: 8px;
  }
  .broca-files__crumbs {
    flex: 1 1 100%;
    order: 3;
  }
  .broca-files__search {
    flex: 1 1 100%;
  }
  .broca-files__table-wrap {
    overflow-x: auto;
  }
  .broca-files__table {
    table-layout: fixed;
  }
  .broca-files__table thead th,
  .broca-files__table td {
    padding: 10px 8px;
  }
  .col-size,
  .col-time,
  .col-perm {
    display: none;
  }
  .col-name {
    width: auto;
  }
  .broca-files__name {
    min-width: 0;
  }
  .broca-files__name span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 窄屏页头保持单行：只留「📁 File Browser + 返回会话」。
   * 之前给 header-actions 加了 `flex: 1 1 100%`，按钮被挤到第二行独占一行，
   * 页头凭空多出一行高度；副标题在 375px 下也只能截成 `Browse and man…`，
   * 信息量不如把这一行留给标题，所以直接收起。 */
  .broca-files__title {
    flex: 1 1 auto;
    min-width: 0;
  }
  .broca-files__title h1 {
    white-space: nowrap;
  }
  .broca-files__subtitle {
    display: none;
  }
  .broca-files__header-actions {
    flex: 0 0 auto;
  }
}
</style>
