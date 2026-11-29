// R3.4 coverage backfill — task + job list/detail slices.
// Both slices were at 0% lines: everything (paging params, filtering, detail drawer,
// confirm-guarded delete, optimistic selection) was only exercised through the UI harness.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { Job, Task } from '@broca/protocol'
import { createTaskSlice } from './taskSlice.ts'
import { createJobSlice } from './jobSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

const TASK_A: Task = {
  task_id: 't-1',
  name: 'Write docs',
  description: 'describe',
  status: 'pending',
  priority: 'medium',
  assignee: 'alice',
  session_id: 's-1',
  parent_id: '',
  details: '',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}
const TASK_B = { ...TASK_A, task_id: 't-2', name: 'Ship it', assignee: 'bob' }
const TASK_DETAIL = { task: TASK_A, comments: [], children: [] }

const JOB_A: Job = {
  job_id: 'j-1',
  name: 'Nightly',
  content: 'run tests',
  job_type: 'command',
  status: 'active',
  trigger_type: 'cron',
  trigger_config: { minute: '0' },
  session_id: 's-1',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}
const JOB_DETAIL = { job: JOB_A, executions: [] }

function api(ctx: TestPlatform, table: Record<string, (payload?: unknown) => unknown>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: unknown) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)
}

describe('task slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('fetchTasks sends paging + filter params and stores the page', async () => {
    const call = api(ctx, { getTasks: () => ({ tasks: [TASK_A, TASK_B], total: 42 }) })
    const tasks = createTaskSlice()
    tasks.setStatusFilter('pending')
    tasks.setPriorityFilter('high')
    tasks.setAssigneeFilter('alice')
    tasks.setSessionFilter('s-1')
    tasks.setParentFilter('t-0')
    tasks.setSearchKeyword('docs')
    tasks.setPageSize(10)

    await tasks.fetchTasks()

    const [op, params] = call.mock.calls[0] as [string, Record<string, unknown>]
    expect(op).toBe('getTasks')
    expect(params).toMatchObject({
      skip: 0,
      limit: 10,
      status: 'pending',
      priority: 'high',
      assignee: 'alice',
      session_id: 's-1',
      parent_id: 't-0',
      keyword: 'docs',
      order_by: 'created_at desc',
    })
    expect(tasks.tasks.value).toHaveLength(2)
    expect(tasks.total.value).toBe(42)
    expect(tasks.loading.value).toBe(false)
  })

  it('fetchTasks derives the page number from an explicit skip and reports failures', async () => {
    const call = api(ctx, { getTasks: () => ({ tasks: [], total: 0 }) })
    const tasks = createTaskSlice()
    await tasks.fetchTasks({ skip: 40, limit: 20 })
    expect(tasks.currentPage.value).toBe(3)

    call.mockImplementationOnce((async () => {
      throw new Error('boom')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(tasks.fetchTasks()).rejects.toThrow('boom')
    expect(error).toHaveBeenCalledWith('加载任务列表失败')
    expect(tasks.loading.value).toBe(false)
  })

  it('filteredTasks matches name / id / description / details case-insensitively', () => {
    const tasks = createTaskSlice()
    tasks.tasks.value = [TASK_A, TASK_B, { ...TASK_A, task_id: 't-3', name: 'Other', details: 'MAGIC token' }]
    tasks.setSearchKeyword('SHIP')
    expect(tasks.filteredTasks.value.map((task) => task.task_id)).toEqual(['t-2'])
    tasks.setSearchKeyword('magic')
    expect(tasks.filteredTasks.value.map((task) => task.task_id)).toEqual(['t-3'])
    tasks.setSearchKeyword('t-1')
    expect(tasks.filteredTasks.value.map((task) => task.task_id)).toEqual(['t-1'])
    tasks.setSearchKeyword('describe')
    expect(tasks.filteredTasks.value.map((task) => task.task_id)).toEqual(['t-1', 't-2', 't-3'])
    tasks.setSearchKeyword('')
    expect(tasks.filteredTasks.value).toHaveLength(3)
  })

  it('createTask returns the created task and refreshes the list', async () => {
    const call = api(ctx, { createTask: () => ({ task: TASK_B }), getTasks: () => ({ tasks: [TASK_B], total: 1 }) })
    const info = vi.spyOn(ctx.feedback, 'info')
    const tasks = createTaskSlice()

    const created = await tasks.createTask({ name: 'Ship it' } as never)
    expect(created).toEqual(TASK_B)
    expect(info).toHaveBeenCalledWith('任务创建成功')
    expect(call.mock.calls.map(([op]) => op)).toEqual(['createTask', 'getTasks'])

    call.mockImplementationOnce((async () => {
      throw new Error('nope')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(tasks.createTask({ name: 'x' } as never)).rejects.toThrow('nope')
    expect(error).toHaveBeenCalledWith('创建任务失败')
  })

  it('updateTask refreshes the open detail only for the selected task', async () => {
    const call = api(ctx, {
      updateTask: () => ({}),
      getTasks: () => ({ tasks: [TASK_A], total: 1 }),
      getTaskDetail: () => TASK_DETAIL,
    })
    const tasks = createTaskSlice()
    await tasks.openDetail('t-1')
    call.mockClear()

    await tasks.updateTask('t-1', { status: 'completed' })
    expect(call.mock.calls.map(([op]) => op)).toEqual(['updateTask', 'getTasks', 'getTaskDetail'])

    call.mockClear()
    await tasks.updateTask('t-2', { status: 'blocked' })
    expect(call.mock.calls.map(([op]) => op)).toEqual(['updateTask', 'getTasks'])

    call.mockImplementationOnce((async () => {
      throw new Error('bad')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(tasks.updateTask('t-1', {})).rejects.toThrow('bad')
    expect(error).toHaveBeenCalledWith('更新任务失败')
  })

  it('openDetail fetches once per task and closeDetail clears after the drawer delay', async () => {
    const call = api(ctx, { getTaskDetail: () => TASK_DETAIL })
    vi.useFakeTimers()
    try {
      const tasks = createTaskSlice()
      await tasks.openDetail('t-1')
      await tasks.openDetail('t-1') // same id, no refetch
      expect(call).toHaveBeenCalledTimes(1)
      expect(tasks.detailDrawerVisible.value).toBe(true)
      expect(tasks.taskDetail.value).toEqual(TASK_DETAIL)

      tasks.closeDetail()
      expect(tasks.selectedTaskId.value).toBeUndefined()
      expect(tasks.taskDetail.value).not.toBeNull() // still visible during the 300ms transition
      vi.advanceTimersByTime(300)
      expect(tasks.taskDetail.value).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fetchTaskDetail clears the detail and reports on failure', async () => {
    api(ctx, {
      getTaskDetail: () => {
        throw new Error('gone')
      },
    })
    const error = vi.spyOn(ctx.feedback, 'error')
    const tasks = createTaskSlice()

    await expect(tasks.fetchTaskDetail('t-9')).rejects.toThrow('gone')
    expect(tasks.taskDetail.value).toBeNull()
    expect(tasks.detailLoading.value).toBe(false)
    expect(error).toHaveBeenCalledWith('加载任务详情失败')
  })

  it('deleteTask respects the confirm dialog and clears the selection', async () => {
    const call = api(ctx, { deleteTask: () => ({}), getTasks: () => ({ tasks: [], total: 0 }) })
    const tasks = createTaskSlice()
    tasks.selectTask('t-1')
    await tasks.openDetail('t-1').catch(() => undefined)

    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)
    await tasks.deleteTask('t-1')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(call.mock.calls.map(([op]) => op)).not.toContain('deleteTask')
    expect(tasks.selectedTasks.value).toEqual(['t-1'])

    confirm.mockResolvedValueOnce(true)
    await tasks.deleteTask('t-1')
    expect(call.mock.calls.map(([op]) => op)).toContain('deleteTask')
    expect(tasks.selectedTasks.value).toEqual([])
    expect(tasks.selectedTaskId.value).toBeUndefined()
  })

  it('addComment reloads the open detail and propagates failures', async () => {
    const call = api(ctx, { addTaskComment: () => ({ comment: { id: 'c-1' } }), getTaskDetail: () => TASK_DETAIL })
    const tasks = createTaskSlice()
    await tasks.openDetail('t-1').catch(() => undefined)
    call.mockClear()

    await expect(tasks.addComment('t-1', 'alice', 'hi')).resolves.toEqual({ id: 'c-1' })
    expect(call.mock.calls.map(([op]) => op)).toEqual(['addTaskComment', 'getTaskDetail'])

    call.mockImplementationOnce((async () => {
      throw new Error('denied')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(tasks.addComment('t-1', 'alice', 'x')).rejects.toThrow('denied')
    expect(error).toHaveBeenCalledWith('添加评论失败')
  })

  it('searchTasks replaces the page and a failure keeps the previous rows', async () => {
    const call = api(ctx, { searchTasks: () => ({ tasks: [TASK_B], total: 1 }) })
    const tasks = createTaskSlice()
    tasks.tasks.value = [TASK_A]

    await tasks.searchTasks('ship', 's-1')
    expect(call.mock.calls[0]).toEqual(['searchTasks', { query: 'ship', session_id: 's-1' }])
    expect(tasks.tasks.value).toEqual([TASK_B])

    call.mockImplementationOnce((async () => {
      throw new Error('bad query')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(tasks.searchTasks('bad')).rejects.toThrow('bad query')
    expect(error).toHaveBeenCalledWith('搜索任务失败')
    expect(tasks.tasks.value).toEqual([TASK_B])
  })

  it('selection helpers cover toggle / select-all / deselect-all / pagination', () => {
    const tasks = createTaskSlice()
    tasks.tasks.value = [TASK_A, TASK_B]
    expect(tasks.isAllSelected.value).toBe(false)

    tasks.selectTask('t-1')
    tasks.selectTask('t-1')
    expect(tasks.selectedTasks.value).toEqual(['t-1'])
    expect(tasks.isIndeterminate.value).toBe(true)

    tasks.toggleSelectTask('t-2')
    expect(tasks.selectedTasks.value).toEqual(['t-1', 't-2'])
    expect(tasks.isAllSelected.value).toBe(true)

    tasks.toggleSelectTask('t-1')
    expect(tasks.selectedTasks.value).toEqual(['t-2'])
    tasks.selectAll()
    expect(tasks.selectedTasks.value).toEqual(['t-2', 't-1'])
    tasks.deselectTask('t-2')
    expect(tasks.selectedTasks.value).toEqual(['t-1'])
    tasks.clearSelection()
    expect(tasks.selectedTasks.value).toEqual([])
    tasks.deselectAll()
    expect(tasks.selectedTasks.value).toEqual([])

    tasks.setPage(4)
    expect(tasks.currentPage.value).toBe(4)
    tasks.setPageSize(50)
    expect(tasks.currentPage.value).toBe(1)
  })

  it('refresh reloads the list and the open detail together', async () => {
    const call = api(ctx, { getTasks: () => ({ tasks: [TASK_A], total: 1 }), getTaskDetail: () => TASK_DETAIL })
    const tasks = createTaskSlice()
    await tasks.openDetail('t-1')
    call.mockClear()

    await tasks.refresh()
    expect(call.mock.calls.map(([op]) => op)).toEqual(['getTasks', 'getTaskDetail'])
  })
})

describe('job slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('fetchJobs forwards every filter and derives the page from skip', async () => {
    const call = api(ctx, { getJobs: () => ({ jobs: [JOB_A], total: 7 }) })
    const jobs = createJobSlice()
    jobs.setStatusFilter('active')
    jobs.setJobTypeFilter('command')
    jobs.setSessionFilter('s-1')
    jobs.setSearchKeyword('night')
    await jobs.fetchJobs({ skip: 20, limit: 20 })

    const [op, params] = call.mock.calls[0] as [string, Record<string, unknown>]
    expect(op).toBe('getJobs')
    expect(params).toMatchObject({
      skip: 20,
      limit: 20,
      status: 'active',
      job_type: 'command',
      session_id: 's-1',
      keyword: 'night',
    })
    expect(jobs.currentPage.value).toBe(2)
    expect(jobs.total.value).toBe(7)

    call.mockImplementationOnce((async () => {
      throw new Error('offline')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(jobs.fetchJobs()).rejects.toThrow('offline')
    expect(error).toHaveBeenCalledWith('加载任务列表失败')
  })

  it('filteredJobs matches name / id / content', () => {
    const jobs = createJobSlice()
    jobs.jobs.value = [JOB_A, { ...JOB_A, job_id: 'j-2', name: 'Weekly', content: 'cleanup' }]
    jobs.setSearchKeyword('clean')
    expect(jobs.filteredJobs.value.map((job) => job.job_id)).toEqual(['j-2'])
    jobs.setSearchKeyword('j-1')
    expect(jobs.filteredJobs.value.map((job) => job.job_id)).toEqual(['j-1'])
    jobs.setSearchKeyword('weekly')
    expect(jobs.filteredJobs.value.map((job) => job.job_id)).toEqual(['j-2'])
    jobs.setSearchKeyword('')
    expect(jobs.filteredJobs.value).toHaveLength(2)
  })

  it('fetchJobDetail passes the execution limit and clears on failure', async () => {
    const call = api(ctx, { getJobDetail: () => JOB_DETAIL })
    const jobs = createJobSlice()
    await expect(jobs.fetchJobDetail('j-1', 10)).resolves.toEqual(JOB_DETAIL)
    expect(call.mock.calls[0]).toEqual(['getJobDetail', { job_id: 'j-1', limit: 10 }])

    api(ctx, {
      getJobDetail: () => {
        throw new Error('missing')
      },
    })
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(jobs.fetchJobDetail('j-2')).rejects.toThrow('missing')
    expect(jobs.jobDetail.value).toBeNull()
    expect(error).toHaveBeenCalledWith('加载任务详情失败')
  })

  it('executeJob marks the job as executing and always clears the flag', async () => {
    const call = api(ctx, {
      executeJobNow: () => ({}),
      getJobs: () => ({ jobs: [JOB_A], total: 1 }),
    })
    const jobs = createJobSlice()
    const pending = jobs.executeJob('j-1')
    expect(jobs.isExecuting('j-1')).toBe(true)
    await pending
    expect(jobs.isExecuting('j-1')).toBe(false)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['executeJobNow', 'getJobs'])

    call.mockImplementationOnce((async () => {
      throw new Error('runner down')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(jobs.executeJob('j-1')).rejects.toThrow('runner down')
    expect(jobs.isExecuting('j-1')).toBe(false)
    expect(error).toHaveBeenCalledWith('任务已触发执行失败')
  })

  it('pauseJob / resumeJob refresh the list and the open detail', async () => {
    const call = api(ctx, {
      pauseJob: () => ({}),
      resumeJob: () => ({}),
      getJobs: () => ({ jobs: [JOB_A], total: 1 }),
      getJobDetail: () => JOB_DETAIL,
    })
    const jobs = createJobSlice()
    await jobs.openDetail('j-1')
    call.mockClear()

    await jobs.pauseJob('j-1')
    expect(call.mock.calls.map(([op]) => op)).toEqual(['pauseJob', 'getJobs', 'getJobDetail'])
    call.mockClear()
    await jobs.resumeJob('j-1')
    expect(call.mock.calls.map(([op]) => op)).toEqual(['resumeJob', 'getJobs', 'getJobDetail'])
  })

  it('deleteJob is confirm-guarded and clears selection + detail', async () => {
    const call = api(ctx, {
      deleteJob: () => ({}),
      getJobs: () => ({ jobs: [], total: 0 }),
      getJobDetail: () => JOB_DETAIL,
    })
    const jobs = createJobSlice()
    jobs.selectJob('j-1')
    jobs.selectedJobId.value = 'j-1'
    jobs.jobDetail.value = JOB_DETAIL

    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)
    await jobs.deleteJob('j-1')
    expect(call.mock.calls.map(([op]) => op)).not.toContain('deleteJob')
    expect(jobs.selectedJobs.value).toEqual(['j-1'])

    confirm.mockResolvedValueOnce(true)
    await jobs.deleteJob('j-1')
    expect(call.mock.calls.map(([op]) => op)).toContain('deleteJob')
    expect(jobs.selectedJobs.value).toEqual([])
    expect(jobs.selectedJobId.value).toBeUndefined()
  })

  it('openDetail / closeDetail and selection helpers keep drawer state consistent', async () => {
    api(ctx, { getJobDetail: () => JOB_DETAIL })
    vi.useFakeTimers()
    try {
      const jobs = createJobSlice()
      await jobs.openDetail('j-1')
      expect(jobs.detailDrawerVisible.value).toBe(true)
      jobs.jobs.value = [JOB_A, { ...JOB_A, job_id: 'j-2' }]
      expect(jobs.isAllSelected.value).toBe(false)
      jobs.toggleSelectJob('j-1')
      jobs.toggleSelectJob('j-1')
      expect(jobs.selectedJobs.value).toEqual([])
      jobs.selectAll()
      expect(jobs.selectedJobs.value).toEqual(['j-1', 'j-2'])
      expect(jobs.isAllSelected.value).toBe(true)
      jobs.deselectJob('j-1')
      expect(jobs.isIndeterminate.value).toBe(true)
      jobs.clearSelection()
      jobs.deselectAll()
      expect(jobs.selectedJobs.value).toEqual([])

      jobs.setPage(2)
      expect(jobs.currentPage.value).toBe(2)
      jobs.setPageSize(5)
      expect(jobs.currentPage.value).toBe(1)

      jobs.closeDetail()
      expect(jobs.jobDetail.value).toEqual(JOB_DETAIL)
      vi.advanceTimersByTime(300)
      expect(jobs.jobDetail.value).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refresh reloads list and open detail', async () => {
    const call = api(ctx, { getJobs: () => ({ jobs: [JOB_A], total: 1 }), getJobDetail: () => JOB_DETAIL })
    const jobs = createJobSlice()
    await jobs.openDetail('j-1')
    call.mockClear()
    await jobs.refresh()
    expect(call.mock.calls.map(([op]) => op)).toEqual(['getJobs', 'getJobDetail'])
  })
})
