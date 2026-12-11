// R3.4 coverage backfill — agent slice + display-mode preferences (C14).
// agentSlice was at 16%: the visibility map, config cache and status normalisation only
// ran through component tests. preferences.ts double-writes are the C14 rollback
// contract, so they are pinned here with the storage spy. (主题侧的 C14 由
// `themes/theme.test.ts` 覆盖真实实现，旧的 themeSlice 已删除。)
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createAgentSlice } from './agentSlice.ts'
import { DISPLAY_MODE_KEY, displayModeLegacyKey, readDisplayMode, writeDisplayMode } from './preferences.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'
import type { Agent as SliceAgent } from './agentSlice.ts'

const AGENT_MAIN: SliceAgent = {
  type: 'assistant',
  agent_id: 'a-main',
  config_id: 'cfg-1',
  session_id: 's-1',
  name: 'Main',
  role: 'main_agent',
  status: 'idle',
  created_at: '',
}
const AGENT_CODE: SliceAgent = {
  type: 'assistant',
  agent_id: 'a-code',
  config_id: 'cfg-2',
  session_id: 's-1',
  name: 'Coder',
  role: 'code_assistant',
  status: 'running',
  created_at: '',
}
const AGENT_SUB: SliceAgent = {
  type: 'assistant',
  agent_id: 'a-sub',
  config_id: 'cfg-3',
  session_id: 's-1',
  name: 'Sub',
  role: 'subagent',
  status: 'connecting',
  created_at: '',
}

function api(ctx: TestPlatform, table: Record<string, (payload?: never) => unknown>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: never) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)
}

