/**
 * 任务管理（`ScreenName: 'tasks' / 'taskDetail'`）的唯一绑定层。
 *
 * 与 `useChatShell` / `useCrewWorkspace` 同构：`TaskListScreen` / `TaskDetailScreen`
 * 是哑视图，`useTaskStore()` 是唯一状态源，本 composable 负责把两者接起来，
 * 宿主（Web `views/Tasks.vue`、VS Code `webview/App.vue`）只剩「路由/屏幕 + 对话框显隐」。
 *
 * 收口前的三处漂移（本文件的回归目标）：
 *   1. VS Code 没有「筛选变化 → 重新请求」的 watcher，`setStatusFilter()` 只改 ref
 *      → 点状态/优先级下拉列表不变（看着像筛选不生效）；Web 有这份 watch。
 *   2. VS Code 侧栏入口 `navigate({ screen: 'tasks' })` 不带 `session_id`
 *      → 进来不按当前会话筛选，也不显示「会话: xxx」标签。
 *   3. Web 重构 `views/Tasks.vue` 时丢了「`route.query.session_id` → `sessionFilter`」，
 *      任务页因此不再按会话收窄（Job 页还留着，所以两端谁对谁错看起来很随机）。
 */
import { getCurrentInstance, onMounted, watch } from 'vue'
import type { Task, TaskDetail, TaskPriority, TaskStatus, TaskUpdateRequest } from '@broca/protocol'
import { useTaskStore } from '../stores/task'
import {
  resolveWorkspaceScope,
  workspaceScopeKey,
  type WorkspaceScope,
  type WorkspaceScopeOptions,
} from './workspaceScope.ts'

/** `TaskListScreen.vue` 的 props 契约（`navigation` 由宿主注入端口时再传）。 */
export interface TaskListProps {
  tasks: readonly Task[]
  loading: boolean
  total: number
  currentPage: number
  pageSize: number
  keyword: string
  status: TaskStatus | ''
  priority: TaskPriority | ''
  assignee: string
  sessionFilter: string
  parentFilter: string
  selected: readonly string[]
}

/**
 * `TaskListScreen.vue` 的 emits 契约（`open` / `edit` / `create` 由宿主决定去哪）。
 *
 * `delete` 必须在这里：宿主是 `v-on="listHandlers"` 一把转发，自己不再单独绑 `@delete`
 * （与 `JobListHandlers` 对齐）。漏掉这一项时卡片右侧的删除按钮会 `emit('delete')`
 * 到空气里 —— 看着像「点了没反应」。
 */
export interface TaskListHandlers {
  'update:keyword': (value: string) => void
  'update:status': (value: string) => void
  'update:priority': (value: string) => void
  'update:assignee': (value: string) => void
  'update:currentPage': (value: number) => void
  'update:pageSize': (value: number) => void
  clearSession: () => void
  clearParent: () => void
  refresh: () => void
  select: (taskId: string) => void
  deselect: (taskId: string) => void
  selectAll: () => void
  deselectAll: () => void
  updateStatus: (payload: { taskId: string; status: TaskStatus }) => void
  delete: (taskId: string) => void
}

export interface TaskDetailProps {
  detail: TaskDetail | null
  loading: boolean
}

export interface TaskDetailHandlers {
  close: () => void
  update: (taskId: string, patch: TaskUpdateRequest) => void
  comment: (taskId: string, content: string) => void
  delete: (taskId: string) => void
}

/** Pinia store 实例（`<script setup>` store：成员已解包，`filteredTasks` 即数组）。 */
type TaskStore = ReturnType<typeof useTaskStore>

export interface UseTaskWorkspaceOptions extends WorkspaceScopeOptions {
  /**
   * 「列表屏当前是否可见」。
   *
   * Web 每次进屏都会重新挂载组件（`onMounted` 即刷新）；VS Code 的面板是长驻的，
   * 宿主屏幕切换不会重挂 App.vue —— 必须靠这个 getter 在「进入列表屏」时补一次拉取，
   * 否则看到的永远是面板启动时那份旧数据。
   */
  active?: () => boolean
  /** 评论作者（Web `web-user` / VS Code `vscode-user`）。 */
  commentAuthor?: string
  /** 详情抽屉关闭后宿主去哪（Web 改路由 / VS Code 退屏）。 */
  onClosed?: () => void
  /** 删除后详情已关闭时宿主去哪（参数是刚删掉的任务）。 */
  onDeleted?: (taskId: string) => void
  /** 测试注入用；缺省 `useTaskStore()`。 */
  store?: TaskStore
}

export interface TaskWorkspaceBinding {
  readonly store: TaskStore
  /** 本次进屏解析出的筛选范围（`sessionId` 非空表示列表已被会话收窄）。 */
  readonly scope: WorkspaceScope
  readonly listProps: TaskListProps
  readonly listHandlers: TaskListHandlers
  readonly detailProps: TaskDetailProps
  readonly detailHandlers: TaskDetailHandlers
  /** 显式刷新（进屏 / 顶部刷新按钮）。 */
  refresh: () => Promise<void>
  openTask: (taskId: string) => Promise<void>
  closeTask: () => void
  createTask: (payload: { name: string; description: string }) => Promise<void>
}

