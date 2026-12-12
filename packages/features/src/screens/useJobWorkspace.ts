/**
 * 定时任务管理（`ScreenName: 'jobs' / 'jobDetail'`）的唯一绑定层。
 *
 * 与 `useTaskWorkspace` 同构，收口同一组漂移：
 *   - Web `views/Jobs.vue` 有「筛选变化 → 重新请求」，VS Code `App.vue` 没有
 *     → 状态 / 类型筛选点了列表不动；
 *   - 会话筛选只有 Web 从 `route.query.session_id` 读，VS Code 侧栏入口不带参数
 *     → 进来看到的是全部会话的 Job。
 */
import { getCurrentInstance, onMounted, watch } from 'vue'
import type { Job, JobDetail, JobStatus, JobType } from '@broca/protocol'
import { useJobStore } from '../stores/job'
import {
  resolveWorkspaceScope,
  workspaceScopeKey,
  type WorkspaceScope,
  type WorkspaceScopeOptions,
} from './workspaceScope.ts'

/** `JobListScreen.vue` 的 props 契约（`navigation` 由宿主注入端口时再传）。 */
export interface JobListProps {
  jobs: readonly Job[]
  loading: boolean
  total: number
  currentPage: number
  pageSize: number
  keyword: string
  status: JobStatus | ''
  jobType: JobType | ''
  sessionFilter: string
  selected: readonly string[]
}

/** `JobListScreen.vue` 的 emits 契约（`open` / `create` 由宿主决定去哪）。 */
export interface JobListHandlers {
  'update:keyword': (value: string) => void
  'update:status': (value: string) => void
  'update:jobType': (value: string) => void
  'update:currentPage': (value: number) => void
  'update:pageSize': (value: number) => void
  clearSession: () => void
  refresh: () => void
  select: (jobId: string) => void
  deselect: (jobId: string) => void
  selectAll: () => void
  deselectAll: () => void
  execute: (jobId: string) => void
  pause: (jobId: string) => void
  resume: (jobId: string) => void
  delete: (jobId: string) => void
}

export interface JobDetailProps {
  detail: JobDetail | null
  loading: boolean
}

export interface JobDetailHandlers {
  close: () => void
  execute: (jobId: string) => void
  pause: (jobId: string) => void
  resume: (jobId: string) => void
  delete: (jobId: string) => void
}

/** Pinia store 实例（`<script setup>` store：成员已解包）。 */
type JobStore = ReturnType<typeof useJobStore>

export interface UseJobWorkspaceOptions extends WorkspaceScopeOptions {
  /** 「列表屏当前是否可见」（VS Code 长驻面板用；Web 靠重新挂载刷新）。 */
  active?: () => boolean
  /** 详情抽屉关闭后宿主去哪。 */
  onClosed?: () => void
  /** 删除后详情已关闭时宿主去哪。 */
  onDeleted?: (jobId: string) => void
  /** 测试注入用；缺省 `useJobStore()`。 */
  store?: JobStore
}

export interface JobWorkspaceBinding {
  readonly store: JobStore
  readonly scope: WorkspaceScope
  readonly listProps: JobListProps
  readonly listHandlers: JobListHandlers
  readonly detailProps: JobDetailProps
  readonly detailHandlers: JobDetailHandlers
  refresh: () => Promise<void>
  openJob: (jobId: string) => Promise<void>
  closeJob: () => void
}

