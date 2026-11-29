/**
 * 任务 / Job 列表绑定层（`useTaskWorkspace` / `useJobWorkspace`）回归测试。
 *
 * 回归背景：任务管理与 Job 管理的「筛选后重新请求」「按当前会话筛选」原本各宿主
 * 各写一份 —— Web `views/Tasks.vue` / `views/Jobs.vue` 有 watch，VS Code `App.vue`
 * 没有，于是同一个共享屏幕在 VS Code 上点状态筛选列表纹丝不动；侧栏入口
 * `navigate({ screen: 'tasks' })` 也不带 `session_id`，进来看到的是全部会话的数据。
 * 逻辑收口到这两个 composable 后，用它们的行为把两端一起钉住。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { JobType } from '@broca/protocol'
import type { Job, Task } from '@broca/protocol'
import { useTaskStore } from '../stores/task.ts'
import { useJobStore } from '../stores/job.ts'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import { useTaskWorkspace } from './useTaskWorkspace.ts'
import { useJobWorkspace } from './useJobWorkspace.ts'
import { resolveWorkspaceScope, workspaceScopeKey } from './workspaceScope.ts'

const TASK: Task = {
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
const TASK_DETAIL = { task: TASK, comments: [], children: [] }

const JOB: Job = {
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
const JOB_DETAIL = { job: JOB, executions: [] }

type Handler = (payload?: unknown) => unknown

function api(ctx: TestPlatform, table: Record<string, Handler>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: unknown) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)
}

/** 在组件上下文中运行 composable（`onMounted` / `watch` 需要实例）。 */
function harness(run: () => void) {
  return mount(
    defineComponent({
      setup() {
        run()
        return () => h('div')
      },
    }),
  )
}

const taskTable = (): Record<string, Handler> => ({
  getTasks: () => ({ tasks: [TASK], total: 1 }),
  getTaskDetail: () => TASK_DETAIL,
  createTask: () => ({ task: TASK }),
  updateTask: () => ({ task: TASK }),
  deleteTask: () => ({ ok: true }),
  addTaskComment: () => ({ comment: { id: 'c-1' } }),
})

const jobTable = (): Record<string, Handler> => ({
  getJobs: () => ({ jobs: [JOB], total: 1 }),
  getJobDetail: () => JOB_DETAIL,
  executeJobNow: () => ({ ok: true }),
  pauseJob: () => ({ ok: true }),
  resumeJob: () => ({ ok: true }),
  deleteJob: () => ({ ok: true }),
})

describe('resolveWorkspaceScope', () => {
  it('trims params and treats blanks as "not filtered"', () => {
    expect(resolveWorkspaceScope()).toEqual({ sessionId: '', parentId: '' })
    expect(resolveWorkspaceScope({ params: () => ({ session_id: ' s-1 ', parent_id: '' }) })).toEqual({
      sessionId: 's-1',
      parentId: '',
    })
    expect(workspaceScopeKey({ sessionId: 's-1', parentId: '' })).not.toBe(
      workspaceScopeKey({ sessionId: '', parentId: '' }),
    )
  })
})

