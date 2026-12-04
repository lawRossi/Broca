import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { Agent, ApiClient } from '@broca/protocol'
import AgentSidebar from './AgentSidebar.vue'
import AgentConfigDialog from './AgentConfigDialog.vue'

const agents: Agent[] = [
  { agent_id: 'a1', config_id: 'c1', session_id: 's-1', name: 'Alice', status: 'busy', created_at: '2025-01-01' },
]

interface SelectOption {
  id: string
  name: string
}

/** Mock client mirroring the config panel protocol ops (agent config + LLM + tools/skills). */
function api(
  name = 'Alice',
  options: { providers?: SelectOption[]; modelsByProvider?: Record<string, unknown> } = {},
): ApiClient {
  const providers = options.providers ?? [{ id: 'p1', name: 'Provider 1' }]
  const modelsByProvider: Record<string, unknown> = { p1: [{ id: 'm1', name: 'Model 1' }], ...options.modelsByProvider }
  return {
    call: vi.fn().mockImplementation(async (op: string, payload?: { provider?: string }) => {
      if (op === 'getAgentConfig') {
        return {
          config_id: 'c1',
          agent_name: name,
          agent_role: 'researcher',
          created_at: '',
          updated_at: '',
          config_content: { name, role: 'researcher', tools: ['bash', 'read_file'], skills: ['review'], provider: '' },
        }
      }
      if (op === 'getLLMProviders') return providers
      if (op === 'getLLMModels') {
        const provider = payload?.provider ?? ''
        // 按 provider 返回不同模型列表（也允许注入可控 Promise 验证过期响应）。
        return modelsByProvider[provider] ?? [{ id: 'm1', name: 'Model 1' }]
      }
      if (op === 'getAvailableTools') return { tools: ['bash', 'read_file'] }
      if (op === 'getAvailableSkills') return { skills: ['review', 'plan'] }
      return {}
    }),
  } as unknown as ApiClient
}

/** 通过真实 UiSelect 下拉选项切换，覆盖 `@update:model-value` → `onProviderChange` 链路。 */
async function chooseSelectOption(wrapper: VueWrapper, testId: string, label: string): Promise<void> {
  const select = wrapper.get(`[data-testid="${testId}"]`)
  await select.get('.ui-select__values').trigger('click')
  const option = select.findAll('.ui-select__option').find((item) => item.text() === label)
  expect(option, `未找到 ${testId} 的选项 ${label}`).toBeDefined()
  await option!.trigger('click')
}

function modelInput(wrapper: VueWrapper): string {
  return (wrapper.get('[data-testid="config-model"] input').element as HTMLInputElement).value
}

describe('shared AgentSidebar configuration entry (4.3d)', () => {
  it('opens config on card click and shows status icon', async () => {
    const wrapper = mount(AgentSidebar, { props: { agents } })
    expect(wrapper.find('[data-testid="agent-card-a1"]').exists()).toBe(true)
    expect(wrapper.find('[data-status="busy"]').exists()).toBe(true)
    // Click the agent card → emits configure (same as main branch: card click opens dialog)
    await wrapper.find('[data-testid="agent-card-a1"]').trigger('click')
    expect(wrapper.emitted('configure')?.[0]?.[0]).toMatchObject({ agent_id: 'a1' })
  })

  it('shows stop button for running agents', () => {
    const wrapper = mount(AgentSidebar, { props: { agents } })
    expect(wrapper.find('[data-testid="agent-stop-btn"]').exists()).toBe(true)
  })
})