export function useJobWorkspace(options: UseJobWorkspaceOptions = {}): JobWorkspaceBinding {
  const store = options.store ?? useJobStore()

  function currentScope(): WorkspaceScope {
    return resolveWorkspaceScope({ params: options.params })
  }

  /** 同一轮触发里的多次「该重拉了」合并成一次请求（进屏参数 + 进屏刷新同时发生）。 */
  let pending = false
  function scheduleFetch(): void {
    if (pending) return
    pending = true
    void Promise.resolve().then(() => {
      pending = false
      return store.fetchJobs()
    })
  }

  // 1) 进屏 / 参数变化 → 会话筛选（Job 没有父任务维度）。
  watch(
    () => workspaceScopeKey(currentScope()),
    () => {
      const scope = currentScope()
      if (scope.sessionId && scope.sessionId !== store.sessionFilter) {
        store.setSessionFilter(scope.sessionId)
      }
    },
    { immediate: true },
  )

  // 2) 筛选变化 → 重新请求（VS Code 侧此前缺的正是这一段）。
  watch(
    () => [store.searchKeyword, store.statusFilter, store.jobTypeFilter, store.sessionFilter],
    () => {
      scheduleFetch()
    },
  )

  // 3) 每次进屏拉一次（长驻面板靠 `active` 从 false → true 触发）。
  const isActive = options.active
  if (isActive) {
    watch(isActive, (active) => {
      if (active) scheduleFetch()
    })
  }
  if (getCurrentInstance()) {
    onMounted(() => {
      if (!isActive || isActive()) scheduleFetch()
    })
  }

  async function refresh(): Promise<void> {
    await store.refresh()
  }

  async function openJob(jobId: string): Promise<void> {
    await store.openDetail(jobId)
  }

  function closeJob(): void {
    store.closeDetail()
    options.onClosed?.()
  }

  async function deleteJob(jobId: string): Promise<void> {
    const wasOpen = store.selectedJobId === jobId
    await store.deleteJob(jobId)
    // 同 `useTaskWorkspace.deleteTask`：只有「删掉的正是详情里打开的那个 Job」才让宿主
    // 导航。旧写法只判断 `selectedJobId === undefined`，于是列表删除（本就没有打开的
    // 详情）也会触发 `onDeleted` —— VS Code 上删列表里任意一个 Job 都被踢回聊天屏。
    if (wasOpen && store.selectedJobId === undefined) options.onDeleted?.(jobId)
  }

  const listProps: JobListProps = {
    get jobs() {
      return store.filteredJobs
    },
    get loading() {
      return store.loading
    },
    get total() {
      return store.total
    },
    get currentPage() {
      return store.currentPage
    },
    get pageSize() {
      return store.pageSize
    },
    get keyword() {
      return store.searchKeyword
    },
    get status() {
      return store.statusFilter
    },
    get jobType() {
      return store.jobTypeFilter
    },
    get sessionFilter() {
      return store.sessionFilter
    },
    get selected() {
      return store.selectedJobs
    },
  }

  const listHandlers: JobListHandlers = {
    'update:keyword': (value) => {
      store.setSearchKeyword(value)
    },
    'update:status': (value) => {
      store.setStatusFilter(value as JobStatus | '')
    },
    'update:jobType': (value) => {
      store.setJobTypeFilter(value as JobType | '')
    },
    'update:currentPage': (value) => {
      store.setPage(value)
      void store.fetchJobs()
    },
    'update:pageSize': (value) => {
      store.setPageSize(value)
      void store.fetchJobs()
    },
    clearSession: () => {
      store.setSessionFilter('')
    },
    refresh: () => {
      void store.refresh()
    },
    select: (jobId) => {
      store.selectJob(jobId)
    },
    deselect: (jobId) => {
      store.deselectJob(jobId)
    },
    selectAll: () => {
      store.selectAll()
    },
    deselectAll: () => {
      store.deselectAll()
    },
    execute: (jobId) => {
      void store.executeJob(jobId)
    },
    pause: (jobId) => {
      void store.pauseJob(jobId)
    },
    resume: (jobId) => {
      void store.resumeJob(jobId)
    },
    delete: (jobId) => {
      void deleteJob(jobId)
    },
  }

  const detailProps: JobDetailProps = {
    get detail() {
      return store.jobDetail
    },
    get loading() {
      return store.detailLoading
    },
  }

  const detailHandlers: JobDetailHandlers = {
    close: () => {
      closeJob()
    },
    execute: (jobId) => {
      void store.executeJob(jobId)
    },
    pause: (jobId) => {
      void store.pauseJob(jobId)
    },
    resume: (jobId) => {
      void store.resumeJob(jobId)
    },
    delete: (jobId) => {
      void deleteJob(jobId)
    },
  }

  return {
    store,
    get scope() {
      return currentScope()
    },
    listProps,
    listHandlers,
    detailProps,
    detailHandlers,
    refresh,
    openJob,
    closeJob,
  }
}
