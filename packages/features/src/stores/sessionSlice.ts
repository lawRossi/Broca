// Session list, selection, creation dialog and workspace helpers.
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { CreateSessionParams, Session, SessionQueryParams, UpdateSessionParams } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'

export interface WorkspaceFile {
  name: string
  path: string
  is_dir: boolean
}

export interface SessionSlice {
  sessions: Ref<Session[]>
  loading: Ref<boolean>
  total: Ref<number>
  currentPage: Ref<number>
  pageSize: Ref<number>
  searchKeyword: Ref<string>
  /**
   * 「只看当前项目」的筛选范围（宿主注入的项目路径；空串 = 不过滤）。
   *
   * VS Code 把当前打开的文件夹路径塞进来，抽屉里的开关据此给 `getSessions` 带上
   * `workspace` 参数（服务端在分页前过滤，total/分页都按筛选后的集合算）。
   * Web 端不调 `setWorkspaceScope` → 保持空串，请求与改造前完全一致。
   */
  workspaceScope: Ref<string>
  /** 「只看当前项目」开关状态。 */
  filterByWorkspace: Ref<boolean>
  selectedSessions: Ref<string[]>
  createDialogVisible: Ref<boolean>
  creating: Ref<boolean>
  deleteLoading: Ref<boolean>
  deletingSessions: Ref<Set<string>>
  createForm: Ref<CreateSessionParams>
  workspaceAllSuggestions: Ref<string[]>
  workspacePickerVisible: Ref<boolean>
  homeDirectory: Ref<string>
  isAllSelected: ComputedRef<boolean>
  isIndeterminate: ComputedRef<boolean>
  fetchSessions(params?: { skip?: number; limit?: number; keyword?: string }, silent?: boolean): Promise<void>
  createSession(params: CreateSessionParams, autoCloseDialog?: boolean): Promise<unknown>
  isDeleting(id: string): boolean
  /** 返回是否真的删除：确认框被取消时返回 false（调用方据此不切换当前会话）。 */
  deleteSession(id: string): Promise<boolean>
  deleteSessions(ids: string[]): Promise<void>
  updateSession(id: string, params: UpdateSessionParams): Promise<boolean>
  selectSession(id: string): void
  deselectSession(id: string): void
  toggleSelectSession(id: string): void
  selectAll(): void
  deselectAll(): void
  clearSelection(): void
  setSearchKeyword(value: string): void
  /** 设置筛选范围；给了非空路径就默认开启筛选（VS Code 端「默认筛选」）。 */
  setWorkspaceScope(path: string): void
  /** 用户手动开关「只看当前项目」。 */
  setFilterByWorkspace(value: boolean): void
  setCurrentPage(page: number): void
  setPageSize(size: number): void
  setCreateDialogVisible(visible: boolean): void
  setCreating(value: boolean): void
  setDeleteLoading(value: boolean): void
  setCreateForm(form: CreateSessionParams): void
  setWorkspaceAllSuggestions(suggestions: string[]): void
  setWorkspacePickerVisible(visible: boolean): void
  extractWorkspaceSuggestions(): void
  saveRecentWorkspace(workspace: string): void
  selectWorkspaceFromPicker(file: WorkspaceFile): void
  handleWorkspaceConfirm(path: string): void
  resetCreateForm(): void
  fetchHomeDirectory(): Promise<string>
  getHomeDirectory(): string
  setHomeDirectory(path: string): void
  /** 用户动作触发的重拉（启停 / 删除 / 改描述后）：失败提示已在内部弹过，不 reject。 */
  refresh(): Promise<void>
  /**
   * 会话抽屉轮询 runner 状态：**静默**重拉当前页列表。
   *
   * `runner_status` 只在「拉列表」那一刻取快照，所以抽屉打开期间要靠它按时重拉；
   * 失败不弹提示、不翻 `loading`（每几秒一发，网络抖动交给下一拍），也不 reject。
   */
  pollRunnerStatuses(): Promise<void>
}

const RECENT_WORKSPACES = 'recent_workspaces'
const DEFAULT_FORM = (): CreateSessionParams => ({
  description: '',
  workspace: '',
  provider: undefined,
  model: undefined,
  category: 'normal',
})

