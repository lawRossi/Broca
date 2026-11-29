/**
 * 定时任务 / 任务管理列表与新建任务弹窗的共享行为回归测试。
 *
 * 对齐 `main` 分支 web 版后引入的新交互：筛选条、分页、批量选择条、
 * 卡片内快捷操作（执行/暂停/恢复/删除、状态切换）、新建任务弹窗校验。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { providePlatform, resetPlatformForTests, type Job, type Task } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import JobListScreen from './JobListScreen.vue'
import TaskListScreen from './TaskListScreen.vue'
import CreateTaskDialog from '../components/task/CreateTaskDialog.vue'
import { formatTrigger, jobStatusMeta, taskStatusMeta } from './format.ts'

const job: Job = {
  job_id: 'j1',
  name: 'Nightly',
  job_type: 'command',
  status: 'active',
  trigger_type: 'cron',
  trigger_config: { minute: '0', hour: '3' },
  content: 'echo hi',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  next_run_time: '2025-01-02T03:00:00Z',
}
const pausedJob: Job = { ...job, job_id: 'j2', name: 'Paused job', status: 'paused' }
const task: Task = {
  task_id: 't1',
  name: 'Write report',
  description: 'Summarise phase 4',
  status: 'pending',
  priority: 'high',
  assignee: 'alice',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
}

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => {
  resetPlatformForTests()
})

describe('format helpers', () => {
  it('renders cron / interval / date triggers like main', () => {
    expect(formatTrigger('cron', { minute: '0', hour: '3' })).toBe('Cron: 0 3 * * *')
    expect(formatTrigger('interval', { days: 1, hours: 2 })).toBe('间隔: 1天2小时')
    expect(formatTrigger('date', { run_date: '2025-01-01T08:00:00' })).toBe('时间: 2025-01-01T08:00:00')
    expect(formatTrigger('unknown', {})).toBe('未知触发器')
  })

  it('maps job / task status labels and tones', () => {
    expect(jobStatusMeta('active')).toEqual({ label: '活跃', tone: 'success' })
    expect(jobStatusMeta('paused').label).toBe('暂停')
    expect(taskStatusMeta('in_progress')).toEqual({ label: '进行中', tone: 'primary' })
  })
})

describe('JobListScreen', () => {
  it('renders the main-aligned header, card meta and per-card actions', async () => {
    const wrapper = mount(JobListScreen, { props: { jobs: [job, pausedJob], total: 2 } })
    expect(wrapper.find('h1').text()).toBe('定时任务管理')
    expect(wrapper.text()).toContain('共 2 个任务')
    expect(wrapper.text()).toContain('Cron: 0 3 * * *')
    expect(wrapper.findAll('[data-testid="job-card"]')).toHaveLength(2)
    // 暂停中的任务不能立即执行，但可以恢复。
    expect(wrapper.find('[data-testid="job-execute-j2"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="job-resume-j2"]').trigger('click')
    expect(wrapper.emitted('resume')).toEqual([['j2']])
    await wrapper.find('[data-testid="job-pause-j1"]').trigger('click')
    expect(wrapper.emitted('pause')).toEqual([['j1']])
    await wrapper.find('[data-testid="job-delete-j1"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([['j1']])
  })

  it('opens the detail drawer from the card / name button (not via selection)', async () => {
    const wrapper = mount(JobListScreen, { props: { jobs: [job] } })
    await wrapper.find('[data-testid="job-open"]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['j1']])
    // 打开详情不是「勾选」，复选框状态不能被连带修改
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('supports row selection, the bulk bar and the select-all toggle', async () => {
    const wrapper = mount(JobListScreen, { props: { jobs: [job, pausedJob], total: 2 } })
    expect(wrapper.find('[data-testid="job-bulk-bar"]').exists()).toBe(false)
    await wrapper.find('[data-testid="job-select-j1"] input').setValue(true)
    expect(wrapper.emitted('select')).toEqual([['j1']])

    await wrapper.setProps({ selected: ['j1'] })
    expect(wrapper.find('[data-testid="job-bulk-bar"]').text()).toContain('已选 1')
    await wrapper.find('[data-testid="job-bulk-bar"] input').setValue(true)
    expect(wrapper.emitted('selectAll')).toHaveLength(1)

    await wrapper.setProps({ selected: ['j1', 'j2'] })
    await wrapper.find('[data-testid="job-bulk-bar"] input').setValue(false)
    expect(wrapper.emitted('deselectAll')).toHaveLength(1)
  })

  it('emits search / filter / pagination / session-tag intents', async () => {
    const wrapper = mount(JobListScreen, {
      props: { jobs: [job], total: 80, currentPage: 2, pageSize: 20, sessionFilter: 'session_abcdefgh' },
    })
    await wrapper.find('[data-testid="job-search"] input').setValue('nightly')
    await wrapper.find('[data-testid="job-search"] input').trigger('keydown.enter')
    expect(wrapper.emitted('update:keyword')).toEqual([['nightly']])

    await wrapper.findAllComponents({ name: 'UiSelect' })[0]!.vm.$emit('update:modelValue', 'paused')
    expect(wrapper.emitted('update:status')).toEqual([['paused']])
    await wrapper.findAllComponents({ name: 'UiSelect' })[1]!.vm.$emit('update:modelValue', 'reminder')
    expect(wrapper.emitted('update:jobType')).toEqual([['reminder']])

    await wrapper.find('[aria-label="下一页"]').trigger('click')
    expect(wrapper.emitted('update:currentPage')).toEqual([[3]])

    await wrapper.find('[data-testid="job-session-filter"] button').trigger('click')
    expect(wrapper.emitted('clearSession')).toHaveLength(1)
  })

  it('shows loading and empty states', () => {
    expect(
      mount(JobListScreen, { props: { jobs: [], loading: true } })
        .find('[data-testid="job-list-loading"]')
        .exists(),
    ).toBe(true)
    const empty = mount(JobListScreen, { props: { jobs: [] } })
    expect(empty.find('[data-testid="job-list-empty"]').text()).toContain('暂无定时任务')
    expect(empty.find('[data-testid="job-list-empty"]').text()).toContain('可通过Agent的cron工具创建')
  })
})

describe('TaskListScreen', () => {
  it('renders status / priority tags, the urgent badge and relative time', () => {
    const wrapper = mount(TaskListScreen, { props: { tasks: [task], total: 1 } })
    expect(wrapper.find('h1').text()).toBe('任务管理')
    expect(wrapper.text()).toContain('待处理')
    expect(wrapper.text()).toContain('高')
    expect(wrapper.text()).toContain('紧急')
    expect(wrapper.text()).toContain('alice')
    expect(wrapper.find('[data-testid="task-card"]').exists()).toBe(true)
  })

  it('opens the detail drawer and exposes edit / delete / status actions', async () => {
    const wrapper = mount(TaskListScreen, { props: { tasks: [task] } })
    await wrapper.find('[data-testid="task-open"]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['t1']])

    await wrapper.find('[data-testid="task-edit-t1"]').trigger('click')
    expect(wrapper.emitted('edit')).toEqual([['t1']])
    await wrapper.find('[data-testid="task-delete-t1"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([['t1']])

    // 状态切换到「已完成」
    const dropdown = wrapper.findAll('.ui-dropdown__trigger')[0]!
    await dropdown.trigger('click')
    const item = wrapper.findAll('.ui-dropdown-item').find((node) => node.text() === '已完成')!
    await item.trigger('click')
    expect(wrapper.emitted('updateStatus')).toEqual([[{ taskId: 't1', status: 'completed' }]])
  })

  it('emits create from the header and the empty state', async () => {
    const wrapper = mount(TaskListScreen, { props: { tasks: [task] } })
    await wrapper.find('[data-testid="task-create"]').trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)

    const empty = mount(TaskListScreen, { props: { tasks: [] } })
    expect(empty.find('[data-testid="task-list-empty"]').text()).toContain('暂无任务')
    await empty.find('.broca-tasks__empty-action').trigger('click')
    expect(empty.emitted('create')).toHaveLength(1)
  })
})

describe('CreateTaskDialog', () => {
  it('validates both fields and emits the trimmed payload', async () => {
    const wrapper = mount(CreateTaskDialog, { props: { visible: true } })
    await wrapper.find('[data-testid="create-task-submit"]').trigger('click')
    expect(wrapper.text()).toContain('任务名称不能为空')

    await wrapper.find('[data-testid="create-task-name"] input').setValue('  New task  ')
    await wrapper.find('[data-testid="create-task-description"] textarea').setValue(' do it ')
    await wrapper.find('[data-testid="create-task-submit"]').trigger('click')
    expect(wrapper.emitted('create')).toEqual([[{ name: 'New task', description: 'do it' }]])
  })

  it('resets the form when reopened', async () => {
    const wrapper = mount(CreateTaskDialog, { props: { visible: false } })
    await wrapper.setProps({ visible: true })
    await wrapper.find('[data-testid="create-task-name"] input').setValue('draft')
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    expect((wrapper.find('[data-testid="create-task-name"] input').element as HTMLInputElement).value).toBe('')
  })
})
