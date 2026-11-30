<script setup lang="ts">
/**
 * Web 文件浏览器（Task 3.4 从 `broca-web/frontend/src/views/Files.vue` 迁入扩展）。
 *
 * 宿主侧只做两件事：路由 `/files` 渲染 `<ExtensionScreen name="files" :scope="{ path }" />`，
 * 以及把 `?path=` 从 query 读出来当 prop 传进来。因此本组件**不 import vue-router**、
 * 不读 `useUserStore`：
 * - 「打开哪个文件」由 **`path` prop** 决定（原来读 `route.query.path`）；
 * - 导航走 **`navigation` 端口**（`activate.ts` 收到的 `ctx.navigation`；`createBrocaPlugin`
 *   把同一个实例 provide 给 `BrocaNavigationKey`，所以缺省时注入拿到的就是它）；
 * - 登录守卫由宿主路由负责：`/files` 在 Web router 里是 `meta.requiresAuth`，
 *   `beforeEach` 已经先把未登录用户送去 `/auth`，本组件不重复判断。
 *
 * `/files?path=<绝对路径>` 仍是「预览弹窗打开」的唯一真源（沿用 `/jobs?job_id=`、
 * `/tasks?task_id=` 的既有约定）：深链、浏览器前进/后退、点击文件三种入口都收敛到
 * 这一个 query 上。
 *
 * 修复要点（预览不了文件内容的三处断点）：
 * 1. 旧实现点文件只调 `platform.hostBridge.openFile(path)`，而 Web 端实现是
 *    `window.open(<绝对文件路径>)` —— 浏览器把它当站点内 URL，落到 SPA 兜底页，
 *    于是新标签页空白。现在改为写 query，交给共享 `FilePreviewDialog` 取内容。
 * 2. 共享 `FilesScreen` 会 `nav.go('filePreview', { path })`，但本页的 `navigate`
 *    处理器把 ref 压成 `/files`，丢掉了 path。现在统一把 ref 原样交给导航端口
 *    （`filePreview` → `/files?path=…` 的映射仍在共享 `screenRoute` 里，宿主负责）。
 * 3. `parentPath` 拿到了却没传给 `FilesScreen`，导致「‹ 返回」永远 disabled。
 */
import { computed, inject, onMounted, ref } from 'vue'
import { usePlatform } from '@broca/protocol'
import { BrocaNavigationKey, type NavigationPort, type NavigationRef } from '@broca/features'
import FilesScreen from './FilesScreen.vue'
import FilePreviewDialog from './FilePreviewDialog.vue'

interface FileRow {
  name: string
  path: string
  is_dir: boolean
  size?: number
  modified_time?: number
  permissions?: string
  readable?: boolean
}

const props = withDefaults(
  defineProps<{
    /** 深链进来的预览目标（宿主从 `?path=` 读出后传入）。 */
    path?: string
    /** 导航端口；缺省用注入的 `BrocaNavigationKey`（就是 `ctx.navigation` 同一实例）。 */
    navigation?: NavigationPort
  }>(),
  { path: '', navigation: undefined },
)

const injectedNavigation = inject(BrocaNavigationKey, null)
const navigation = computed<NavigationPort | null>(() => props.navigation ?? injectedNavigation)

const platform = usePlatform()

const files = ref<FileRow[]>([])
const currentPath = ref('.')
const parentPath = ref<string | undefined>(undefined)
const loading = ref(false)

/** `?path=` 存在即代表预览弹窗打开；`FilesScreen` 与弹窗读同一份状态。 */
const previewPath = computed(() => (typeof props.path === 'string' ? props.path : ''))

/**
 * 列表初始目录：深链带 `?path=<文件>` 时直接落在该文件所在目录，
 * 否则浏览后端 cwd（`.`）。
 */
function initialDir(): string {
  const path = previewPath.value
  if (!path) return '.'
  const dir = path.replace(/[\\/][^\\/]*$/, '')
  return dir && dir !== path ? dir : '.'
}

onMounted(() => {
  void loadFiles(initialDir())
})

async function loadFiles(path = '.'): Promise<void> {
  loading.value = true
  try {
    const response = (await platform.apiClient.call('listFiles', { path })) as {
      current_path?: string
      parent_path?: string
      files?: FileRow[]
    }
    currentPath.value = response.current_path ?? path
    parentPath.value = response.parent_path
    files.value = (response.files ?? []).map((entry) => ({
      name: entry.name,
      path: entry.path,
      is_dir: entry.is_dir,
      size: entry.size,
      modified_time: entry.modified_time,
      permissions: entry.permissions,
      readable: entry.readable,
    }))
  } catch {
    files.value = []
  } finally {
    loading.value = false
  }
}

function openPreview(path: string): void {
  navigation.value?.navigate({ screen: 'filePreview', params: { path } })
}

function closePreview(): void {
  navigation.value?.navigate({ screen: 'files' })
}

function openEntry(path: string, isDir: boolean): void {
  if (isDir) {
    void loadFiles(path)
    return
  }
  openPreview(path)
}

/** 保存成功后刷新当前目录，让 SIZE / MODIFIED 两列立刻反映新内容。 */
function onSaved(): void {
  void loadFiles(currentPath.value)
}

function navigateUp(): void {
  if (parentPath.value) void loadFiles(parentPath.value)
}

/** 共享 screen ref 原样上抛给导航端口（`filePreview` 的 path 由 `screenRoute` 负责映射）。 */
function onNavigate(ref: NavigationRef): void {
  navigation.value?.navigate(ref)
}
</script>

<template>
  <div class="broca-view">
    <FilesScreen
      :files="files"
      :current-path="currentPath"
      :parent-path="parentPath"
      :loading="loading"
      @open="openEntry"
      @navigate-path="loadFiles"
      @navigate-up="navigateUp"
      @open-picker="void platform.hostBridge.selectWorkspace()"
      @navigate="onNavigate"
    />
    <FilePreviewDialog
      :model-value="Boolean(previewPath)"
      :path="previewPath"
      @update:model-value="
        (open: boolean) => {
          if (!open) closePreview()
        }
      "
      @saved="onSaved"
    />
  </div>
</template>

<style scoped>
.broca-view {
  padding: var(--broca-space-3);
}
@media (max-width: 640px) {
  .broca-view {
    padding: 8px 4px;
  }
}
</style>
