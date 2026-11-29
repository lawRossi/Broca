// 编排屏幕绑定层（`useCrewWorkspace`）——三处宿主共用的唯一副作用编排点。
// 覆盖：mount 拉取 + 订阅、执行锁、配置执行、另存为写回、会话切换、卸载清理。
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { CrewConfigFile, CrewExecution } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import { useCrewWorkspace, resolveSessionWorkspace } from './useCrewWorkspace.ts'

function execution(overrides: Partial<CrewExecution> = {}): CrewExecution {
  return {
    execution_id: 'e-1',
    session_id: 's-1',
    crew_name: 'demo',
    description: '',
    orchestrator_type: 'pipeline',
    agent_count: 1,
    status: 'running',
    created_at: '2025-01-01',
    ...overrides,
  }
}

function configFile(overrides: Partial<CrewConfigFile> = {}): CrewConfigFile {
  return {
    filename: 'crew.yaml',
    path: '/ws/crew_configs/crew.yaml',
    name: 'demo',
    description: '',
    orchestrator_type: 'pipeline',
    agent_count: 1,
    agent_names: [],
    modified_time: 1735689600,
    ...overrides,
  }
}

type Ops = Record<string, (payload?: unknown) => unknown>

function mountHost(options: {
  sessionId?: string
  ops?: Ops
  onOpenChat?: (item: CrewExecution) => void
  openFile?: (path: string) => void
}) {
  const platform = createTestPlatform()
  providePlatform(platform)
  const calls: Array<{ op: string; payload: unknown }> = []
  const ops: Ops = {
    list: () => ({ executions: [execution()], total: 1 }),
    listConfigs: () => ({ configs: [configFile()] }),
    getSessions: () => ({ sessions: [{ session_id: 's-1', description: 'Research', workspace: '/ws' }], total: 1 }),
    getSession: () => ({ session_id: 's-1', description: 'Research', workspace: '/ws' }),
    ...options.ops,
  }
  vi.spyOn(platform.apiClient, 'call').mockImplementation((async (op: string, payload?: unknown) => {
    calls.push({ op, payload })
    const handler = ops[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)

  let binding!: ReturnType<typeof useCrewWorkspace>
  const sessionId = ref(options.sessionId ?? 's-1')
  const Host = defineComponent({
    setup() {
      binding = useCrewWorkspace({
        sessionId,
        platform,
        onOpenChat: options.onOpenChat,
        openFile: options.openFile,
      })
      return () => h('div')
    },
  })
  const wrapper = mount(Host)
  return { wrapper, binding, calls, platform, sessionId }
}

describe('resolveSessionWorkspace', () => {
  it('prefers the locally known workspace and falls back to the API', async () => {
    const fetchRemote = vi.fn(async () => '/remote')
    expect(await resolveSessionWorkspace('s-1', { findLocal: () => '/local', fetchRemote })).toBe('/local')
    expect(fetchRemote).not.toHaveBeenCalled()
    expect(await resolveSessionWorkspace('s-2', { findLocal: () => undefined, fetchRemote })).toBe('/remote')
    expect(await resolveSessionWorkspace('', { findLocal: () => undefined, fetchRemote })).toBe('')
  })

  it('swallows API failures into an empty workspace', async () => {
    expect(
      await resolveSessionWorkspace('s-3', {
        findLocal: () => undefined,
        fetchRemote: async () => {
          throw new Error('boom')
        },
      }),
    ).toBe('')
  })
})

describe('useCrewWorkspace', () => {
  it('loads executions, resolves the workspace and binds the crew subscription', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({})
    await flushPromises()
    expect(calls.some((call) => call.op === 'list')).toBe(true)
    expect(binding.props.sessionId).toBe('s-1')
    expect(binding.props.workspace).toBe('/ws')
    expect(binding.props.configFiles).toHaveLength(1)
    expect(binding.props.executions).toHaveLength(1)
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('derives the per-session execute lock from running executions', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({})
    await flushPromises()
    expect(binding.props.sessionExecuting).toBe(true)

    await binding.handlers.executeConfig(configFile())
    expect(calls.some((call) => call.op === 'submit')).toBe(false)
    expect(binding.props.executingFile).toBe('')
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('submits a config by path when the session is idle', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({
      ops: {
        list: () => ({ executions: [execution({ status: 'completed' })], total: 1 }),
        submit: () => ({ execution_id: 'e-2' }),
      },
    })
    await flushPromises()
    await binding.handlers.executeConfig(configFile())
    await flushPromises()
    const submit = calls.find((call) => call.op === 'submit')
    expect(submit?.payload).toMatchObject({ yaml_path: '/ws/crew_configs/crew.yaml', session_id: 's-1' })
    expect(binding.props.executingFile).toBe('')
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('drives filters, detail drawer and chat hand-off', async () => {
    setActivePinia(createPinia())
    const opened: CrewExecution[] = []
    const { binding, calls, wrapper } = mountHost({ onOpenChat: (item) => opened.push(item) })
    await flushPromises()

    binding.handlers['update:statusFilter']('failed')
    await flushPromises()
    expect(calls.filter((call) => call.op === 'list').at(-1)?.payload).toMatchObject({ status: 'failed' })

    binding.handlers.clearSession()
    await flushPromises()
    expect(binding.props.sessionId).toBe('s-1')

    binding.handlers.openChat(execution())
    expect(opened).toHaveLength(1)

    binding.handlers.openConfigFile('/ws/crew_configs/crew.yaml')
    expect(binding.props.openFileEnabled).toBe(false)
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('saves in place and as a new file, and forwards validate/submit intents', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({
      ops: {
        getConfigDetail: () => ({
          filename: 'crew.yaml',
          path: '/ws/crew_configs/crew.yaml',
          content: 'name: demo',
          summary: {},
          modified_time: 0,
        }),
        saveConfig: () => configFile(),
        validate: () => ({ valid: true, errors: [], error_count: 0 }),
        submit: () => ({ execution_id: 'e-3' }),
      },
    })
    await flushPromises()

    await binding.handlers.editConfig(configFile())
    await flushPromises()
    expect(binding.props.yamlVisible).toBe(true)
    expect(binding.props.yamlContent).toBe('name: demo')
    expect(binding.props.yamlFilename).toBe('crew.yaml')

    binding.handlers['update:yaml']('name: changed')
    expect(binding.props.yamlContent).toBe('name: changed')

    binding.handlers.save({ content: 'name: changed', filename: 'new.yaml' })
    await flushPromises()
    const saved = calls.find((call) => call.op === 'saveConfig')
    expect(saved?.payload).toMatchObject({ filename: 'new.yaml', workspace: '/ws', content: 'name: changed' })

    binding.handlers.validate()
    await flushPromises()
    expect(calls.some((call) => call.op === 'validate')).toBe(true)

    binding.handlers.submit({ content: 'name: changed', sessionId: 's-1' })
    await flushPromises()
    expect(calls.find((call) => call.op === 'submit')?.payload).toMatchObject({
      yaml_content: 'name: changed',
      session_id: 's-1',
    })

    binding.handlers.closeEditor()
    expect(binding.props.yamlVisible).toBe(false)
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('switches the target session and refreshes the matching tab', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({
      ops: {
        getSession: (payload?: unknown) => {
          const id = (payload as { session_id?: string } | undefined)?.session_id ?? ''
          return { session_id: id, description: id, workspace: id === 's-1' ? '/ws' : '/ws2' }
        },
        listConfigs: () => ({ configs: [] }),
      },
    })
    await flushPromises()

    binding.handlers.refresh('configs')
    await flushPromises()
    expect(calls.filter((call) => call.op === 'listConfigs').at(-1)?.payload).toMatchObject({ workspace: '/ws' })

    binding.handlers['update:sessionId']('s-2')
    await flushPromises()
    expect(binding.props.sessionId).toBe('s-2')
    expect(binding.props.workspace).toBe('/ws2')

    binding.handlers.openEditor()
    expect(binding.props.yamlVisible).toBe(true)
    binding.handlers.closeDetail()
    expect(binding.props.detailVisible).toBe(false)
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('exposes openFileEnabled and routes openConfigFile to the host', async () => {
    setActivePinia(createPinia())
    const opened: string[] = []
    const { binding, wrapper } = mountHost({ openFile: (path) => opened.push(path) })
    await flushPromises()
    expect(binding.props.openFileEnabled).toBe(true)
    binding.handlers.openConfigFile('/ws/crew_configs/crew.yaml')
    expect(opened).toEqual(['/ws/crew_configs/crew.yaml'])
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('covers detail, abort/delete, load-config and the no-session flow', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({
      ops: {
        getDetail: () => execution(),
        abort: () => ({ execution_id: 'e-1' }),
        delete: () => ({ execution_id: 'e-1' }),
        getConfigDetail: () => ({
          filename: 'crew.yaml',
          path: '/ws/crew_configs/crew.yaml',
          content: 'name: demo',
          summary: {},
          modified_time: 0,
        }),
      },
    })
    await flushPromises()

    await binding.handlers.open('e-1')
    await flushPromises()
    expect(binding.props.detailVisible).toBe(true)
    expect(binding.props.detail).toMatchObject({ execution_id: 'e-1' })
    expect(binding.props.selectedExecutionId).toBe('e-1')

    binding.handlers.abort('e-1')
    await flushPromises()
    expect(calls.some((call) => call.op === 'abort')).toBe(true)

    binding.handlers.delete('e-1')
    await flushPromises()
    expect(calls.some((call) => call.op === 'delete')).toBe(true)
    expect(binding.props.detailVisible).toBe(false)

    await binding.handlers.loadConfig('crew.yaml')
    await flushPromises()
    expect(binding.props.yamlVisible).toBe(true)

    binding.handlers.refresh('executions')
    await flushPromises()
    expect(calls.filter((call) => call.op === 'list').length).toBeGreaterThan(1)
    wrapper.unmount()
    resetPlatformForTests()
  })

  it('falls back to the session list when the host has no session yet', async () => {
    setActivePinia(createPinia())
    const { binding, calls, wrapper } = mountHost({
      sessionId: '',
      ops: {
        getSessions: () => ({ sessions: [{ session_id: 's-1', description: 'Research', workspace: '/ws' }], total: 1 }),
      },
    })
    await flushPromises()
    expect(calls.some((call) => call.op === 'getSessions')).toBe(true)
    expect(binding.props.sessionId).toBe('')
    expect(binding.props.workspace).toBe('')
    expect(binding.props.sessionOptions).toEqual([{ value: 's-1', label: 'Research' }])
    wrapper.unmount()
    resetPlatformForTests()
  })
})