describe('shared AgentConfigDialog (aligned with main branch rich form)', () => {
  const base = { visible: true, sessionId: 's-1', agentId: 'a1', agentName: 'Alice' }

  it('自取配置（agent config + LLM + tools/skills）并 emit 完整 config_content', async () => {
    const client = api('Alice')
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })

    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )
    expect(client.call).toHaveBeenCalledWith('getAgentConfig', { session_id: 's-1', agent_id: 'a1' })
    expect(client.call).toHaveBeenCalledWith('getLLMProviders', undefined)
    // 未传 workspace 的宿主：明确发 `{ workspace: undefined }`（而不是把空串挂上 URL）。
    expect(client.call).toHaveBeenCalledWith('getAvailableTools', { workspace: undefined })
    expect(client.call).toHaveBeenCalledWith('getAvailableSkills', { workspace: undefined })

    await wrapper.find('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as {
      sessionId: string
      agentId: string
      config: Record<string, unknown>
    }
    expect(saved.sessionId).toBe('s-1')
    expect(saved.agentId).toBe('a1')
    expect(saved.config.name).toBe('Alice')
    expect(saved.config.tools).toContain('bash')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /**
   * 回归：workspace 必须随 getAvailableTools / getAvailableSkills 一起下发。
   *
   * 后端 `/tools` 只有带 workspace 才扫描 `{workspace}/.broca/tools.py`，`/skills` 才并入
   * `{workspace}/skills` 与 `{workspace}/.agents/skills`。收口到共享弹窗时这段被漏掉，
   * 结果是 workspace 级自定义工具/skill 在列表里根本不存在 → 选不到、删了加不回来、
   * 「全选」也漏掉它们。
   */
  it('把 workspace 透传给 tools/skills 接口，让自定义工具与 skill 进入选项', async () => {
    const client = {
      call: vi.fn().mockImplementation(async (op: string) => {
        if (op === 'getAgentConfig') {
          return { config_content: { name: 'Alice', role: '', tools: [], skills: [], provider: '' } }
        }
        if (op === 'getLLMProviders') return []
        if (op === 'getAvailableTools') return { tools: ['bash', 'my_custom_tool'] }
        if (op === 'getAvailableSkills') return { skills: ['review', 'workspace-skill'] }
        return {}
      }),
    } as unknown as ApiClient
    const wrapper = mount(AgentConfigDialog, {
      props: { ...base, workspace: ' /ws/project ', apiClient: client },
    })

    await vi.waitFor(() => expect(client.call).toHaveBeenCalledWith('getAvailableTools', { workspace: '/ws/project' }))
    expect(client.call).toHaveBeenCalledWith('getAvailableSkills', { workspace: '/ws/project' })

    // 「全选」把 workspace 级条目一起选上 —— 断言列表本身完整，而不只是调用参数。
    await vi.waitFor(() => expect(wrapper.find('[data-testid="config-tools"]').exists()).toBe(true))
    const [toolsAll, skillsAll] = wrapper.findAll('.broca-agent-config__links')
    await toolsAll!.find('button').trigger('click')
    await skillsAll!.find('button').trigger('click')
    await wrapper.find('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.tools).toContain('my_custom_tool')
    // skills 全选 == 后端哨兵值 'all'（保持「跟随全部技能」语义）
    expect(saved.config.skills).toBe('all')
  })

  it('最大并行工具数为紧凑数字输入（对齐 VS Code 原实现）', async () => {
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: api('Alice') } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    // main 分支原实现是一个 80px 的裸 number input：无 +/− 步进按钮
    expect(wrapper.find('[data-testid="config-max-parallel"] .ui-input-number__step').exists()).toBe(false)
    const field = wrapper.find('[data-testid="config-max-parallel"]')
    const input = field.find('input').element as HTMLInputElement
    expect(input.placeholder).toBe('全局')
    expect((field.element as HTMLElement).getAttribute('style')).toContain('80px')
  })

  it("skills 为 'all' 时展开为全部技能标签展示，保存时仍写回 'all'", async () => {
    const client = api('Alice')
    ;(client.call as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (op: string) => {
      if (op === 'getAgentConfig') {
        return {
          config_id: 'c1',
          agent_name: 'Alice',
          agent_role: 'researcher',
          created_at: '',
          updated_at: '',
          config_content: { name: 'Alice', role: 'researcher', tools: [], skills: 'all', provider: '' },
        }
      }
      if (op === 'getLLMProviders') return []
      if (op === 'getLLMModels') return []
      if (op === 'getAvailableTools') return { tools: [] }
      if (op === 'getAvailableSkills') return { skills: ['review', 'plan'] }
      return {}
    })
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    // 已选技能以 tag 逐个展示（看得出选了哪些），而不是只显示一个 "all"
    const tagText = wrapper
      .findAll('[data-testid="config-skills"] .ui-select__tag')
      .map((tag) => tag.text())
      .join(' ')
    expect(tagText).toContain('review')
    expect(tagText).toContain('plan')

    await wrapper.find('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.skills).toBe('all')
  })

  it('不再展示 Workspace 字段，但保存时原样保留配置里的 workspace', async () => {
    const client = api('Alice')
    ;(client.call as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (op: string) => {
      if (op === 'getAgentConfig') {
        return {
          config_id: 'c1',
          agent_name: 'Alice',
          agent_role: 'researcher',
          created_at: '',
          updated_at: '',
          config_content: {
            name: 'Alice',
            role: 'researcher',
            tools: [],
            skills: '',
            provider: '',
            workspace: '/tmp/ws',
          },
        }
      }
      if (op === 'getLLMProviders') return []
      if (op === 'getLLMModels') return []
      if (op === 'getAvailableTools') return { tools: [] }
      if (op === 'getAvailableSkills') return { skills: [] }
      return {}
    })
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    expect(wrapper.text()).not.toContain('Workspace')

    await wrapper.find('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.workspace).toBe('/tmp/ws')
  })

  it('Name / Role / Environment 为只读展示（不可编辑）', async () => {
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: api('Alice') } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )
    for (const id of ['config-name', 'config-role', 'config-environment']) {
      const field = wrapper.find(`[data-testid="${id}"]`)
      expect(field.exists()).toBe(true)
      expect(field.get('input, textarea').attributes('readonly')).toBeDefined()
      expect(field.classes()).toContain('ui-input--readonly')
    }
    // 只读不影响保存时取值
    await wrapper.find('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.name).toBe('Alice')
    expect(saved.config.role).toBe('researcher')
  })

  it('空 name 时拒绝保存并给出提示', async () => {
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: api('') } })
    await vi.waitFor(() => expect(wrapper.find('.broca-agent-config__loading').exists()).toBe(false))
    await wrapper.find('[data-testid="config-save"]').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.emitted('save')).toBeUndefined()
  })

  it('saveHandler 成功时等请求落定再关闭弹窗', async () => {
    let resolveSave!: (ok: boolean) => void
    const saveHandler = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve
        }),
    )
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: api('Alice'), saveHandler } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    await wrapper.get('[data-testid="config-save"]').trigger('click')
    expect(saveHandler).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's-1', agentId: 'a1' }))
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.get('[data-testid="config-save"]').attributes('disabled')).toBeDefined()

    resolveSave(true)
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('saveHandler 失败时保持弹窗打开并显示错误（VS Code 点保存无反应回归）', async () => {
    const saveHandler = vi.fn(async () => false)
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: api('Alice'), saveHandler } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    await wrapper.get('[data-testid="config-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.find('[role="alert"]').text()).toContain('保存配置失败')
  })

  it('选择只有一个模型的 provider 后自动回填 model', async () => {
    const client = api('Alice', {
      providers: [{ id: 'p-single', name: 'Single Provider' }],
      modelsByProvider: { 'p-single': [{ id: 'only-model', name: 'only-model' }] },
    })
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    await chooseSelectOption(wrapper, 'config-provider', 'Single Provider')

    await vi.waitFor(() => expect(modelInput(wrapper)).toBe('only-model'))
    await wrapper.get('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.model).toBe('only-model')
  })

  it('provider 有多个模型时不清空/不误选 model', async () => {
    const client = api('Alice', {
      providers: [
        { id: 'p-single', name: 'Single Provider' },
        { id: 'p-multi', name: 'Multi Provider' },
      ],
      modelsByProvider: {
        'p-single': [{ id: 'only-model', name: 'only-model' }],
        'p-multi': [
          { id: 'multi-a', name: 'Multi A' },
          { id: 'multi-b', name: 'Multi B' },
        ],
      },
    })
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    await chooseSelectOption(wrapper, 'config-provider', 'Single Provider')
    await vi.waitFor(() => expect(modelInput(wrapper)).toBe('only-model'))

    await chooseSelectOption(wrapper, 'config-provider', 'Multi Provider')
    // 展开 model 下拉等待多个模型响应渲染，避免只等请求发出就断言。
    await wrapper.get('[data-testid="config-model"] input').trigger('focus')
    await vi.waitFor(() => expect(wrapper.findAll('[data-testid="config-model"] .ui-select__option')).toHaveLength(2))
    expect(modelInput(wrapper)).toBe('')

    await wrapper.get('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.model).toBeUndefined()
    expect(saved.config.model).not.toBe('only-model')
  })

  it('切换 provider 后过期模型响应被丢弃', async () => {
    let resolveOldResponse!: (value: unknown) => void
    const slowResponse = new Promise<unknown>((resolve) => {
      resolveOldResponse = resolve
    })
    const client = api('Alice', {
      providers: [
        { id: 'p-slow', name: 'Slow Provider' },
        { id: 'p-new', name: 'New Provider' },
      ],
      modelsByProvider: {
        'p-slow': slowResponse,
        'p-new': [{ id: 'new-model', name: 'new-model' }],
      },
    })
    const wrapper = mount(AgentConfigDialog, { props: { ...base, apiClient: client } })
    await vi.waitFor(() =>
      expect((wrapper.find('[data-testid="config-name"] input').element as HTMLInputElement).value).toBe('Alice'),
    )

    await chooseSelectOption(wrapper, 'config-provider', 'Slow Provider')
    await vi.waitFor(() => expect(client.call).toHaveBeenCalledWith('getLLMModels', { provider: 'p-slow' }))
    await chooseSelectOption(wrapper, 'config-provider', 'New Provider')
    await vi.waitFor(() => expect(modelInput(wrapper)).toBe('new-model'))

    // 旧 provider 的慢响应最后回来：过期守卫必须丢弃它。
    resolveOldResponse([{ id: 'old-model', name: 'old-model' }])
    await flushPromises()
    await vi.waitFor(() => expect(modelInput(wrapper)).toBe('new-model'))

    await wrapper.get('[data-testid="config-save"]').trigger('click')
    const saved = wrapper.emitted('save')?.[0]?.[0] as { config: Record<string, unknown> }
    expect(saved.config.model).toBe('new-model')
    expect(saved.config.model).not.toBe('old-model')
  })
})