export function useTaskWorkspace(options: UseTaskWorkspaceOptions = {}): TaskWorkspaceBinding {
  const store = options.store ?? useTaskStore()
  const commentAuthor = options.commentAuthor ?? 'web-user'

  function currentScope(): WorkspaceScope {
    return resolveWorkspaceScope({ params: options.params })
  }

  /**
   * 同一轮触发里的多次「该重拉了」合并成一次请求。
   *
   * 进屏时「参数 → 会话筛选」和「进入列表屏」几乎同时发生，各自发一次会打两次
   * 一模一样的 `GET /task/tasks`（旧 Web 视图就是这样）。合并没有语义差异：
   * 两次读的都是同一份筛选状态。
   */
  let pending = false
  function scheduleFetch(): void {
    if (pending) return
    pending = true
    void Promise.resolve().then(() => {
      pending = false
      return store.fetchTasks()
    })
  }

  /**
   * 1) 进屏 / 屏幕参数变化 → 会话与父任务筛选。
   *
   * 只在拿到非空参数时设置：`clearSession()`（点标签上的 ×）之后不会被同一次参数
   * 重新写回去；离开列表屏（参数变空）再回来时 key 变化，会重新应用。
   */
  watch(
    () => workspaceScopeKey(currentScope()),
    () => {
      const scope = currentScope()
      if (scope.sessionId && scope.sessionId !== store.sessionFilter) {
        store.setSessionFilter(scope.sessionId)
      }
      if (scope.parentId && scope.parentId !== store.parentFilter) {
        store.setParentFilter(scope.parentId)
      }
    },
    { immediate: true },
  )

  /**
   * 2) 筛选变化 → 重新请求。
   *
   * store 的 setter 只改 ref（`setStatusFilter` 等），必须有人把「改了」翻译成
   * 「再拉一次」；VS Code 侧此前缺的就是这一段。关键词也在这里重拉（服务端也支持
   * `keyword`），`filteredTasks` 的本地过滤只是兜底。
   */
  watch(
    () => [
      store.searchKeyword,
      store.statusFilter,
      store.priorityFilter,
      store.assigneeFilter,
      store.sessionFilter,
      store.parentFilter,
    ],
    () => {
      scheduleFetch()
    },
  )

  /** 3) 每次进屏拉一次（VS Code 此前只在面板启动时拉过，列表会一直停留在旧数据）。 */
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

  async function openTask(taskId: string): Promise<void> {
    await store.openDetail(taskId)
  }

  function closeTask(): void {
    store.closeDetail()
    options.onClosed?.()
  }

  async function createTask(payload: { name: string; description: string }): Promise<void> {
    await store.createTask({
      name: payload.name,
      description: payload.description,
      session_id: store.sessionFilter || undefined,
    })
  }

  async function deleteTask(taskId: string): Promise<void> {
    const wasOpen = store.selectedTaskId === taskId
    await store.deleteTask(taskId)
    // store 只在用户确认删除后才清掉选中项：宿主据此决定要不要离开详情。
    // 只有「删掉的正是详情里打开的那个任务」才通知宿主导航 —— 从列表删别的任务时
    // 详情/路由都该原地不动（否则 Web 的 `router.replace({ path: '/tasks' })` 会把
    // `?session_id` / `?parent_id` 这些筛选参数一起丢掉）。
    if (wasOpen && store.selectedTaskId === undefined) options.onDeleted?.(taskId)
  }

  const listProps: TaskListProps = {
    get tasks() {
      return store.filteredTasks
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
    get priority() {
      return store.priorityFilter
    },
    get assignee() {
      return store.assigneeFilter
    },
    get sessionFilter() {
      return store.sessionFilter
    },
    get parentFilter() {
      return store.parentFilter
    },
    get selected() {
      return store.selectedTasks
    },
  }

  const listHandlers: TaskListHandlers = {
    'update:keyword': (value) => {
      store.setSearchKeyword(value)
    },
    'update:status': (value) => {
      store.setStatusFilter(value as TaskStatus | '')
    },
    'update:priority': (value) => {
      store.setPriorityFilter(value as TaskPriority | '')
    },
    'update:assignee': (value) => {
      store.setAssigneeFilter(value)
    },
    'update:currentPage': (value) => {
      store.setPage(value)
      void store.fetchTasks()
    },
    'update:pageSize': (value) => {
      store.setPageSize(value)
      void store.fetchTasks()
    },
    clearSession: () => {
      store.setSessionFilter('')
    },
    clearParent: () => {
      store.setParentFilter('')
    },
    refresh: () => {
      void store.refresh()
    },
    select: (taskId) => {
      store.selectTask(taskId)
    },
    deselect: (taskId) => {
      store.deselectTask(taskId)
    },
    selectAll: () => {
      store.selectAll()
    },
    deselectAll: () => {
      store.deselectAll()
    },
    updateStatus: (payload) => {
      void store.updateTask(payload.taskId, { status: payload.status })
    },
    delete: (taskId) => {
      void deleteTask(taskId)
    },
  }

  const detailProps: TaskDetailProps = {
    get detail() {
      return store.taskDetail
    },
    get loading() {
      return store.detailLoading
    },
  }

  const detailHandlers: TaskDetailHandlers = {
    close: () => {
      closeTask()
    },
    update: (taskId, patch) => {
      void store.updateTask(taskId, patch)
    },
    comment: (taskId, content) => {
      void store.addComment(taskId, commentAuthor, content)
    },
    delete: (taskId) => {
      void deleteTask(taskId)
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
    openTask,
    closeTask,
    createTask,
  }
}