export function createSessionSlice(): SessionSlice {
  const ctx = useCtx()
  const sessions = ref<Session[]>([])
  const loading = ref(false)
  const total = ref(0)
  const currentPage = ref(1)
  const pageSize = ref(20)
  const searchKeyword = ref('')
  const workspaceScope = ref('')
  const filterByWorkspace = ref(false)
  const selectedSessions = ref<string[]>([])
  const createDialogVisible = ref(false)
  const creating = ref(false)
  const deleteLoading = ref(false)
  const deletingSessions = ref(new Set<string>())
  const createForm = ref<CreateSessionParams>(DEFAULT_FORM())
  const workspaceAllSuggestions = ref<string[]>([])
  const workspacePickerVisible = ref(false)
  const homeDirectory = ref('')

  const isAllSelected = computed(
    () => sessions.value.length > 0 && selectedSessions.value.length === sessions.value.length,
  )
  const isIndeterminate = computed(
    () => selectedSessions.value.length > 0 && selectedSessions.value.length < sessions.value.length,
  )

  async function fetchSessions(
    params?: { skip?: number; limit?: number; keyword?: string },
    silent = false,
  ): Promise<void> {
    if (!silent) loading.value = true
    try {
      const query: SessionQueryParams = {
        skip: params?.skip ?? (currentPage.value - 1) * pageSize.value,
        limit: params?.limit ?? pageSize.value,
        keyword: params?.keyword ?? (searchKeyword.value || undefined),
      }
      // 只在开关真的打开时带上：`workspace: undefined` 会让「没筛选」的请求也变样
      // （后端按 query string 解析，空值等于不过滤，但请求体本身要可断言）。
      if (filterByWorkspace.value && workspaceScope.value) query.workspace = workspaceScope.value
      const response = await ctx.apiClient.call('getSessions', query)
      sessions.value = response.sessions || []
      total.value = response.total || 0
    } catch (error) {
      if (!silent) ctx.feedback.error('加载会话列表失败')
      throw error
    } finally {
      if (!silent) loading.value = false
    }
  }

  function resetCreateForm(): void {
    createForm.value = DEFAULT_FORM()
  }

  async function createSession(params: CreateSessionParams, autoCloseDialog = true): Promise<unknown> {
    creating.value = true
    try {
      const response = await ctx.apiClient.call('createSession', {
        description: params.description || undefined,
        workspace: params.workspace || undefined,
        provider: params.provider || undefined,
        model: params.model || undefined,
        category: params.category || 'normal',
      })
      ctx.feedback.info('会话创建成功')
      if (response?.session_id) {
        sessions.value.unshift({
          session_id: response.session_id,
          description: response.description || params.description,
          workspace: response.workspace || params.workspace || '',
          category: params.category || 'normal',
          created_at: new Date().toISOString(),
          runner_status: 'starting',
        })
        total.value += 1
      }
      resetCreateForm()
      if (autoCloseDialog) createDialogVisible.value = false
      setTimeout(() => void fetchSessions(), 300)
      return response
    } catch (error) {
      const message = errorText(error)
      if (params.category === 'agent-orchestration' && message.includes('自定义 Agent')) {
        ctx.feedback.warn('未找到自定义 Agent 配置，已在创建页面切换为普通会话')
      } else {
        ctx.feedback.error(`创建会话失败: ${message}`)
      }
      throw error
    } finally {
      creating.value = false
    }
  }

  function isDeleting(id: string): boolean {
    return deletingSessions.value.has(id)
  }

  function markDeleting(ids: string[], deleting: boolean): void {
    const next = new Set(deletingSessions.value)
    for (const id of ids) {
      if (deleting) next.add(id)
      else next.delete(id)
    }
    deletingSessions.value = next
  }

  /**
   * 删除单个会话（会话管理卡片上的「删除」按钮）。
   *
   * 与批量删除一致：**先确认再删**。删除是不可恢复操作（会话消息、快照、记忆缓存一起清），
   * 卡片上「删除」按钮又紧邻「启动/停止」，误点概率不低，所以不能像以前那样点了就删。
   *
   * 确认框弹出前先打上 `deleting` 标记：确认框是异步的，用户连点两下会各弹一个确认框，
   * 取消时再把标记撤掉（`isDeleting` 只是防重入，不代表已经在删）。
   */
  async function deleteSession(id: string): Promise<boolean> {
    if (isDeleting(id)) return false
    markDeleting([id], true)
    const label = sessions.value.find((s) => s.session_id === id)?.description?.trim() || id
    const confirmed = await ctx.feedback.confirm(`确定要删除会话「${label}」吗？此操作不可恢复。`)
    if (!confirmed) {
      markDeleting([id], false)
      return false
    }
    try {
      await ctx.apiClient.call('deleteSession', { session_id: id })
      ctx.feedback.info('会话已删除')
      selectedSessions.value = selectedSessions.value.filter((sid) => sid !== id)
      sessions.value = sessions.value.filter((s) => s.session_id !== id)
      total.value = Math.max(0, total.value - 1)
      if (!sessions.value.length && currentPage.value > 1) {
        currentPage.value = 1
        await fetchSessions()
      } else {
        setTimeout(() => void fetchSessions(), 500)
      }
    } catch (error) {
      ctx.feedback.error('删除会话失败')
      throw error
    } finally {
      markDeleting([id], false)
    }
    return true
  }

  async function deleteSessions(ids: string[]): Promise<void> {
    if (!ids.length) return
    const confirmed = await ctx.feedback.confirm(`确定要删除选中的 ${ids.length} 个会话吗？此操作不可恢复。`)
    if (!confirmed) return
    markDeleting(ids, true)
    try {
      await ctx.apiClient.call('deleteSessions', { session_ids: ids })
      ctx.feedback.info(`成功删除 ${ids.length} 个会话`)
      selectedSessions.value = selectedSessions.value.filter((id) => !ids.includes(id))
      const deleted = new Set(ids)
      sessions.value = sessions.value.filter((s) => !deleted.has(s.session_id))
      total.value = Math.max(0, total.value - ids.length)
      if (!sessions.value.length && currentPage.value > 1) {
        currentPage.value = 1
        await fetchSessions()
      } else {
        setTimeout(() => void fetchSessions(), 500)
      }
    } catch (error) {
      ctx.feedback.error('批量删除失败')
      throw error
    } finally {
      markDeleting(ids, false)
    }
  }

  async function updateSession(id: string, params: UpdateSessionParams): Promise<boolean> {
    try {
      await ctx.apiClient.call('updateSession', { session_id: id, ...params })
      ctx.feedback.info('会话描述已更新')
      const session = sessions.value.find((s) => s.session_id === id)
      if (session && params.description !== undefined) session.description = params.description
      return true
    } catch (error) {
      ctx.feedback.error(`更新会话失败: ${errorText(error)}`)
      throw error
    }
  }

  function extractWorkspaceSuggestions(): void {
    const workspaces = new Set<string>()
    for (const session of sessions.value) {
      if (session.workspace?.trim()) workspaces.add(session.workspace.trim())
    }
    try {
      const recent: unknown = JSON.parse(ctx.storage.get<string>(RECENT_WORKSPACES) || '[]')
      if (Array.isArray(recent)) {
        for (const item of recent) if (typeof item === 'string' && item.trim()) workspaces.add(item.trim())
      }
    } catch {
      /* ignore malformed cache */
    }
    workspaceAllSuggestions.value = [...workspaces].filter((ws) => ws.length > 0)
  }

  function saveRecentWorkspace(workspace: string): void {
    try {
      const recent: unknown = JSON.parse(ctx.storage.get<string>(RECENT_WORKSPACES) || '[]')
      const list = (
        Array.isArray(recent) ? recent.filter((item): item is string => typeof item === 'string') : []
      ).filter((item) => item !== workspace)
      list.unshift(workspace)
      ctx.storage.set(RECENT_WORKSPACES, JSON.stringify(list.slice(0, 10)))
      extractWorkspaceSuggestions()
    } catch {
      /* ignore malformed cache */
    }
  }

  async function fetchHomeDirectory(): Promise<string> {
    try {
      const response = await ctx.apiClient.call('getHomeDirectory', undefined)
      homeDirectory.value = response.home_dir
    } catch {
      homeDirectory.value = '/home/ubuntu'
    }
    return homeDirectory.value
  }

  return {
    sessions,
    loading,
    total,
    currentPage,
    pageSize,
    searchKeyword,
    workspaceScope,
    filterByWorkspace,
    selectedSessions,
    createDialogVisible,
    creating,
    deleteLoading,
    deletingSessions,
    createForm,
    workspaceAllSuggestions,
    workspacePickerVisible,
    homeDirectory,
    isAllSelected,
    isIndeterminate,
    fetchSessions,
    createSession,
    isDeleting,
    deleteSession,
    deleteSessions,
    updateSession,
    selectSession(id) {
      if (!selectedSessions.value.includes(id)) selectedSessions.value.push(id)
    },
    deselectSession(id) {
      selectedSessions.value = selectedSessions.value.filter((sid) => sid !== id)
    },
    toggleSelectSession(id) {
      if (selectedSessions.value.includes(id)) this.deselectSession(id)
      else this.selectSession(id)
    },
    selectAll() {
      for (const session of sessions.value) {
        if (!selectedSessions.value.includes(session.session_id)) selectedSessions.value.push(session.session_id)
      }
    },
    deselectAll() {
      selectedSessions.value = []
    },
    clearSelection() {
      selectedSessions.value = []
    },
    setSearchKeyword(value) {
      searchKeyword.value = value
      currentPage.value = 1
    },
    setWorkspaceScope(path) {
      const next = path.trim()
      workspaceScope.value = next
      // 「默认筛选」：宿主给出当前项目就只看它；没有项目（Web / 未打开文件夹）就不筛。
      filterByWorkspace.value = Boolean(next)
      currentPage.value = 1
    },
    setFilterByWorkspace(value) {
      filterByWorkspace.value = value
      // 筛选范围变了，页码必须回到第 1 页：筛选后的总页数可能比当前页小得多。
      currentPage.value = 1
    },
    setCurrentPage(page) {
      currentPage.value = page
    },
    setPageSize(size) {
      pageSize.value = size
      currentPage.value = 1
    },
    setCreateDialogVisible(visible) {
      createDialogVisible.value = visible
    },
    setCreating(value) {
      creating.value = value
    },
    setDeleteLoading(value) {
      deleteLoading.value = value
    },
    setCreateForm(form) {
      createForm.value = form
    },
    setWorkspaceAllSuggestions(suggestions) {
      workspaceAllSuggestions.value = suggestions
    },
    setWorkspacePickerVisible(visible) {
      workspacePickerVisible.value = visible
    },
    extractWorkspaceSuggestions,
    saveRecentWorkspace,
    selectWorkspaceFromPicker(file) {
      if (file.is_dir) {
        createForm.value.workspace = file.path
        workspacePickerVisible.value = false
        saveRecentWorkspace(file.path)
      } else ctx.feedback.warn('请选择目录而不是文件')
    },
    handleWorkspaceConfirm(path) {
      createForm.value.workspace = path
      saveRecentWorkspace(path)
    },
    resetCreateForm,
    fetchHomeDirectory,
    getHomeDirectory: () => homeDirectory.value,
    setHomeDirectory(path) {
      homeDirectory.value = path
    },
    /**
     * 重拉当前页列表。吞掉 rejection（不是吞掉错误提示）：非静默的失败提示已在
     * `fetchSessions` 里弹过，再抛出去只会让 `void refresh()` 变成 unhandled rejection。
     */
    refresh: async () => {
      try {
        await fetchSessions()
      } catch {
        /* 提示已由 fetchSessions 发出 */
      }
    },
    /**
     * 抽屉轮询：静默重拉（`silent = true` → 不翻 loading、不弹「加载会话列表失败」），
     * 失败留给抽屉的下一拍重试。分页 / 关键词沿用 store 当前值。
     */
    pollRunnerStatuses: async () => {
      try {
        await fetchSessions(undefined, true)
      } catch {
        /* 轮询失败静默：抽屉下一拍再试 */
      }
    },
  }
}
