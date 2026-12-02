// R3.4 coverage backfill — session list slice (`sessionSlice.ts`, 1.4% before).
// Covers paging/search, optimistic create, single + bulk delete (with the empty-page
// rewind), workspace suggestion cache (C14-style JSON storage) and selection helpers.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createSessionSlice } from './sessionSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

const S1 = { session_id: 's-1', description: 'one', workspace: '/tmp/one', created_at: '2025-01-01' }
const S2 = { session_id: 's-2', description: 'two', workspace: '/tmp/two', created_at: '2025-01-02' }

function api(ctx: TestPlatform, table: Record<string, (payload?: never) => unknown>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: never) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)
}

function sessionSlice() {
  return createSessionSlice()
}

describe('session slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fetchSessions forwards paging + keyword and stores the page', async () => {
    const call = api(ctx, { getSessions: () => ({ sessions: [S1, S2], total: 30 }) })
    const sessions = sessionSlice()
    sessions.setSearchKeyword('one')
    sessions.setPageSize(5)

    await sessions.fetchSessions()

    expect(call.mock.calls[0]).toEqual(['getSessions', { skip: 0, limit: 5, keyword: 'one' }])
    expect(sessions.sessions.value).toHaveLength(2)
    expect(sessions.total.value).toBe(30)
    expect(sessions.loading.value).toBe(false)
  })

  it('fetchSessions tolerates a payload without sessions and reports hard failures', async () => {
    api(ctx, { getSessions: () => ({}) })
    const sessions = sessionSlice()
    await sessions.fetchSessions()
    expect(sessions.sessions.value).toEqual([])
    expect(sessions.total.value).toBe(0)

    const call = vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('offline') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(sessions.fetchSessions()).rejects.toThrow('offline')
    expect(error).toHaveBeenCalledWith('加载会话列表失败')
    expect(call).toHaveBeenCalled()
  })

  it('silent fetch never toggles the loading flag nor reports the error', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('quiet') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    const sessions = sessionSlice()

    await expect(sessions.fetchSessions(undefined, true)).rejects.toThrow('quiet')
    expect(sessions.loading.value).toBe(false)
    expect(error).not.toHaveBeenCalled()
  })

  it('createSession optimistically prepends and refreshes after the delay', async () => {
    vi.useFakeTimers()
    const call = api(ctx, {
      createSession: () => ({ session_id: 's-9', description: 'new', workspace: '/tmp/new' }),
      getSessions: () => ({ sessions: [S1], total: 1 }),
    })
    const info = vi.spyOn(ctx.feedback, 'info')
    const sessions = sessionSlice()
    sessions.setCreateDialogVisible(true)
    sessions.setCreateForm({ description: 'new', workspace: '/tmp/new', category: 'normal' })
    sessions.sessions.value = [S1]
    sessions.total.value = 1

    await sessions.createSession({ description: 'new', workspace: '/tmp/new', category: 'normal' })

    expect(call.mock.calls[0]).toEqual([
      'createSession',
      {
        description: 'new',
        workspace: '/tmp/new',
        provider: undefined,
        model: undefined,
        category: 'normal',
      },
    ])
    expect(info).toHaveBeenCalledWith('会话创建成功')
    expect(sessions.sessions.value[0]).toMatchObject({ session_id: 's-9', runner_status: 'starting' })
    expect(sessions.total.value).toBe(2)
    expect(sessions.createDialogVisible.value).toBe(false)
    expect(sessions.createForm.value.description).toBe('')
    expect(sessions.creating.value).toBe(false)
    vi.advanceTimersByTime(300)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['createSession', 'getSessions'])
  })

  it('createSession keeps the dialog open when autoCloseDialog is false', async () => {
    api(ctx, { createSession: () => ({ session_id: 's-9' }), getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()
    sessions.setCreateDialogVisible(true)

    await sessions.createSession({ description: '', workspace: '', category: 'normal' }, false)
    expect(sessions.createDialogVisible.value).toBe(true)
  })

  it('createSession turns the agent-orchestration precondition into a warning', async () => {
    api(ctx, {
      createSession: () => {
        throw new Error('未找到自定义 Agent 配置')
      },
    })
    const warn = vi.spyOn(ctx.feedback, 'warn')
    const error = vi.spyOn(ctx.feedback, 'error')
    const sessions = sessionSlice()

    await expect(
      sessions.createSession({ description: '', workspace: '', category: 'agent-orchestration' }),
    ).rejects.toThrow('未找到自定义 Agent 配置')
    expect(warn).toHaveBeenCalledWith('未找到自定义 Agent 配置，已在创建页面切换为普通会话')
    expect(error).not.toHaveBeenCalled()
  })

  it('createSession reports other failures with the error text', async () => {
    api(ctx, {
      createSession: () => {
        throw new Error('disk full')
      },
    })
    const error = vi.spyOn(ctx.feedback, 'error')
    const sessions = sessionSlice()

    await expect(sessions.createSession({ description: '', workspace: '', category: 'normal' })).rejects.toThrow(
      'disk full',
    )
    expect(error).toHaveBeenCalledWith('创建会话失败: disk full')
    expect(sessions.creating.value).toBe(false)
  })

  it('deleteSession marks the row as deleting, removes it and refetches', async () => {
    vi.useFakeTimers()
    const call = api(ctx, { deleteSession: () => ({}), getSessions: () => ({ sessions: [S2], total: 1 }) })
    const sessions = sessionSlice()
    sessions.sessions.value = [S1, S2]
    sessions.total.value = 2
    sessions.selectSession('s-1')

    const pending = sessions.deleteSession('s-1')
    expect(sessions.isDeleting('s-1')).toBe(true)
    expect(await pending).toBe(true)

    expect(sessions.isDeleting('s-1')).toBe(false)
    expect(sessions.sessions.value.map((s) => s.session_id)).toEqual(['s-2'])
    expect(sessions.selectedSessions.value).toEqual([])
    expect(sessions.total.value).toBe(1)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['deleteSession'])
    vi.advanceTimersByTime(500)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['deleteSession', 'getSessions'])
  })

  // Regression: 会话管理卡片的「删除」按钮曾经点了就删（无确认弹窗），与批量删除不一致。
  it('deleteSession asks for confirmation with the session title before deleting', async () => {
    const call = api(ctx, { deleteSession: () => ({}), getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()
    sessions.sessions.value = [S1]
    sessions.total.value = 1

    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(true)

    await sessions.deleteSession('s-1')

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0]![0]).toContain('one')
    expect(confirm.mock.calls[0]![0]).toContain('不可恢复')
    expect(call.mock.calls.map(([op]) => op)).toEqual(['deleteSession'])
    expect(sessions.sessions.value).toEqual([])
  })

  it('deleteSession keeps the session when the confirmation is dismissed', async () => {
    const call = api(ctx, { deleteSession: () => ({}), getSessions: () => ({ sessions: [S1], total: 1 }) })
    const sessions = sessionSlice()
    sessions.sessions.value = [S1]
    sessions.total.value = 1
    sessions.selectSession('s-1')

    vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)

    expect(await sessions.deleteSession('s-1')).toBe(false)

    expect(call).not.toHaveBeenCalled()
    // 防重入标记必须撤掉：否则取消一次之后这张卡片再也点不动删除
    expect(sessions.isDeleting('s-1')).toBe(false)
    expect(sessions.sessions.value.map((s) => s.session_id)).toEqual(['s-1'])
    expect(sessions.selectedSessions.value).toEqual(['s-1'])
    expect(sessions.total.value).toBe(1)
  })

  it('deleteSession ignores a double click while the request is in flight', async () => {
    let release: (() => void) | undefined
    const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op === 'deleteSession')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return {} as never
    }) as never)
    const sessions = sessionSlice()
    sessions.sessions.value = [S1]

    const first = sessions.deleteSession('s-1')
    expect(await sessions.deleteSession('s-1')).toBe(false) // second click: no-op
    release?.()
    await first
    expect(call.mock.calls.filter(([op]) => op === 'deleteSession')).toHaveLength(1)
  })

  it('deleteSession rewinds to page 1 when the last row on a page disappears', async () => {
    const call = api(ctx, { deleteSession: () => ({}), getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()
    sessions.sessions.value = [S1]
    sessions.total.value = 21
    sessions.setCurrentPage(2)

    await sessions.deleteSession('s-1')
    expect(sessions.currentPage.value).toBe(1)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['deleteSession', 'getSessions'])
  })

  it('deleteSession surfaces a failure and clears the deleting mark', async () => {
    api(ctx, {
      deleteSession: () => {
        throw new Error('locked')
      },
    })
    const error = vi.spyOn(ctx.feedback, 'error')
    const sessions = sessionSlice()
    sessions.sessions.value = [S1]

    await expect(sessions.deleteSession('s-1')).rejects.toThrow('locked')
    expect(error).toHaveBeenCalledWith('删除会话失败')
    expect(sessions.isDeleting('s-1')).toBe(false)
    expect(sessions.sessions.value).toHaveLength(1)
  })

  it('deleteSessions is confirm-guarded, bulk-deletes and rewinds when empty', async () => {
    const call = api(ctx, { deleteSessions: () => ({}), getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()
    sessions.sessions.value = [S1, S2]
    sessions.total.value = 22
    sessions.setCurrentPage(2)
    sessions.selectSession('s-1')
    sessions.selectSession('s-2')

    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)
    await sessions.deleteSessions(['s-1', 's-2'])
    expect(call).not.toHaveBeenCalled()
    expect(sessions.selectedSessions.value).toEqual(['s-1', 's-2'])

    confirm.mockResolvedValueOnce(true)
    const info = vi.spyOn(ctx.feedback, 'info')
    await sessions.deleteSessions(['s-1', 's-2'])
    expect(sessions.sessions.value).toEqual([])
    expect(sessions.selectedSessions.value).toEqual([])
    expect(info).toHaveBeenCalledWith('成功删除 2 个会话')
    expect(sessions.currentPage.value).toBe(1)
    expect(sessions.isDeleting('s-1')).toBe(false)
  })

  it('deleteSessions returns early for an empty id list and reports bulk failures', async () => {
    const call = api(ctx, {})
    const sessions = sessionSlice()
    await sessions.deleteSessions([])
    expect(call).not.toHaveBeenCalled()

    vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(true)
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('nope') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(sessions.deleteSessions(['s-1'])).rejects.toThrow('nope')
    expect(error).toHaveBeenCalledWith('批量删除失败')
    expect(sessions.isDeleting('s-1')).toBe(false)
  })

  it('updateSession patches the cached description and reports failures', async () => {
    const call = api(ctx, { updateSession: () => ({}) })
    const sessions = sessionSlice()
    sessions.sessions.value = [{ ...S1 }]

    await expect(sessions.updateSession('s-1', { description: 'renamed' })).resolves.toBe(true)
    expect(call.mock.calls[0]).toEqual(['updateSession', { session_id: 's-1', description: 'renamed' }])
    expect(sessions.sessions.value[0]?.description).toBe('renamed')

    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('denied') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(sessions.updateSession('s-1', { description: 'x' })).rejects.toThrow('denied')
    expect(error).toHaveBeenCalledWith('更新会话失败: denied')
  })

  it('workspace suggestions merge session workspaces with the recent cache', () => {
    const sessions = sessionSlice()
    sessions.sessions.value = [{ ...S1 }, { ...S2, workspace: '  ' }]
    ctx.storage.set('recent_workspaces', JSON.stringify(['/recent/a', '/tmp/one', 7]))

    sessions.extractWorkspaceSuggestions()
    expect(sessions.workspaceAllSuggestions.value.sort()).toEqual(['/recent/a', '/tmp/one'])
  })

  it('workspace suggestions survive a malformed cache', () => {
    const sessions = sessionSlice()
    sessions.sessions.value = [{ ...S1 }]
    ctx.storage.set('recent_workspaces', '{not json')
    expect(() => sessions.extractWorkspaceSuggestions()).not.toThrow()
    expect(sessions.workspaceAllSuggestions.value).toEqual(['/tmp/one'])
  })

  it('saveRecentWorkspace dedupes, prepends and caps the cache at 10 entries', () => {
    const sessions = sessionSlice()
    sessions.sessions.value = []
    ctx.storage.set('recent_workspaces', JSON.stringify(['/a', '/b']))

    sessions.saveRecentWorkspace('/b')
    expect(JSON.parse(ctx.storage.get<string>('recent_workspaces') ?? '[]')).toEqual(['/b', '/a'])

    for (let index = 0; index < 12; index += 1) sessions.saveRecentWorkspace(`/ws-${index}`)
    const cache = JSON.parse(ctx.storage.get<string>('recent_workspaces') ?? '[]') as string[]
    expect(cache).toHaveLength(10)
    expect(cache[0]).toBe('/ws-11')
    expect(sessions.workspaceAllSuggestions.value).toContain('/ws-11')
  })

  it('picker accepts directories, rejects files and confirm stores the path', () => {
    const sessions = sessionSlice()
    const warn = vi.spyOn(ctx.feedback, 'warn')
    sessions.setWorkspacePickerVisible(true)

    sessions.selectWorkspaceFromPicker({ name: 'file.txt', path: '/tmp/file.txt', is_dir: false })
    expect(warn).toHaveBeenCalledWith('请选择目录而不是文件')
    expect(sessions.createForm.value.workspace).toBe('')

    sessions.selectWorkspaceFromPicker({ name: 'tmp', path: '/tmp', is_dir: true })
    expect(sessions.createForm.value.workspace).toBe('/tmp')
    expect(sessions.workspacePickerVisible.value).toBe(false)

    sessions.handleWorkspaceConfirm('/var/log')
    expect(sessions.createForm.value.workspace).toBe('/var/log')
    expect(JSON.parse(ctx.storage.get<string>('recent_workspaces') ?? '[]')).toContain('/var/log')
  })

  it('fetchHomeDirectory falls back to the documented default', async () => {
    api(ctx, { getHomeDirectory: () => ({ home_dir: '/Users/smoke' }) })
    const sessions = sessionSlice()
    await expect(sessions.fetchHomeDirectory()).resolves.toBe('/Users/smoke')
    expect(sessions.getHomeDirectory()).toBe('/Users/smoke')

    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('no host') as never)
    await expect(sessions.fetchHomeDirectory()).resolves.toBe('/home/ubuntu')
    sessions.setHomeDirectory('/custom')
    expect(sessions.getHomeDirectory()).toBe('/custom')
  })

  it('selection + form setters keep derived flags in sync', () => {
    const sessions = sessionSlice()
    sessions.sessions.value = [S1, S2]
    expect(sessions.isAllSelected.value).toBe(false)

    sessions.selectSession('s-1')
    sessions.selectSession('s-1')
    expect(sessions.selectedSessions.value).toEqual(['s-1'])
    expect(sessions.isIndeterminate.value).toBe(true)

    sessions.toggleSelectSession('s-2')
    expect(sessions.isAllSelected.value).toBe(true)
    sessions.toggleSelectSession('s-2')
    expect(sessions.selectedSessions.value).toEqual(['s-1'])
    sessions.selectAll()
    expect(sessions.selectedSessions.value).toEqual(['s-1', 's-2'])
    sessions.deselectSession('s-1')
    expect(sessions.selectedSessions.value).toEqual(['s-2'])
    sessions.clearSelection()
    expect(sessions.selectedSessions.value).toEqual([])
    sessions.selectSession('s-1')
    sessions.deselectAll()
    expect(sessions.selectedSessions.value).toEqual([])

    sessions.setCurrentPage(3)
    expect(sessions.currentPage.value).toBe(3)
    sessions.setPageSize(50)
    expect(sessions.currentPage.value).toBe(1)
    sessions.setCreating(true)
    expect(sessions.creating.value).toBe(true)
    sessions.setDeleteLoading(true)
    expect(sessions.deleteLoading.value).toBe(true)
    sessions.setWorkspaceAllSuggestions(['/x'])
    expect(sessions.workspaceAllSuggestions.value).toEqual(['/x'])
    sessions.setCreateForm({ description: 'kept', workspace: '/w', category: 'normal' })
    sessions.resetCreateForm()
    expect(sessions.createForm.value).toEqual({
      description: '',
      workspace: '',
      provider: undefined,
      model: undefined,
      category: 'normal',
    })
  })

  it('refresh delegates to fetchSessions', async () => {
    const call = api(ctx, { getSessions: () => ({ sessions: [S1], total: 1 }) })
    const sessions = sessionSlice()
    await sessions.refresh()
    expect(call.mock.calls[0]?.[0]).toBe('getSessions')
    expect(sessions.sessions.value).toHaveLength(1)
  })

  /**
   * 抽屉轮询的「怎么拉」收在 store 里（宿主只 `@poll="() => void store.pollRunnerStatuses()"`）：
   *   - 静默：不翻 `loading`、失败不弹提示（每几秒一发，抖动不该刷错误）；
   *   - 不 reject：`void` 调用不该产生 unhandled rejection；
   *   - 沿用当前分页 / 关键词，只为了拿新的 `runner_status`。
   */
  it('pollRunnerStatuses 静默重拉当前页，失败不弹提示也不 reject', async () => {
    const call = api(ctx, {
      getSessions: () => ({
        sessions: [{ ...S1, runner_status: 'alive' } as never],
        total: 1,
      }),
    })
    const sessions = sessionSlice()
    sessions.setSearchKeyword('日报')
    sessions.setPageSize(5)

    await sessions.pollRunnerStatuses()
    expect(call).toHaveBeenCalledWith('getSessions', { skip: 0, limit: 5, keyword: '日报' })
    expect(sessions.sessions.value[0]?.runner_status).toBe('alive')
    // 静默：轮询不该翻 loading
    expect(sessions.loading.value).toBe(false)

    const errorFeedback = vi.spyOn(ctx.feedback, 'error')
    call.mockImplementation((async () => {
      throw new Error('network down')
    }) as never)
    await expect(sessions.pollRunnerStatuses()).resolves.toBeUndefined()
    expect(errorFeedback).not.toHaveBeenCalled()
    expect(sessions.loading.value).toBe(false)
  })

  /**
   * 「只看当前项目」：筛选范围由宿主注入（VS Code 传当前文件夹），过滤在**服务端**做。
   * 这里的契约是「开关真开着才把 workspace 带进 query」——否则 Web 端与关闭状态的请求
   * 都得多带一个空 key，后端还会照 `workspace=` 走一遍筛选。
   */
  it('setWorkspaceScope 默认开启筛选，并把 workspace 带进 getSessions', async () => {
    const call = api(ctx, { getSessions: () => ({ sessions: [S1], total: 1 }) })
    const sessions = sessionSlice()

    sessions.setWorkspaceScope('/ws/project')
    expect(sessions.workspaceScope.value).toBe('/ws/project')
    expect(sessions.filterByWorkspace.value).toBe(true)

    await sessions.fetchSessions()
    expect(call).toHaveBeenCalledWith('getSessions', {
      skip: 0,
      limit: 20,
      keyword: undefined,
      workspace: '/ws/project',
    })

    // 轮询也必须沿用筛选（否则抽屉开着几秒后列表就"变回"全量）
    await sessions.pollRunnerStatuses()
    expect(call).toHaveBeenLastCalledWith('getSessions', {
      skip: 0,
      limit: 20,
      keyword: undefined,
      workspace: '/ws/project',
    })
  })

  it('关掉开关 / 没有 scope 时不带 workspace（Web 端行为不变）', async () => {
    const call = api(ctx, { getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()

    await sessions.fetchSessions()
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty('workspace')

    sessions.setWorkspaceScope('/ws/project')
    sessions.setFilterByWorkspace(false)
    await sessions.fetchSessions()
    expect(call.mock.calls[1]?.[1]).not.toHaveProperty('workspace')

    // scope 为空（Web 端 / 没打开文件夹）→ 筛选自动关闭
    sessions.setWorkspaceScope('   ')
    expect(sessions.filterByWorkspace.value).toBe(false)
    expect(sessions.workspaceScope.value).toBe('')
  })

  it('切换筛选范围时页码回到第 1 页（筛选后的总页数可能更少）', async () => {
    api(ctx, { getSessions: () => ({ sessions: [], total: 0 }) })
    const sessions = sessionSlice()

    sessions.setCurrentPage(3)
    sessions.setFilterByWorkspace(true)
    expect(sessions.currentPage.value).toBe(1)

    sessions.setCurrentPage(2)
    sessions.setWorkspaceScope('/ws/other')
    expect(sessions.currentPage.value).toBe(1)
  })

  it('refresh 失败时提示已在 fetchSessions 内弹出，refresh 自己不再向上抛', async () => {
    const errorFeedback = vi.spyOn(ctx.feedback, 'error')
    api(ctx, {
      getSessions: () => {
        throw new Error('network down')
      },
    })
    const sessions = sessionSlice()
    await expect(sessions.refresh()).resolves.toBeUndefined()
    expect(errorFeedback).toHaveBeenCalledWith('加载会话列表失败')
  })
})
