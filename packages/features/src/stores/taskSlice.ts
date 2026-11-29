// Task list/detail slice.
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type {
  CommentCreateRequest,
  Task,
  TaskCreateRequest,
  TaskDetail,
  TaskPriority,
  TaskQueryParams,
  TaskStatus,
  TaskUpdateRequest,
} from '@broca/protocol'
import { useCtx } from './context.ts'

export interface TaskSlice {
  tasks: Ref<Task[]>
  loading: Ref<boolean>
  total: Ref<number>
  currentPage: Ref<number>
  pageSize: Ref<number>
  searchKeyword: Ref<string>
  statusFilter: Ref<TaskStatus | ''>
  priorityFilter: Ref<TaskPriority | ''>
  assigneeFilter: Ref<string>
  sessionFilter: Ref<string>
  parentFilter: Ref<string>
  selectedTasks: Ref<string[]>
  detailDrawerVisible: Ref<boolean>
  selectedTaskId: Ref<string | undefined>
  taskDetail: Ref<TaskDetail | null>
  detailLoading: Ref<boolean>
  isAllSelected: ComputedRef<boolean>
  isIndeterminate: ComputedRef<boolean>
  filteredTasks: ComputedRef<Task[]>
  fetchTasks(params?: TaskQueryParams): Promise<void>
  fetchTaskDetail(id: string): Promise<TaskDetail | undefined>
  createTask(data: TaskCreateRequest): Promise<Task | undefined>
  updateTask(id: string, data: TaskUpdateRequest): Promise<void>
  deleteTask(id: string): Promise<void>
  addComment(id: string, author: string, content: string): Promise<unknown>
  openDetail(id: string): Promise<void>
  closeDetail(): void
  selectTask(id: string): void
  deselectTask(id: string): void
  toggleSelectTask(id: string): void
  selectAll(): void
  deselectAll(): void
  clearSelection(): void
  setSearchKeyword(value: string): void
  setStatusFilter(value: TaskStatus | ''): void
  setPriorityFilter(value: TaskPriority | ''): void
  setAssigneeFilter(value: string): void
  setSessionFilter(value: string): void
  setParentFilter(value: string): void
  setPage(page: number): void
  setPageSize(size: number): void
  refresh(): Promise<void>
  searchTasks(query: string, sessionId?: string): Promise<unknown>
}

