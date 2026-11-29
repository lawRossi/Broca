/* eslint-disable vue/one-component-per-file -- 受控替身：一个文件里需要多个极简 stub */
/**
 * Web 任务 / Job 管理页宿主回归。
 *
 * 页面本体是共享的 `TaskListScreen` / `JobListScreen` + `useTaskWorkspace` /
 * `useJobWorkspace`，宿主只做三件事：登录守卫、把路由 `?session_id` 交给绑定层、
 * 详情/清除筛选时改路由。
 *
 * 回归背景：`views/Tasks.vue` 重构时丢了「`route.query.session_id` → `sessionFilter`」，
 * 而 `views/Jobs.vue` 还留着 —— 两端（Web / VS Code）行为因此各不相同。这里把
 * 「参数来源」「事件转发」「路由跳转保留筛选参数」钉住，防止绑定层被绕过。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const mock = vi.hoisted(() => {
  const taskListProps = {
    tasks: [{ task_id: 't-1' }],
    loading: false,
    total: 1,
    currentPage: 1,
    pageSize: 20,
    keyword: '',
    status: 'pending',
    priority: '',
    assignee: '',
    sessionFilter: 's-1',
    parentFilter: '',
    selected: [],
  }
  const jobListProps = {
    jobs: [{ job_id: 'j-1' }],
    loading: false,
    total: 1,
    currentPage: 1,
    pageSize: 20,
    keyword: '',
    status: 'active',
    jobType: '',
    sessionFilter: 's-1',
    selected: [],
  }
  const taskListHandlers = {
    clearSession: vi.fn(),
    'update:status': vi.fn(),
    refresh: vi.fn(),
  }
  const jobListHandlers = {
    clearSession: vi.fn(),
    'update:status': vi.fn(),
    refresh: vi.fn(),
  }
  const taskStore = { setSessionFilter: vi.fn(), selectedTaskId: undefined as string | undefined }
  const jobStore = {
    setSessionFilter: vi.fn(),
    selectedJobId: undefined as string | undefined,
    isExecuting: () => false,
  }
  const taskDetailHandlers = { close: vi.fn() }
  const jobDetailHandlers = { close: vi.fn() }
  const taskOptions: Record<string, unknown> = {}
  const jobOptions: Record<string, unknown> = {}
  const taskBinding = {
    store: taskStore,
    listProps: taskListProps,
    listHandlers: taskListHandlers,
    detailProps: { detail: null, loading: false },
    detailHandlers: taskDetailHandlers,
    openTask: vi.fn(),
    createTask: vi.fn(() => Promise.resolve()),
  }
  const jobBinding = {
    store: jobStore,
    listProps: jobListProps,
    listHandlers: jobListHandlers,
    detailProps: { detail: null, loading: false },
    detailHandlers: jobDetailHandlers,
    openJob: vi.fn(),
  }
  const userStore = { isLoggedIn: true }
  const router = { push: vi.fn(() => Promise.resolve()), replace: vi.fn(() => Promise.resolve()) }
  const route = { query: {} as Record<string, string | undefined> }
  return {
    taskListProps,
    jobListProps,
    taskListHandlers,
    jobListHandlers,
    taskStore,
    jobStore,
    taskDetailHandlers,
    jobDetailHandlers,
    taskOptions,
    jobOptions,
    taskBinding,
    jobBinding,
    userStore,
    router,
    route,
  }
})

vi.mock('vue-router', () => ({
  useRoute: () => mock.route,
  useRouter: () => mock.router,
}))

vi.mock('@broca/features', async () => {
  const { defineComponent, h } = await import('vue')
  const listStub = (name: string, testId: string, statusKey: string) =>
    defineComponent({
      name,
      props: {
        status: { type: String, default: '' },
        sessionFilter: { type: String, default: '' },
      },
      emits: ['update:status', 'clearSession', 'open', 'edit', 'create'],
      setup(props, { emit }) {
        return () =>
          h('div', { 'data-testid': testId }, [
            h('span', { 'data-testid': `${testId}-status` }, String(props.status)),
            h('span', { 'data-testid': `${testId}-session` }, String(props.sessionFilter)),
            h('button', { 'data-testid': `${testId}-set-status`, onClick: () => emit('update:status', 'completed') }),
            h('button', { 'data-testid': `${testId}-clear-session`, onClick: () => emit('clearSession') }),
            h('button', { 'data-testid': `${testId}-open`, onClick: () => emit('open', statusKey) }),
            h('button', { 'data-testid': `${testId}-create`, onClick: () => emit('create') }),
          ])
      },
    })
  const detailStub = (name: string, testId: string) =>
    defineComponent({
      name,
      props: { detail: { type: Object, default: null }, loading: Boolean, visible: Boolean },
      emits: ['close', 'update', 'comment', 'delete', 'openChild', 'execute', 'pause', 'resume'],
      template: `<div :data-testid="'${testId}'" :data-visible="String(visible)" />`,
    })
  const dialogStub = defineComponent({
    name: 'CreateTaskDialog',
    props: { visible: Boolean },
    emits: ['update:visible', 'create'],
    template: `<div data-testid="create-task-dialog" :data-visible="String(visible)" />`,
  })
  return {
    TaskListScreen: listStub('TaskListScreen', 'task-list', 't-1'),
    JobListScreen: listStub('JobListScreen', 'job-list', 'j-1'),
    TaskDetailScreen: detailStub('TaskDetailScreen', 'task-detail'),
    JobDetailScreen: detailStub('JobDetailScreen', 'job-detail'),
    CreateTaskDialog: dialogStub,
    useTaskWorkspace: (options: Record<string, unknown>) => {
      Object.assign(mock.taskOptions, options)
      return mock.taskBinding
    },
    useJobWorkspace: (options: Record<string, unknown>) => {
      Object.assign(mock.jobOptions, options)
      return mock.jobBinding
    },
    useUserStore: () => mock.userStore,
  }
})

const Tasks = (await import('../Tasks.vue')).default
const Jobs = (await import('../Jobs.vue')).default

beforeEach(() => {
  vi.clearAllMocks()
  mock.userStore.isLoggedIn = true
  mock.route.query = { session_id: 's-1' }
})

describe('Tasks view (host wiring)', () => {
  it('把路由 session_id / parent_id 交给共享绑定层（重构时丢掉过的接线）', () => {
    mount(Tasks)
    const params = mock.taskOptions.params as () => Record<string, string>
    expect(params()).toEqual({ session_id: 's-1', parent_id: '' })

    mock.route.query = { session_id: 's-2', parent_id: 't-0' }
    expect(params()).toEqual({ session_id: 's-2', parent_id: 't-0' })
  })

  it('把绑定层 props 摊到列表上（状态 / 会话筛选真的显示出来）', () => {
    const wrapper = mount(Tasks)
    expect(wrapper.find('[data-testid="task-list-status"]').text()).toBe('pending')
    expect(wrapper.find('[data-testid="task-list-session"]').text()).toBe('s-1')
  })

  it('列表事件原样转给绑定层（宿主不再自己碰 store）', async () => {
    const wrapper = mount(Tasks)
    await wrapper.find('[data-testid="task-list-set-status"]').trigger('click')
    expect(mock.taskListHandlers['update:status']).toHaveBeenCalledWith('completed')
  })

  it('点会话标签上的 × 既清筛选也改路由', async () => {
    const wrapper = mount(Tasks)
    await wrapper.find('[data-testid="task-list-clear-session"]').trigger('click')
    expect(mock.taskStore.setSessionFilter).toHaveBeenCalledWith('')
    expect(mock.router.replace).toHaveBeenCalledWith({ path: '/tasks' })
  })

  it('打开任务时保留 session_id（深链刷新后仍是同一会话的任务）', async () => {
    const wrapper = mount(Tasks)
    await wrapper.find('[data-testid="task-list-open"]').trigger('click')
    expect(mock.router.push).toHaveBeenCalledWith({
      path: '/tasks',
      query: { session_id: 's-1', task_id: 't-1' },
    })
  })

  it('点新建先开弹窗，提交后交给绑定层创建并收起弹窗（共享弹窗不会自己关）', async () => {
    const wrapper = mount(Tasks)
    await wrapper.find('[data-testid="task-list-create"]').trigger('click')
    expect(wrapper.find('[data-testid="create-task-dialog"]').attributes('data-visible')).toBe('true')

    wrapper.findComponent({ name: 'CreateTaskDialog' }).vm.$emit('create', { name: 'N', description: 'D' })
    await Promise.resolve()
    await wrapper.vm.$nextTick()

    expect(mock.taskBinding.createTask).toHaveBeenCalledWith({ name: 'N', description: 'D' })
    expect(wrapper.find('[data-testid="create-task-dialog"]').attributes('data-visible')).toBe('false')
  })

  it('未登录时跳 /auth', async () => {
    mock.userStore.isLoggedIn = false
    mount(Tasks)
    await Promise.resolve()
    expect(mock.router.push).toHaveBeenCalledWith('/auth')
  })
})

describe('Jobs view (host wiring)', () => {
  it('把路由 session_id 交给共享绑定层', () => {
    mount(Jobs)
    const params = mock.jobOptions.params as () => Record<string, string>
    expect(params()).toEqual({ session_id: 's-1' })
  })

  it('清除会话筛选改回全量并同步路由', async () => {
    const wrapper = mount(Jobs)
    await wrapper.find('[data-testid="job-list-clear-session"]').trigger('click')
    expect(mock.jobStore.setSessionFilter).toHaveBeenCalledWith('')
    expect(mock.router.replace).toHaveBeenCalledWith({ path: '/jobs' })
  })

  it('打开 Job 时保留 session_id', async () => {
    const wrapper = mount(Jobs)
    await wrapper.find('[data-testid="job-list-open"]').trigger('click')
    expect(mock.router.push).toHaveBeenCalledWith({
      path: '/jobs',
      query: { session_id: 's-1', job_id: 'j-1' },
    })
  })
})
