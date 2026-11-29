import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { Agent, ApiClient } from '@broca/protocol'
import AgentSidebar from './AgentSidebar.vue'
import AgentConfigDialog from './AgentConfigDialog.vue'

const agents: Agent[] = [
  { agent_id: 'a1', config_id: 'c1', session_id: 's-1', name: 'Alice', status: 'busy', created_at: '2025-01-01' },
]

/** Mock client mirroring the config panel protocol ops (agent config + LLM + tools/skills). */
function api(name = 'Alice'): ApiClient {
  return {
    call: vi.fn().mockImplementation(async (op: string) => {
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
      if (op === 'getLLMProviders') return [{ id: 'p1', name: 'Provider 1' }]
      if (op === 'getLLMModels') return [{ id: 'm1', name: 'Model 1' }]
      if (op === 'getAvailableTools') return { tools: ['bash', 'read_file'] }
      if (op === 'getAvailableSkills') return { skills: ['review', 'plan'] }
      return {}
    }),
  } as unknown as ApiClient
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
    expect(client.call).toHaveBeenCalledWith('getAvailableTools', undefined)
    expect(client.call).toHaveBeenCalledWith('getAvailableSkills', undefined)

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
})