export function createTaskSlice(): TaskSlice {
  const ctx = useCtx()
  const tasks = ref<Task[]>([])
  const loading = ref(false)
  const total = ref(0)
  const currentPage = ref(1)
  const pageSize = ref(20)
  const searchKeyword = ref('')
  const statusFilter = ref<TaskStatus | ''>('')
  const priorityFilter = ref<TaskPriority | ''>('')
  const assigneeFilter = ref('')
  const sessionFilter = ref('')
  const parentFilter = ref('')
  const selectedTasks = ref<string[]>([])
  const detailDrawerVisible = ref(false)
  const selectedTaskId = ref<string | undefined>()
  const taskDetail = ref<TaskDetail | null>(null)
  const detailLoading = ref(false)

  const isAllSelected = computed(() => tasks.value.length > 0 && selectedTasks.value.length === tasks.value.length)
  const isIndeterminate = computed(
    () => selectedTasks.value.length > 0 && selectedTasks.value.length < tasks.value.length,
  )
  const filteredTasks = computed(() => {
    const keyword = searchKeyword.value.toLowerCase()
    if (!keyword) return tasks.value
    return tasks.value.filter(
      (task) =>
        task.name.toLowerCase().includes(keyword) ||
        task.task_id.toLowerCase().includes(keyword) ||
        task.description.toLowerCase().includes(keyword) ||
        Boolean(task.details?.toLowerCase().includes(keyword)),
    )
  })

  async function fetchTasks(params?: TaskQueryParams): Promise<void> {
    loading.value = true
    try {
      const response = await ctx.apiClient.call('getTasks', {
        skip: params?.skip ?? (currentPage.value - 1) * pageSize.value,
        limit: params?.limit ?? pageSize.value,
        status: params?.status ?? (statusFilter.value || undefined),
        priority: params?.priority ?? (priorityFilter.value || undefined),
        assignee: params?.assignee ?? (assigneeFilter.value || undefined),
        session_id: params?.session_id ?? (sessionFilter.value || undefined),
        parent_id: params?.parent_id ?? (parentFilter.value || undefined),
        keyword: params?.keyword ?? (searchKeyword.value || undefined),
        order_by: params?.order_by ?? 'created_at desc',
      })
      tasks.value = response.tasks
      total.value = response.total
      if (params?.skip) currentPage.value = Math.floor(params.skip / (params.limit || pageSize.value)) + 1
    } catch (error) {
      ctx.feedback.error('加载任务列表失败')
      throw error
    } finally {
      loading.value = false
    }
  }

  async function fetchTaskDetail(id: string): Promise<TaskDetail | undefined> {
    detailLoading.value = true
    try {
      taskDetail.value = await ctx.apiClient.call('getTaskDetail', { task_id: id })
      return taskDetail.value
    } catch (error) {
      ctx.feedback.error('加载任务详情失败')
      taskDetail.value = null
      throw error
    } finally {
      detailLoading.value = false
    }
  }

  async function createTask(data: TaskCreateRequest): Promise<Task | undefined> {
    try {
      const response = await ctx.apiClient.call('createTask', data)
      ctx.feedback.info('任务创建成功')
      await fetchTasks()
      return response.task
    } catch (error) {
      ctx.feedback.error('创建任务失败')
      throw error
    }
  }

  async function updateTask(id: string, data: TaskUpdateRequest): Promise<void> {
    try {
      await ctx.apiClient.call('updateTask', { task_id: id, ...data })
      ctx.feedback.info('任务更新成功')
      await fetchTasks()
      if (selectedTaskId.value === id && taskDetail.value) await fetchTaskDetail(id)
    } catch (error) {
      ctx.feedback.error('更新任务失败')
      throw error
    }
  }

  function closeDetail(): void {
    detailDrawerVisible.value = false
    selectedTaskId.value = undefined
    setTimeout(() => {
      if (!detailDrawerVisible.value) taskDetail.value = null
    }, 300)
  }

  async function deleteTask(id: string): Promise<void> {
    if (!(await ctx.feedback.confirm('确定要删除这个任务吗？此操作不可恢复。'))) return
    try {
      await ctx.apiClient.call('deleteTask', { task_id: id })
      ctx.feedback.info('任务已删除')
      selectedTasks.value = selectedTasks.value.filter((tid) => tid !== id)
      await fetchTasks()
      if (selectedTaskId.value === id) closeDetail()
    } catch (error) {
      ctx.feedback.error('删除任务失败')
      throw error
    }
  }

  async function addComment(id: string, author: string, content: string): Promise<unknown> {
    const data: CommentCreateRequest = { author, content }
    try {
      const response = await ctx.apiClient.call('addTaskComment', { task_id: id, ...data })
      ctx.feedback.info('评论添加成功')
      if (selectedTaskId.value === id && taskDetail.value) await fetchTaskDetail(id)
      return response.comment
    } catch (error) {
      ctx.feedback.error('添加评论失败')
      throw error
    }
  }

  async function openDetail(id: string): Promise<void> {
    selectedTaskId.value = id
    detailDrawerVisible.value = true
    if (taskDetail.value?.task.task_id !== id) await fetchTaskDetail(id)
  }

  async function searchTasks(query: string, sessionId?: string): Promise<unknown> {
    try {
      const response = await ctx.apiClient.call('searchTasks', { query, session_id: sessionId })
      tasks.value = response.tasks
      total.value = response.total
      return response
    } catch (error) {
      ctx.feedback.error('搜索任务失败')
      throw error
    }
  }

  function selectTask(id: string): void {
    if (!selectedTasks.value.includes(id)) selectedTasks.value.push(id)
  }
  function deselectTask(id: string): void {
    selectedTasks.value = selectedTasks.value.filter((tid) => tid !== id)
  }

  return {
    tasks,
    loading,
    total,
    currentPage,
    pageSize,
    searchKeyword,
    statusFilter,
    priorityFilter,
    assigneeFilter,
    sessionFilter,
    parentFilter,
    selectedTasks,
    detailDrawerVisible,
    selectedTaskId,
    taskDetail,
    detailLoading,
    isAllSelected,
    isIndeterminate,
    filteredTasks,
    fetchTasks,
    fetchTaskDetail,
    createTask,
    updateTask,
    deleteTask,
    addComment,
    openDetail,
    closeDetail,
    selectTask,
    deselectTask,
    toggleSelectTask(id) {
      if (selectedTasks.value.includes(id)) deselectTask(id)
      else selectTask(id)
    },
    selectAll() {
      for (const task of tasks.value)
        if (!selectedTasks.value.includes(task.task_id)) selectedTasks.value.push(task.task_id)
    },
    deselectAll() {
      selectedTasks.value = []
    },
    clearSelection() {
      selectedTasks.value = []
    },
    setSearchKeyword(value) {
      searchKeyword.value = value
      currentPage.value = 1
    },
    setStatusFilter(value) {
      statusFilter.value = value
      currentPage.value = 1
    },
    setPriorityFilter(value) {
      priorityFilter.value = value
      currentPage.value = 1
    },
    setAssigneeFilter(value) {
      assigneeFilter.value = value
      currentPage.value = 1
    },
    setSessionFilter(value) {
      sessionFilter.value = value
      currentPage.value = 1
    },
    setParentFilter(value) {
      parentFilter.value = value
      currentPage.value = 1
    },
    setPage(page) {
      currentPage.value = page
    },
    setPageSize(size) {
      pageSize.value = size
      currentPage.value = 1
    },
    refresh: async () => {
      await fetchTasks()
      if (selectedTaskId.value && taskDetail.value) await fetchTaskDetail(selectedTaskId.value)
    },
    searchTasks,
  }
}
