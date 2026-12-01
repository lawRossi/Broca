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
 * 这一个 query 上。另一个 query `session_id` 只决定**默认目录**（后端把 `path: '.'`
 * 换算成该会话的 workspace），不影响「打开了哪个文件」。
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
    /**
     * 当前会话 id（宿主从 `?session_id=` 读出后传入）。
     *
     * 列表默认目录（`path: '.'`）由**后端**换算：带 `session_id` 时用该会话的
     * workspace，否则退回后端进程 cwd。前端不自己拼 workspace —— 那是服务端真源，
     * 前端复制一份迟早和会话实际工作目录不一致。
     */
    sessionId?: string
    /** 导航端口；缺省用注入的 `BrocaNavigationKey`（就是 `ctx.navigation` 同一实例）。 */
    navigation?: NavigationPort
  }>(),
  { path: '', sessionId: '', navigation: undefined },
)

const injectedNavigation = inject(BrocaNavigationKey, null)
const navigation = computed<NavigationPort | null>(() => props.navigation ?? injectedNavigation)

const platform = usePlatform()

const files = ref<FileRow[]>([])
const currentPath = ref('.')
const parentPath = ref<string | undefined>(undefined)
/** 浏览边界（后端 `root_path`）：带会话时就是会话 workspace，面包屑据此裁剪。 */
const rootPath = ref<string | undefined>(undefined)
const loading = ref(false)

/** `?path=` 存在即代表预览弹窗打开；`FilesScreen` 与弹窗读同一份状态。 */
const previewPath = computed(() => (typeof props.path === 'string' ? props.path : ''))

/**
 * 列表初始目录：深链带 `?path=<文件>` 时直接落在该文件所在目录，
 * 否则 `'.'`（**没指定具体目录**）—— 带 `sessionId` 时后端把它换算成会话 workspace，
 * 不带时才是后端 cwd。
 */
function initialDir(): string {
  const path = previewPath.value
  if (!path) return '.'
  const dir = path.replace(/[\\/][^\\/]*$/, '')
  return dir && dir !== path ? dir : '.'
}

/** 列表请求参数：`session_id` 只在真的有值时才带（保持无会话时的请求逐字不变）。 */
function listParams(path: string): { path: string; session_id?: string } {
  const params: { path: string; session_id?: string } = { path }
  if (props.sessionId) params.session_id = props.sessionId
  return params
}

/** 导航 ref 的会话参数（`screenRoute` 会把它落成 `/files?session_id=…`）。 */
function sessionParams(): Record<string, string> | undefined {
  return props.sessionId ? { session_id: props.sessionId } : undefined
}

onMounted(() => {
  void loadFiles(initialDir())
})

async function loadFiles(path = '.'): Promise<void> {
  loading.value = true
  try {
    const response = (await platform.apiClient.call('listFiles', listParams(path))) as {
      current_path?: string
      parent_path?: string
      root_path?: string | null
      files?: FileRow[]
    }
    currentPath.value = response.current_path ?? path
    parentPath.value = response.parent_path
    rootPath.value = response.root_path ?? undefined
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
  navigation.value?.navigate({ screen: 'filePreview', params: { path, ...sessionParams() } })
}

function closePreview(): void {
  // 关掉弹窗回 `/files` 时保留 session_id，否则同一个页面里的默认目录会跳回后端 cwd。
  navigation.value?.navigate({ screen: 'files', params: sessionParams() })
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
  navigation.value?.navigate(mergeSession(ref))
}

/**
 * 给 `filePreview` ref 补上 `session_id`。
 *
 * 共享 `FilesScreen` 点文件时会**自己**再发一次 `nav.go('filePreview', { path })`
 * （它不知道会话），同一个 tick 里第二次导航要是照原样下发，就会把第一次带的
 * `?session_id=` 冲掉。没有会话时行为与改动前逐字一致（ref 原样透传）。
 */
function mergeSession(ref: NavigationRef): NavigationRef {
  if (ref.screen !== 'filePreview' || !props.sessionId) return ref
  return { ...ref, params: { ...ref.params, session_id: props.sessionId } }
}
</script>

<template>
  <div class="broca-view">
    <FilesScreen
      :files="files"
      :current-path="currentPath"
      :parent-path="parentPath"
      :base-path="rootPath"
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
      :session-id="sessionId"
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
