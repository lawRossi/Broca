import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import type { CrewConfigFile, CrewExecution } from '@broca/protocol'
import CrewConfigList from './CrewConfigList.vue'
import CrewDetailDrawer from './CrewDetailDrawer.vue'
import CrewExecutionCard from './CrewExecutionCard.vue'
import CrewExecutionList from './CrewExecutionList.vue'
import CrewProgressDag from './CrewProgressDag.vue'
import CrewYamlEditor from './CrewYamlEditor.vue'
import { CREW_TEMPLATES } from './crewTemplates.ts'
import {
  crewStatusMeta,
  executionDuration,
  executionProgress,
  formatDateTime,
  orchestratorLabel,
  phaseStepLabel,
  progressStatus,
  shortId,
} from './crewModel.ts'

const globalProvides = {
  [BrocaCapabilitiesKey as symbol]: { has: (_name: string) => true },
}

function execution(overrides: Partial<CrewExecution> = {}): CrewExecution {
  return {
    execution_id: 'exec-1',
    session_id: 'session-1',
    crew_name: 'Research crew',
    description: 'pipeline demo',
    orchestrator_type: 'pipeline',
    agent_count: 3,
    status: 'running',
    progress: 0.42,
    created_at: '2025-01-01T00:00:00Z',
    ...overrides,
  }
}

function configFile(overrides: Partial<CrewConfigFile> = {}): CrewConfigFile {
  return {
    filename: 'crew.yaml',
    path: '/ws/crew_configs/crew.yaml',
    name: '圆桌辩论',
    description: '多 Agent 圆桌讨论',
    orchestrator_type: 'round-table',
    agent_count: 3,
    agent_names: ['主持人', '支持方', '反对方'],
    modified_time: 1735689600,
    ...overrides,
  }
}