describe('agent slice', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('fetchAgents without a session id clears the list and skips the API', async () => {
    const call = api(ctx, {})
    const agents = createAgentSlice()
    agents.agents.value = [{ ...AGENT_MAIN }]

    await agents.fetchAgents()
    expect(call).not.toHaveBeenCalled()
    expect(agents.agents.value).toEqual([])
    expect(agents.loading.value).toBe(false)
  })

  it('normalises statuses, picks the main agent and auto-selects the first one', async () => {
    const call = api(ctx, {
      getSessionAgents: () => [
        AGENT_MAIN,
        AGENT_CODE,
        AGENT_SUB,
        { agent_id: 'a-odd', name: 'Odd', role: 'assistant', status: 'weird' },
        { agent_id: 'a-disc', name: 'Disc', role: 'assistant', status: 'disconnected' },
      ],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()

    await agents.fetchAgents('s-1')

    expect(call.mock.calls[0]).toEqual(['getSessionAgents', { session_id: 's-1' }])
    const statuses = agents.agents.value.map((agent) => [agent.agent_id, agent.status])
    expect(statuses).toEqual([
      ['a-main', 'idle'],
      ['a-code', 'running'],
      ['a-sub', 'connecting'],
      ['a-odd', 'idle'],
      ['a-disc', 'disconnected'],
    ])
    expect(agents.currentAgentId.value).toBe('a-main')
    expect(agents.currentAgentName.value).toBe('Main')
    // 默认全选：协作型子 agent（如 explorer）也必须可见，只有框架内部角色被排除。
    expect(agents.visibleAgentIds.value).toEqual(['a-main', 'a-code', 'a-sub', 'a-odd', 'a-disc'])
    expect(agents.selectedAgentId.value).toBe('a-main')
  })

  it('leaves only framework-internal agents unchecked by default', async () => {
    api(ctx, {
      getSessionAgents: () => [
        AGENT_MAIN,
        { agent_id: 'a-explorer', name: 'explorer', role: 'sub-agent', status: 'idle' },
        { agent_id: 'a-mem', name: 'session-memory-agent', role: 'session_memory_manager', status: 'idle' },
        { agent_id: 'a-pmem', name: 'persistent-memory', role: 'persistent_memory_manager', status: 'idle' },
        { agent_id: 'a-skill', name: 'skill-evolution-agent', role: 'skill_evolution', status: 'idle' },
      ],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()

    await agents.fetchAgents('s-1')

    // explorer 是用户可见的协作 agent：曾经被 `HIDDEN_NAMES` 按名字默认藏起来，
    // 导致明细模式首屏被它的行占满、主 agent 的消息翻不出来。
    expect(agents.visibleAgentIds.value).toEqual(['a-main', 'a-explorer'])
    // 框架内部 agent 是实现细节，默认不勾选。这份集合必须与后端 `SUBAGENT_ROLES`
    // （broca/loop_engine/hooks/factory.py）一致 —— 后端按它决定哪些 turn
    // 「附加返回但不占分页配额」，两边分叉就会分页失真。
    expect(agents.visibleAgentIds.value).not.toContain('a-mem')
    expect(agents.visibleAgentIds.value).not.toContain('a-pmem')
    expect(agents.visibleAgentIds.value).not.toContain('a-skill')
  })

  it('keeps a running status when preserveRunning is set for non-subagents', async () => {
    api(ctx, {
      getSessionAgents: () => [AGENT_CODE],
      getAgentConfig: () => ({ agent_id: 'a-code', config_content: {} }),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')
    expect(agents.agents.value[0]?.status).toBe('running')

    api(ctx, { getSessionAgents: () => [{ ...AGENT_CODE, status: 'idle' }, AGENT_SUB] })
    await agents.fetchAgents('s-1', { preserveRunning: true })
    expect(agents.agents.value[0]?.status).toBe('running') // preserved from previous state
    expect(agents.agents.value[1]?.status).toBe('connecting')
  })

  it('reports a failed agent fetch through error state + feedback', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('no session') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    const agents = createAgentSlice()

    await agents.fetchAgents('s-404')
    expect(agents.error.value).toBe('no session')
    expect(error).toHaveBeenCalledWith('no session')
    expect(agents.loading.value).toBe(false)
  })

  it('per-session visibility is remembered across session switches', async () => {
    api(ctx, {
      getSessionAgents: () => [AGENT_MAIN, AGENT_CODE],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')
    agents.toggleAgentVisibility('a-code')
    expect(agents.visibleAgentIds.value).toEqual(['a-main'])

    await agents.fetchAgents('s-2')
    expect(agents.visibleAgentIds.value).toEqual(['a-main', 'a-code'])

    await agents.fetchAgents('s-1')
    expect(agents.visibleAgentIds.value).toEqual(['a-main'])

    agents.setVisibleAgents(['a-code'])
    agents.toggleAgentVisibility('a-main')
    expect(agents.visibleAgentIds.value).toEqual(['a-code', 'a-main'])
  })

  it('agent config cache avoids duplicate requests and saveAgentConfig patches it', async () => {
    const call = api(ctx, {
      getSessionAgents: () => [AGENT_MAIN],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: { temperature: 0.2 } }),
      updateAgentConfig: () => ({}),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')

    await events(agents, 's-1', 'a-main')
    await events(agents, 's-1', 'a-main')
    expect(call.mock.calls.filter(([op]) => op === 'getAgentConfig')).toHaveLength(1)
    expect(agents.getAgentConfigById('s-1', 'a-main')).toMatchObject({ config_content: { temperature: 0.2 } })

    await expect(agents.saveAgentConfig('s-1', 'a-main', { temperature: 0.9 })).resolves.toBe(true)
    expect(agents.getAgentConfigById('s-1', 'a-main')).toMatchObject({ config_content: { temperature: 0.9 } })
    expect(agents.selectedAgentConfig.value).toMatchObject({ config_content: { temperature: 0.9 } })
  })

  it('saveAgentConfig reports failure and returns false', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('readonly') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    const agents = createAgentSlice()

    await expect(agents.saveAgentConfig('s-1', 'a-main', {})).resolves.toBe(false)
    expect(error).toHaveBeenCalledWith('保存配置失败: readonly')
  })

  it('saveAgentConfig 成功后给出 success 反馈并更新缓存', async () => {
    const call = api(ctx, { updateAgentConfig: () => ({}) })
    const success = vi.spyOn(ctx.feedback, 'success')
    const agents = createAgentSlice()
    agents.agentConfigs.value.set('s-1_a-main', {
      config_id: 'cfg-1',
      agent_name: 'Main',
      agent_role: 'main_agent',
      config_content: { name: 'Before' },
    })

    await expect(agents.saveAgentConfig('s-1', 'a-main', { name: 'After' })).resolves.toBe(true)
    expect(success).toHaveBeenCalledWith('配置已保存')
    expect(call).toHaveBeenCalledWith('updateAgentConfig', {
      session_id: 's-1',
      agent_id: 'a-main',
      config_content: { name: 'After' },
    })
    expect(agents.getAgentConfigById('s-1', 'a-main')).toMatchObject({ config_content: { name: 'After' } })
    expect(agents.selectedAgentConfig.value).toMatchObject({ config_content: { name: 'After' } })
  })

  it('saveAgentConfig 失败时只报 error 不报 success', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('readonly') as never)
    const success = vi.spyOn(ctx.feedback, 'success')
    const error = vi.spyOn(ctx.feedback, 'error')
    const agents = createAgentSlice()

    await expect(agents.saveAgentConfig('s-1', 'a-main', {})).resolves.toBe(false)
    expect(error).toHaveBeenCalledWith('保存配置失败: readonly')
    expect(success).not.toHaveBeenCalled()
  })

  it('saveAgentConfig 发送可结构化克隆的配置（VS Code postMessage DataCloneError 回归）', async () => {
    // 真实场景：弹窗从 ref 里展开配置，嵌套对象仍是 Vue Proxy。HTTP 端 JSON 序列化
    // 无感，但 VS Code 的 postMessage 用结构化克隆，Proxy 会直接抛 DataCloneError。
    const nested = reactive({ max_steps: 3 })
    const config = { name: 'Bob', communication_policy: nested }
    let sent: unknown
    vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: never) => {
      if (op !== 'updateAgentConfig') throw new Error(`unexpected op: ${op}`)
      // 模拟 webview → 宿主的结构化克隆边界。
      sent = structuredClone(payload)
      return {}
    }) as never)
    const agents = createAgentSlice()

    await expect(agents.saveAgentConfig('s-1', 'a-main', config)).resolves.toBe(true)
    expect(sent).toEqual({
      session_id: 's-1',
      agent_id: 'a-main',
      config_content: { name: 'Bob', communication_policy: { max_steps: 3 } },
    })
  })

  it('fetchAgentConfig returns null when the host has no config, and fills the config cache', async () => {
    const agents = createAgentSlice()
    const call = api(ctx, {
      getAgentConfig: (payload) => {
        const { session_id, agent_id } = (payload ?? {}) as { session_id: string; agent_id: string }
        if (agent_id === 'a-x') throw new Error('absent')
        return { session_id, agent_id, config_content: { name: 'Bob' } }
      },
    })

    // 后端没有该配置：返回 null，且不得污染缓存
    await expect(agents.fetchAgentConfig('s-1', 'a-x')).resolves.toBeNull()
    expect(agents.agentConfigs.value.size).toBe(0)

    // 命中后端后写入缓存
    const first = await agents.fetchAgentConfig('s-1', 'a-1')
    expect(first?.config_content).toEqual({ name: 'Bob' })
    expect(agents.agentConfigs.value.get('s-1_a-1')).toEqual({
      session_id: 's-1',
      agent_id: 'a-1',
      config_content: { name: 'Bob' },
    })

    // 第二次必须走缓存：总调用数仍是 2（a-x miss + a-1 miss），没有第三次
    const second = await agents.fetchAgentConfig('s-1', 'a-1')
    expect(second).toEqual(first)
    expect(call).toHaveBeenCalledTimes(2)
    expect(agents.loading.value).toBe(false)
  })

  it('selectAgent resolves the config only when a session id is supplied', async () => {
    api(ctx, {
      getSessionAgents: () => [AGENT_MAIN, AGENT_CODE],
      getAgentConfig: () => ({ agent_id: 'a-code', config_content: {} }),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')

    await agents.selectAgent('a-code')
    expect(agents.selectedAgent.value).toMatchObject({ agent_id: 'a-code' })
    expect(agents.selectedAgentConfig.value).toBeNull()

    await agents.selectAgent('a-code', 's-1')
    expect(agents.selectedAgentConfig.value).toMatchObject({ agent_id: 'a-code' })

    await agents.selectAgent('missing')
    expect(agents.selectedAgent.value).toBeNull()
  })

  it('LLM providers/models degrade to warnings', async () => {
    const call = api(ctx, {
      getLLMProviders: () => [{ id: 'openai', name: 'OpenAI' }],
      getLLMModels: () => [{ id: 'gpt', name: 'GPT' }],
    })
    const agents = createAgentSlice()

    await agents.fetchLLMProviders()
    expect(agents.llmProviders.value).toHaveLength(1)
    await agents.fetchLLMModels('openai')
    expect(call.mock.calls[1]).toEqual(['getLLMModels', { provider: 'openai' }])
    expect(agents.llmModels.value).toHaveLength(1)

    const warn = vi.spyOn(ctx.feedback, 'warn')
    call.mockImplementationOnce((async () => {
      throw new Error('catalog down')
    }) as never)
    await agents.fetchLLMProviders()
    expect(warn).toHaveBeenCalledWith('catalog down')
    call.mockImplementationOnce((async () => {
      throw new Error('models down')
    }) as never)
    await agents.fetchLLMModels('openai')
    expect(agents.llmModels.value).toEqual([])
    expect(warn).toHaveBeenCalledWith('models down')
  })

  it('updateAgentStatus / parseMention / display helpers behave for known and unknown values', async () => {
    api(ctx, {
      getSessionAgents: () => [AGENT_MAIN, AGENT_CODE],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')

    agents.updateAgentStatus('a-code', 'idle')
    expect(agents.getAgentById('a-code')?.status).toBe('idle')
    agents.updateAgentStatus('missing', 'idle') // no crash

    expect(agents.parseMention('')).toEqual({ targetAgentId: null, cleanText: '' })
    expect(agents.parseMention('@Coder fix it')).toEqual({ targetAgentId: 'a-code', cleanText: 'fix it' })
    expect(agents.parseMention('@unknown hi')).toEqual({ targetAgentId: null, cleanText: '@unknown hi' })
    expect(agents.parseMention('@')).toEqual({ targetAgentId: null, cleanText: '' })

    expect(agents.getStatusColor('disconnected')).toBe('danger')
    expect(agents.getStatusColor('nope' as SliceAgent['status'])).toBe('info')
    expect(agents.getStatusText('running')).toBe('运行中')
    expect(agents.getStatusText('nope' as SliceAgent['status'])).toBe('未知')
    expect(agents.getTypeIcon('data_analyst')).toBe('PieChart')
    expect(agents.getTypeIcon('nope')).toBe('QuestionFilled')
    expect(agents.getTypeColor('task_manager')).toBe('purple')
    expect(agents.getTypeColor('nope')).toBe('gray')

    agents.clearCache()
    expect(agents.agents.value).toEqual([])
    expect(agents.selectedAgent.value).toBeNull()
    expect(agents.agentConfigs.value.size).toBe(0)
    expect(agents.parseMention('@Coder x')).toEqual({ targetAgentId: null, cleanText: '@Coder x' })
  })

  // ── 暂停可见性（agent-pause-mechanism / Task 3.3）─────────────────────────
  it('renders paused with its own label/colour instead of falling back', () => {
    const agents = createAgentSlice()

    expect(agents.getStatusText('paused')).toBe('已暂停')
    expect(agents.getStatusColor('paused')).toBe('warning')
  })

  it('keeps status "paused" coming from getSessionAgents', async () => {
    api(ctx, {
      getSessionAgents: () => [{ ...AGENT_MAIN, status: 'paused' }],
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()

    await agents.fetchAgents('s-1')

    expect(agents.agents.value[0]?.status).toBe('paused')
    // preserveRunning 的兜底不能把 paused 洗成 running/idle
    await agents.fetchAgents('s-1', { preserveRunning: true })
    expect(agents.agents.value[0]?.status).toBe('paused')
  })

  it('paused is sticky against turn_end idle but yields to the fetchAgents poll', async () => {
    const list = [{ ...AGENT_MAIN, status: 'paused' }]
    api(ctx, {
      getSessionAgents: () => list,
      getAgentConfig: () => ({ agent_id: 'a-main', config_content: {} }),
    })
    const agents = createAgentSlice()
    await agents.fetchAgents('s-1')

    agents.updateAgentStatus('a-main', 'paused')
    expect(agents.getAgentById('a-main')?.status).toBe('paused')

    // turn_end / reconcileWithAgentStatus 无条件写 idle —— 不能冲掉已显示的 paused
    agents.updateAgentStatus('a-main', 'idle')
    expect(agents.getAgentById('a-main')?.status).toBe('paused')

    // 但 paused→running / paused→disconnected 照常生效（不要过度粘滞）
    agents.updateAgentStatus('a-main', 'running')
    expect(agents.getAgentById('a-main')?.status).toBe('running')
    agents.updateAgentStatus('a-main', 'paused')
    agents.updateAgentStatus('a-main', 'disconnected')
    expect(agents.getAgentById('a-main')?.status).toBe('disconnected')
    agents.updateAgentStatus('a-main', 'paused')

    // 后端恢复后，下一次 fetchAgents 是最终权威
    list[0] = { ...AGENT_MAIN, status: 'idle' }
    await agents.fetchAgents('s-1')
    expect(agents.agents.value[0]?.status).toBe('idle')
  })
})

async function events(agents: ReturnType<typeof createAgentSlice>, sessionId: string, agentId: string) {
  return agents.fetchAgentConfig(sessionId, agentId)
}

describe('preferences (C14 double-write)', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('display mode: canonical key wins, legacy per-session key is the fallback', () => {
    expect(readDisplayMode(ctx, 's-1')).toBe('concise')
    ctx.storage.set(displayModeLegacyKey('s-1'), 'detail')
    expect(readDisplayMode(ctx, 's-1')).toBe('detail')
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')
    expect(readDisplayMode(ctx, 's-1')).toBe('concise')
    ctx.storage.set(DISPLAY_MODE_KEY, 'bogus')
    expect(readDisplayMode(ctx, 's-1')).toBe('detail')
    expect(readDisplayMode(ctx, 'unknown-session')).toBe('concise')
  })

  it('display mode: write double-writes the legacy per-session copy', () => {
    writeDisplayMode(ctx, 's-1', 'detail')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    expect(ctx.storage.get(displayModeLegacyKey('s-1'))).toBe('detail')

    writeDisplayMode(ctx, '', 'concise')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('concise')
  })
})