describe('useTaskWorkspace', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('进屏参数带 session_id 时按会话筛选，且只发一次列表请求', async () => {
    const call = api(ctx, taskTable())
    const store = useTaskStore()

    harness(() => useTaskWorkspace({ params: () => ({ session_id: 's-1' }) }))
    await flushPromises()

    expect(store.sessionFilter).toBe('s-1')
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's-1', skip: 0, limit: 20 })
  })

  it('状态 / 优先级 / 分配对象筛选变化都会重新请求（VS Code 侧此前完全没有这一步）', async () => {
    const call = api(ctx, taskTable())
    const store = useTaskStore()

    harness(() => {
      useTaskWorkspace()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)

    store.setStatusFilter('completed')
    await nextTick()
    await flushPromises()

    expect(call).toHaveBeenCalledTimes(2)
    expect(call.mock.calls[1]![1]).toMatchObject({ status: 'completed' })

    store.setPriorityFilter('high')
    await nextTick()
    await flushPromises()
    expect(call.mock.calls[2]![1]).toMatchObject({ status: 'completed', priority: 'high' })
  })

  it('「进入列表屏」和「参数带来会话筛选」同轮发生时只发一次请求', async () => {
    const call = api(ctx, taskTable())
    const active = ref(false)
    const params = ref<{ session_id?: string }>({})

    harness(() => useTaskWorkspace({ active: () => active.value, params: () => params.value }))
    await flushPromises()
    expect(call).not.toHaveBeenCalled()

    // VS Code 侧栏入口：「切到 tasks 屏」与「带 session_id」是同一次导航。
    active.value = true
    params.value = { session_id: 's-1' }
    await nextTick()
    await flushPromises()

    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's-1' })
  })

  it('点「会话」标签上的 × 清除后重新拉全量列表', async () => {
    const call = api(ctx, taskTable())
    const store = useTaskStore()

    let binding!: ReturnType<typeof useTaskWorkspace>
    harness(() => {
      binding = useTaskWorkspace({ params: () => ({ session_id: 's-1' }) })
    })
    await flushPromises()
    expect(store.sessionFilter).toBe('s-1')

    binding.listHandlers.clearSession()
    await nextTick()
    await flushPromises()

    expect(store.sessionFilter).toBe('')
    expect(call.mock.calls.at(-1)![1]).toMatchObject({ session_id: undefined })
  })

  it('长驻面板（active 由 false 变 true）进入列表屏时补一次拉取', async () => {
    const call = api(ctx, taskTable())
    const active = ref(false)

    harness(() =>
      useTaskWorkspace({
        active: () => active.value,
        params: () => ({ session_id: 's-1' }),
      }),
    )
    await flushPromises()
    expect(call).not.toHaveBeenCalled()

    active.value = true
    await flushPromises()

    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's-1' })
  })

  it('列表 props 摊平 store 状态，列表事件翻译成 store 调用', async () => {
    api(ctx, taskTable())
    const store = useTaskStore()

    let binding!: ReturnType<typeof useTaskWorkspace>
    harness(() => {
      binding = useTaskWorkspace()
    })
    await flushPromises()

    expect(binding.listProps.tasks).toHaveLength(1)
    expect(binding.listProps.total).toBe(1)
    expect(binding.listProps.currentPage).toBe(1)

    binding.listHandlers.select(TASK.task_id)
    expect(store.selectedTasks).toEqual([TASK.task_id])
    binding.listHandlers.deselect(TASK.task_id)
    expect(store.selectedTasks).toEqual([])

    binding.listHandlers['update:keyword']('docs')
    await flushPromises()
    expect(store.searchKeyword).toBe('docs')
    expect(binding.listProps.keyword).toBe('docs')
  })

  it('详情关闭 / 删除后交给宿主的回调（Web 改路由、VS Code 退屏）', async () => {
    api(ctx, taskTable())
    const store = useTaskStore()
    const onClosed = vi.fn()
    const onDeleted = vi.fn()

    let binding!: ReturnType<typeof useTaskWorkspace>
    harness(() => {
      binding = useTaskWorkspace({ onClosed, onDeleted })
    })
    await flushPromises()

    await binding.openTask(TASK.task_id)
    expect(store.selectedTaskId).toBe(TASK.task_id)
    expect(binding.detailProps.detail?.task.task_id).toBe(TASK.task_id)

    binding.detailHandlers.close()
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(store.selectedTaskId).toBeUndefined()
  })

  it('创建任务时带上当前会话筛选（与 Web 旧行为一致）', async () => {
    api(ctx, taskTable())
    const store = useTaskStore()

    let binding!: ReturnType<typeof useTaskWorkspace>
    harness(() => {
      binding = useTaskWorkspace({ params: () => ({ session_id: 's-1' }) })
    })
    await flushPromises()

    await binding.createTask({ name: 'New', description: 'desc' })
    expect(store.sessionFilter).toBe('s-1')
  })
})

describe('useJobWorkspace', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('进屏参数带 session_id 时按会话筛选', async () => {
    const call = api(ctx, jobTable())
    const store = useJobStore()

    harness(() => useJobWorkspace({ params: () => ({ session_id: 's-1' }) }))
    await flushPromises()

    expect(store.sessionFilter).toBe('s-1')
    expect(call.mock.calls[0]![1]).toMatchObject({ session_id: 's-1' })
  })

  it('状态 / 类型筛选变化会重新请求', async () => {
    const call = api(ctx, jobTable())
    const store = useJobStore()

    harness(() => useJobWorkspace())
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)

    store.setStatusFilter('paused')
    await nextTick()
    await flushPromises()
    expect(call.mock.calls.at(-1)![1]).toMatchObject({ status: 'paused' })

    store.setJobTypeFilter(JobType.REMINDER)
    await nextTick()
    await flushPromises()
    expect(call.mock.calls.at(-1)![1]).toMatchObject({ job_type: 'reminder' })
  })

  it('长驻面板进入 Job 屏时补一次拉取，列表事件直通 store', async () => {
    const call = api(ctx, jobTable())
    const store = useJobStore()
    const active = ref(false)

    let binding!: ReturnType<typeof useJobWorkspace>
    harness(() => {
      binding = useJobWorkspace({
        active: () => active.value,
        params: () => ({ session_id: 's-1' }),
      })
    })
    await flushPromises()
    expect(call).not.toHaveBeenCalled()

    active.value = true
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)

    binding.listHandlers.execute(JOB.job_id)
    await flushPromises()
    expect(call.mock.calls.map(([op]) => op)).toContain('executeJobNow')
    expect(store.jobs).toHaveLength(1)
  })
})
