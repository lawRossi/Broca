/**
 * R3.2 — Task/Job detail screens (Phase 4 review Critical#4, I11).
 *
 * Regression: `ScreenName` declared `taskDetail`/`jobDetail` but no screen
 * implemented them and no test proved "list row → detail" reachability, so the
 * VS Code `TaskListScreen`/`JobListScreen` branches were dead code.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  providePlatform,
  resetPlatformForTests,
  type Job,
  type JobDetail,
  type Task,
  type TaskDetail,
} from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import { BrocaNavigationKey, createNavigation } from '../navigation'
import TaskListScreen from './TaskListScreen.vue'
import TaskDetailScreen from './TaskDetailScreen.vue'
import JobListScreen from './JobListScreen.vue'
import JobDetailScreen from './JobDetailScreen.vue'

const task: Task = {
  task_id: 't1',
  name: 'Write report',
  description: 'Summarise phase 4',
  status: 'in_progress',
  priority: 'high',
  assignee: 'alice',
  details: 'details body',
  acceptance_criteria: ['AC one'],
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}
const taskDetail: TaskDetail = {
  task,
  comments: [{ comment_id: 'c1', author: 'bob', content: 'looks good', created_at: '2025-01-02' }],
  children: [
    {
      task_id: 't2',
      name: 'Child task',
      description: '',
      status: 'pending',
      priority: 'low',
      created_at: '2025-01-01',
      updated_at: '2025-01-01',
    },
  ],
}
const job: Job = {
  job_id: 'j1',
  name: 'Nightly',
  job_type: 'command',
  status: 'active',
  trigger_type: 'cron',
  trigger_config: { minute: '0' },
  content: 'echo hi',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}
const jobDetail: JobDetail = {
  job,
  executions: [{ execution_id: 'e1', executed_at: '2025-01-02T00:00:00Z', success: true, result: 'ok' }],
}

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => {
  resetPlatformForTests()
})

describe('TaskListScreen → TaskDetailScreen', () => {
  it('emits select + navigates to taskDetail with the task id (detail reachable from the list)', async () => {
    const navigation = createNavigation()
    const wrapper = mount(TaskListScreen, {
      props: { tasks: [task] },
      global: { provide: { [BrocaNavigationKey as symbol]: navigation } },
    })
    await wrapper.find('[data-testid="task-open"]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['t1']])
    expect(wrapper.emitted('navigate')?.[0]?.[0]).toEqual({ screen: 'taskDetail', params: { task_id: 't1' } })
    expect(navigation.current).toEqual({ screen: 'taskDetail', params: { task_id: 't1' } })
  })

  it('renders task fields, sub-tasks and comments, and emits update/comment/delete/close', async () => {
    const wrapper = mount(TaskDetailScreen, { props: { detail: taskDetail } })
    expect(wrapper.find('[data-testid="task-detail-name"]').text()).toBe('Write report')
    expect(wrapper.find('[data-testid="task-detail-assignee"]').text()).toBe('alice')
    expect(wrapper.find('[data-testid="task-detail-details"]').text()).toContain('details body')
    expect(wrapper.findAll('[data-testid="task-detail-criteria"] li')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="task-detail-child"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="task-detail-comment"]')).toHaveLength(1)

    // 状态切换与 main 一致：点击状态标签展开下拉，选中目标状态后 emit update。
    await wrapper.find('[data-testid="task-detail-status"]').trigger('click')
    const statusItem = wrapper.findAll('.ui-dropdown-item').find((item) => item.text() === '已完成')
    expect(statusItem).toBeTruthy()
    await statusItem!.trigger('click')
    expect(wrapper.emitted('update')).toEqual([['t1', { status: 'completed' }]])

    await wrapper.find('[data-testid="task-detail-comment-input"] textarea').setValue('new note')
    await wrapper.find('[data-testid="task-detail-comment-submit"]').trigger('click')
    expect(wrapper.emitted('comment')).toEqual([['t1', 'new note']])

    await wrapper.find('[data-testid="task-detail-delete"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([['t1']])

    await wrapper.find('[data-testid="task-detail-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /**
   * 回归：详情页两侧（Web `/tasks?task_id=` 与 VS Code `screen==='taskDetail'`）共用这个抽屉，
   * 之前写死 `size="50%"`：VS Code webview 面板窄时只剩一半宽度，`UiDrawer` 也没法覆盖。
   * 现在宽度必须带 `min()` 上限，交给 `UiDrawer` 的窄屏整宽规则兜底。
   */
  it('opens as a responsive overlay drawer (width capped, full width on narrow hosts)', () => {
    const wrapper = mount(TaskDetailScreen, { props: { detail: taskDetail }, attachTo: document.body })
    const panel = wrapper.find('.ui-drawer')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('style')).toContain('--ui-drawer-size: min(50%, 720px)')
    wrapper.unmount()
  })

  it('shows loading/empty states instead of a stale task', () => {
    expect(
      mount(TaskDetailScreen, { props: { detail: null, loading: true } })
        .find('[data-testid="task-detail-loading"]')
        .exists(),
    ).toBe(true)
    expect(
      mount(TaskDetailScreen, { props: { detail: null } })
        .find('[data-testid="task-detail-empty"]')
        .exists(),
    ).toBe(true)
  })
})

describe('JobListScreen → JobDetailScreen', () => {
  it('emits open + navigates to jobDetail with the job id', async () => {
    const navigation = createNavigation()
    const wrapper = mount(JobListScreen, {
      props: { jobs: [job] },
      global: { provide: { [BrocaNavigationKey as symbol]: navigation } },
    })
    await wrapper.find('[data-testid="job-open"]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['j1']])
    expect(navigation.current).toEqual({ screen: 'jobDetail', params: { job_id: 'j1' } })
  })

  it('renders executions and emits execute/pause/delete/close', async () => {
    const wrapper = mount(JobDetailScreen, { props: { detail: jobDetail } })
    expect(wrapper.find('[data-testid="job-detail-name"]').text()).toBe('Nightly')
    expect(wrapper.findAll('[data-testid="job-detail-execution"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="job-detail-trigger"]').text()).toBe('Cron: 0 * * * *')

    await wrapper.find('[data-testid="job-detail-execute"]').trigger('click')
    expect(wrapper.emitted('execute')).toEqual([['j1']])

    await wrapper.find('[data-testid="job-detail-pause"]').trigger('click')
    expect(wrapper.emitted('pause')).toEqual([['j1']])
    expect(wrapper.find('[data-testid="job-detail-resume"]').exists()).toBe(false)

    await wrapper.find('[data-testid="job-detail-delete"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([['j1']])

    await wrapper.find('[data-testid="job-detail-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('offers resume for a paused job', async () => {
    const wrapper = mount(JobDetailScreen, { props: { detail: { job: { ...job, status: 'paused' }, executions: [] } } })
    await wrapper.find('[data-testid="job-detail-resume"]').trigger('click')
    expect(wrapper.emitted('resume')).toEqual([['j1']])
  })

  it('opens as a responsive overlay drawer (width capped, full width on narrow hosts)', () => {
    const wrapper = mount(JobDetailScreen, { props: { detail: jobDetail }, attachTo: document.body })
    const panel = wrapper.find('.ui-drawer')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('style')).toContain('--ui-drawer-size: min(600px, 100%)')
    wrapper.unmount()
  })
})