describe('crewModel', () => {
  it('maps execution status to label + tone and tolerates unknown values', () => {
    expect(crewStatusMeta('running')).toEqual({ label: '运行中', tone: 'primary' })
    expect(crewStatusMeta('completed').label).toBe('已完成')
    expect(crewStatusMeta('weird').tone).toBe('info')
  })

  it('maps orchestrator types to Chinese labels', () => {
    expect(orchestratorLabel('supervisor-worker')).toBe('主管-工人')
    expect(orchestratorLabel('')).toBe('-')
    expect(orchestratorLabel('custom')).toBe('custom')
  })

  it('shortens ids and formats seconds-based timestamps', () => {
    expect(shortId('abcdefghijklmnop', 12)).toBe('abcdefghijkl…')
    expect(shortId('short')).toBe('short')
    expect(formatDateTime(1735689600)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(formatDateTime('')).toBe('-')
    expect(formatDateTime(undefined)).toBe('-')
  })

  it('computes duration, progress and progress status', () => {
    expect(executionDuration({ created_at: '2025-01-01T00:00:00Z', completed_at: '2025-01-01T00:00:42Z' })).toBe('42s')
    expect(executionDuration({ created_at: '2025-01-01T00:00:00Z', completed_at: '2025-01-01T00:03:05Z' })).toBe(
      '3m 5s',
    )
    expect(executionDuration({ created_at: '2025-01-01T00:00:00Z' })).toBe('-')
    expect(executionProgress({ progress: 0.42 })).toBe(42)
    expect(
      executionProgress({
        phases: [
          { name: 'a', status: 'completed', agents: [] },
          { name: 'b', status: 'completed', agents: [] },
          { name: 'c', status: 'pending', agents: [] },
          { name: 'd', status: 'pending', agents: [] },
        ],
      }),
    ).toBe(50)
    expect(executionProgress({})).toBe(0)
    expect(progressStatus('completed')).toBe('success')
    expect(progressStatus('failed')).toBe('exception')
    expect(progressStatus('running')).toBeUndefined()
  })

  it('labels phase steps with the expected total', () => {
    expect(phaseStepLabel(0, 2, 5)).toBe('步骤 1 / 5')
    expect(phaseStepLabel(1, 2)).toBe('步骤 2 / 2')
  })
})

describe('CrewProgressDag', () => {
  it('renders overall progress, phases, agents and errors', () => {
    const wrapper = mount(CrewProgressDag, {
      props: {
        status: 'running',
        orchestratorType: 'pipeline',
        progress: 0.5,
        phasesTotal: 4,
        phases: [
          { name: 'draft', status: 'completed', agents: ['writer'] },
          { name: 'review', status: 'running', agents: ['reviewer'], error: 'timeout' },
        ],
      },
      global: { provide: globalProvides },
    })
    expect(wrapper.text()).toContain('执行状态: 运行中')
    expect(wrapper.text()).toContain('拓扑类型: 流水线')
    expect(wrapper.findAll('[data-testid="crew-phase-item"]')).toHaveLength(2)
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('50')
    expect(wrapper.find('[data-testid="crew-phase-error"]').text()).toBe('timeout')
    expect(wrapper.text()).toContain('步骤 2 / 4')
    expect(wrapper.find('[data-testid="crew-progress-empty"]').exists()).toBe(false)
  })

  it('renders the empty state without phases', () => {
    const wrapper = mount(CrewProgressDag, { props: { status: 'pending' }, global: { provide: globalProvides } })
    expect(wrapper.find('[data-testid="crew-progress-empty"]').exists()).toBe(true)
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('0')
  })
})

describe('CrewDetailDrawer', () => {
  it('renders basic fields, progress and result when open', () => {
    const wrapper = mount(CrewDetailDrawer, {
      props: {
        modelValue: true,
        execution: execution({
          phases: [{ name: 'draft', status: 'completed', agents: ['writer'] }],
          result: { answer: 42 },
          completed_at: '2025-01-01T00:00:42Z',
        }),
      },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-detail-drawer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-detail-execution-id"]').text()).toBe('exec-1')
    expect(wrapper.find('[data-testid="crew-detail-duration"]').text()).toBe('42s')
    expect(wrapper.find('[data-testid="crew-detail-result"]').text()).toContain('"answer": 42')
    expect(wrapper.text()).toContain('Research crew')
  })

  it('shows the loading state without an execution and emits close', async () => {
    const wrapper = mount(CrewDetailDrawer, {
      props: { modelValue: true, execution: null },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-detail-loading"]').exists()).toBe(true)
    await wrapper.find('[aria-label="Close drawer"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
})

describe('CrewExecutionCard', () => {
  it('renders status, metadata, progress and actions', () => {
    const wrapper = mount(CrewExecutionCard, {
      props: { execution: execution({ phases: [{ name: 'a', status: 'running', agents: [] }], phases_total: 3 }) },
      global: { provide: globalProvides },
    })
    expect(wrapper.text()).toContain('运行中')
    expect(wrapper.text()).toContain('Research crew')
    expect(wrapper.text()).toContain('流水线')
    expect(wrapper.text()).toContain('Agent: 3 个')
    expect(wrapper.text()).toContain('阶段: 1/3')
    expect(wrapper.find('[data-testid="crew-execution-abort"]').exists()).toBe(true)
  })

  it('hides abort for finished executions and stops propagation on actions', async () => {
    const wrapper = mount(CrewExecutionCard, {
      props: { execution: execution({ status: 'completed' }) },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-execution-abort"]').exists()).toBe(false)
    await wrapper.find('[data-testid="crew-execution-open-chat"]').trigger('click')
    expect(wrapper.emitted('openChat')).toHaveLength(1)
    expect(wrapper.emitted('open')).toBeUndefined()
    await wrapper.find('[data-testid="crew-execution-delete"]').trigger('click')
    expect(wrapper.emitted('delete')?.[0]).toEqual(['exec-1'])
    await wrapper.find('[data-testid="crew-execution-card"]').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual(['exec-1'])
  })
})

describe('CrewExecutionList', () => {
  it('renders filters, total and cards', async () => {
    const wrapper = mount(CrewExecutionList, {
      props: {
        executions: [execution(), execution({ execution_id: 'exec-2', status: 'completed' })],
        total: 7,
        sessionFilter: 'session-1234',
      },
      global: { provide: globalProvides },
    })
    expect(wrapper.findAll('[data-testid="crew-execution-card"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="crew-execution-total"]').text()).toContain('7')
    expect(wrapper.find('[data-testid="crew-session-tag"]').text()).toContain('session-')
    await wrapper.find('[data-testid="crew-session-tag"] button').trigger('click')
    expect(wrapper.emitted('clearSession')).toHaveLength(1)
  })

  it('prefers the loading state over the empty state', () => {
    const loading = mount(CrewExecutionList, {
      props: { executions: [], loading: true },
      global: { provide: globalProvides },
    })
    expect(loading.find('[data-testid="crew-execution-loading"]').exists()).toBe(true)
    expect(loading.find('[data-testid="crew-execution-empty"]').exists()).toBe(false)

    const empty = mount(CrewExecutionList, { props: { executions: [] }, global: { provide: globalProvides } })
    expect(empty.find('[data-testid="crew-execution-empty"]').exists()).toBe(true)
  })
})

describe('CrewConfigList', () => {
  it('renders config cards with orchestrator/parse-error tags', () => {
    const wrapper = mount(CrewConfigList, {
      props: {
        configs: [configFile(), configFile({ filename: 'broken.yaml', parse_error: 'bad yaml' })],
        workspace: '/ws',
        sessionId: 'session-1',
      },
      global: { provide: globalProvides },
    })
    expect(wrapper.findAll('[data-testid="crew-config-card"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('圆桌讨论')
    expect(wrapper.find('[data-testid="crew-config-parse-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="crew-config-workspace"]').text()).toContain('/ws')
    expect(wrapper.find('[data-testid="crew-config-open-file"]').exists()).toBe(false)
  })

  it('gates the execute button by the per-session lock and supports open-file', async () => {
    const wrapper = mount(CrewConfigList, {
      props: {
        configs: [configFile(), configFile({ filename: 'other.yaml' })],
        workspace: '/ws',
        sessionId: 'session-1',
        executingFile: 'other.yaml',
        sessionExecuting: true,
        openFileEnabled: true,
      },
      global: { provide: globalProvides },
    })
    const buttons = wrapper.findAll('[data-testid="crew-config-execute"]')
    expect(buttons[0]!.attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('[data-testid="crew-config-open-file"]')).toHaveLength(2)
    await wrapper.findAll('[data-testid="crew-config-open-file"]')[0]!.trigger('click')
    expect(wrapper.emitted('openFile')?.[0]).toEqual(['/ws/crew_configs/crew.yaml'])
    await wrapper.findAll('[data-testid="crew-config-edit"]')[0]!.trigger('click')
    expect(wrapper.emitted('edit')?.[0]?.[0]).toMatchObject({ filename: 'crew.yaml' })
  })

  it('shows the no-workspace and empty states', () => {
    const noWorkspace = mount(CrewConfigList, {
      props: { configs: [], workspace: '' },
      global: { provide: globalProvides },
    })
    expect(noWorkspace.find('[data-testid="crew-config-no-workspace"]').exists()).toBe(true)

    const empty = mount(CrewConfigList, {
      props: { configs: [], workspace: '/ws' },
      global: { provide: globalProvides },
    })
    expect(empty.find('[data-testid="crew-config-empty"]').exists()).toBe(true)
  })
})

describe('CrewYamlEditor', () => {
  const baseProps = { modelValue: true, yaml: 'name: demo\nagents: []' }

  it('renders the editor with line count and propagates edits', async () => {
    const wrapper = mount(CrewYamlEditor, { props: baseProps, global: { provide: globalProvides } })
    const input = wrapper.find('[data-testid="crew-yaml-input"]')
    expect((input.element as HTMLTextAreaElement).value).toBe(baseProps.yaml)
    expect(wrapper.text()).toContain('YAML 配置 (2 行)')
    await input.setValue('name: changed')
    expect(wrapper.emitted('update:yaml')?.[0]).toEqual(['name: changed'])
  })

  it('applies preset templates verbatim', async () => {
    const wrapper = mount(CrewYamlEditor, { props: baseProps, global: { provide: globalProvides } })
    await wrapper.find('[data-testid="crew-yaml-template-debate"]').trigger('click')
    expect(wrapper.emitted('update:yaml')?.[0]).toEqual([CREW_TEMPLATES[0]!.yaml])
  })

  it('emits save with a filename for new configs and validates the name', async () => {
    const wrapper = mount(CrewYamlEditor, { props: baseProps, global: { provide: globalProvides } })
    await wrapper.find('[data-testid="crew-yaml-save"]').trigger('click')
    const input = wrapper.find('[data-testid="crew-yaml-filename-input"] input')
    expect(input.exists()).toBe(true)
    await input.setValue('bad.txt')
    await wrapper.find('[data-testid="crew-yaml-filename-confirm"]').trigger('click')
    expect(wrapper.emitted('save')).toBeUndefined()
    await input.setValue('my-crew.yaml')
    await wrapper.find('[data-testid="crew-yaml-filename-confirm"]').trigger('click')
    expect(wrapper.emitted('save')?.[0]).toEqual([{ content: baseProps.yaml, filename: 'my-crew.yaml' }])
  })

  it('writes back in place when editing an existing file', async () => {
    const wrapper = mount(CrewYamlEditor, {
      props: { ...baseProps, filename: 'crew.yaml' },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-yaml-filename"]').text()).toBe('crew.yaml')
    await wrapper.find('[data-testid="crew-yaml-save"]').trigger('click')
    expect(wrapper.emitted('save')?.[0]).toEqual([{ content: baseProps.yaml }])
  })

  it('renders validation errors and emits validate/submit intents', async () => {
    const wrapper = mount(CrewYamlEditor, {
      props: { ...baseProps, errors: ['line 3: bad'], sessionId: 's-1' },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-yaml-errors"]').text()).toContain('line 3: bad')
    await wrapper.find('[data-testid="crew-yaml-validate"]').trigger('click')
    expect(wrapper.emitted('validate')).toHaveLength(1)
    await wrapper.find('[data-testid="crew-yaml-submit"]').trigger('click')
    expect(wrapper.emitted('submit')?.[0]).toEqual([{ content: baseProps.yaml, sessionId: 's-1' }])
    expect(wrapper.find('[data-testid="crew-yaml-fixed-session"]').exists()).toBe(true)
  })

  it('blocks submit without a target session and shows a notice', async () => {
    const wrapper = mount(CrewYamlEditor, {
      props: { ...baseProps, sessionOptions: [{ value: 's-9', label: 'demo' }] },
      global: { provide: globalProvides },
    })
    expect(wrapper.find('[data-testid="crew-yaml-session-select"]').exists()).toBe(true)
    await wrapper.find('[data-testid="crew-yaml-submit"]').trigger('click')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.find('[data-testid="crew-yaml-notice"]').text()).toContain('请先选择一个会话')
  })

  it('loads existing configs from the side panel and closes via cancel', async () => {
    const wrapper = mount(CrewYamlEditor, {
      props: { ...baseProps, configFiles: [configFile()] },
      global: { provide: globalProvides },
    })
    await wrapper.find('[data-testid="crew-yaml-configs"]').trigger('click')
    await wrapper.find('[data-testid="crew-yaml-load-config"]').trigger('click')
    expect(wrapper.emitted('loadConfig')?.[0]).toEqual(['crew.yaml'])
    await wrapper.find('[data-testid="crew-yaml-cancel"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
})
