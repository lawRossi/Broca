// Agent slice: status merge (C03), @mention parsing, per-session visibility.
import { ref } from 'vue'
import type { Ref } from 'vue'
import type { Agent as ProtocolAgent } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'

export type AgentStatus = 'idle' | 'running' | 'connecting' | 'disconnected' | 'paused'
export interface AgentConfig {
  config_id: string
  agent_name: string
  agent_role: string
  config_content: Record<string, unknown>
  created_at?: string
  updated_at?: string
  [key: string]: unknown
}
export interface Agent extends ProtocolAgent {
  status: AgentStatus
  type: string
  total_input_tokens?: number
  total_output_tokens?: number
  total_llm_calls?: number
  last_context_length?: number
}
export interface FetchAgentsOptions {
  preserveRunning?: boolean
}

const SUBAGENT_ROLES = new Set(['session_memory_manager', 'persistent_memory_manager'])
const HIDDEN_NAMES = new Set(['explorer'])

export interface AgentSlice {
  sessionId: Ref<string>
  agents: Ref<Agent[]>
  agentConfigs: Ref<Map<string, AgentConfig>>
  selectedAgentId: Ref<string>
  selectedAgent: Ref<Agent | null>
  selectedAgentConfig: Ref<AgentConfig | null>
  loading: Ref<boolean>
  error: Ref<string>
  currentAgentId: Ref<string>
  currentAgentName: Ref<string>
  llmProviders: Ref<Array<{ id: string; name: string }>>
  llmModels: Ref<Array<{ id: string; name: string }>>
  visibleAgentIds: Ref<string[]>
  setSessionId(id: string): void
  fetchAgents(sessionId?: string, options?: FetchAgentsOptions): Promise<void>
  fetchAgentConfig(sessionId: string, agentId: string): Promise<AgentConfig | null>
  fetchAgentConfigs(): Promise<void>
  selectAgent(agentId: string, sessionId?: string): Promise<void>
  saveAgentConfig(sessionId: string, agentId: string, configContent: Record<string, unknown>): Promise<boolean>
  fetchLLMProviders(): Promise<void>
  fetchLLMModels(provider: string): Promise<void>
  updateAgentStatus(agentId: string, status: AgentStatus): void
  parseMention(text: string): { targetAgentId: string | null; cleanText: string }
  getAgentById(agentId: string): Agent | undefined
  getAgentConfigById(sessionId: string, agentId: string): AgentConfig | undefined
  getStatusColor(status: AgentStatus): string
  getStatusText(status: AgentStatus): string
  getTypeIcon(type: string): string
  getTypeColor(type: string): string
  toggleAgentVisibility(agentId: string): void
  setVisibleAgents(ids: string[]): void
  clearCache(): void
}

export function createAgentSlice(): AgentSlice {
  const ctx = useCtx()
  const sessionId = ref('')
  const agents = ref<Agent[]>([])
  const agentConfigs = ref(new Map<string, AgentConfig>())
  const selectedAgentId = ref('')
  const selectedAgent = ref<Agent | null>(null)
  const selectedAgentConfig = ref<AgentConfig | null>(null)
  const loading = ref(false)
  const error = ref('')
  const currentAgentId = ref('main_agent')
  const currentAgentName = ref('Assistant')
  const llmProviders = ref<Array<{ id: string; name: string }>>([])
  const llmModels = ref<Array<{ id: string; name: string }>>([])
  const visibleAgentIds = ref<string[]>([])
  const visibilityBySession = new Map<string, string[]>()
  let currentSessionKey = ''

  function persistVisibility(): void {
    if (currentSessionKey) visibilityBySession.set(currentSessionKey, [...visibleAgentIds.value])
  }

  function setSessionId(id: string): void {
    sessionId.value = id
  }

  async function fetchAgents(id?: string, options: FetchAgentsOptions = {}): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      if (!id) {
        agents.value = []
        return
      }
      persistVisibility()
      const previous = agents.value
      const list = await ctx.apiClient.call('getSessionAgents', { session_id: id })
      agents.value = list.map((agent) => {
        let status: AgentStatus =
          agent.status === 'running' || agent.status === 'connecting'
            ? agent.status
            : agent.status === 'paused'
              ? 'paused'
              : agent.status === 'disconnected'
                ? 'disconnected'
                : 'idle'
        if (options.preserveRunning && status === 'idle' && !SUBAGENT_ROLES.has(agent.role || '')) {
          if (previous.find((a) => a.agent_id === agent.agent_id)?.status === 'running') status = 'running'
        }
        return { ...agent, status, type: agent.type || 'assistant' } as Agent
      })
      currentSessionKey = id
      const saved = visibilityBySession.get(id)
      if (saved) {
        const ids = new Set(agents.value.map((a) => a.agent_id))
        visibleAgentIds.value = saved.filter((agentId) => ids.has(agentId))
      } else {
        visibleAgentIds.value = agents.value
          .filter((a) => !HIDDEN_NAMES.has(a.name || '') && !SUBAGENT_ROLES.has(a.role || ''))
          .map((a) => a.agent_id)
      }
      const main = agents.value.find((a) => a.role === 'main_agent' || a.role === 'main-agent') ?? agents.value[0]
      currentAgentId.value = main?.agent_id ?? 'main_agent'
      currentAgentName.value = main?.name || (main ? 'Main Agent' : 'Assistant')
      if (!selectedAgentId.value && agents.value[0]) await selectAgent(agents.value[0].agent_id)
    } catch (err) {
      error.value = errorText(err, '获取Agent列表失败')
      ctx.feedback.error(error.value)
    } finally {
      loading.value = false
    }
  }

  async function fetchAgentConfig(id: string, agentId: string): Promise<AgentConfig | null> {
    const key = `${id}_${agentId}`
    const cached = agentConfigs.value.get(key)
    if (cached) return cached
    try {
      const config = await ctx.apiClient.call('getAgentConfig', { session_id: id, agent_id: agentId })
      const typed = config as unknown as AgentConfig
      agentConfigs.value.set(key, typed)
      return typed
    } catch {
      return null
    }
  }

  async function fetchAgentConfigs(): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      const configs = await ctx.apiClient.call('getAgentConfigs', undefined)
      agentConfigs.value.clear()
      for (const config of configs) {
        const record = config as unknown as Record<string, unknown>
        const key = `${String(record.session_id ?? '')}_${String(record.agent_id ?? '')}`
        agentConfigs.value.set(key, config as unknown as AgentConfig)
      }
    } catch (err) {
      error.value = errorText(err, '获取Agent配置失败')
      ctx.feedback.error(error.value)
    } finally {
      loading.value = false
    }
  }

  async function selectAgent(agentId: string, id?: string): Promise<void> {
    selectedAgentId.value = agentId
    selectedAgent.value = agents.value.find((a) => a.agent_id === agentId) || null
    selectedAgentConfig.value = id && selectedAgent.value ? await fetchAgentConfig(id, agentId) : null
  }

  async function saveAgentConfig(
    id: string,
    agentId: string,
    configContent: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      // Vue 的 ref/reactive 会把嵌套对象包成 Proxy：Web 端 JSON 序列化无感，但 VS Code
      // webview 的 postMessage 用结构化克隆，Proxy 会直接抛 DataCloneError（用户报过
      // 「保存配置失败: ... could not be cloned」）。配置内容本就是 JSON，发送前统一
      // 拍平成纯对象；两端共用这一条保存路径，缓存也只存拍平后的值。
      const config = JSON.parse(JSON.stringify(configContent)) as Record<string, unknown>
      await ctx.apiClient.call('updateAgentConfig', {
        session_id: id,
        agent_id: agentId,
        config_content: config,
      })
      const key = `${id}_${agentId}`
      const cached = agentConfigs.value.get(key)
      if (cached) agentConfigs.value.set(key, { ...cached, config_content: config })
      selectedAgentConfig.value = {
        ...(selectedAgentConfig.value ?? ({} as AgentConfig)),
        config_content: config,
      }
      // Web 与 VS Code 共用这条保存路径，成功提示也只在这里发一次：两端
      // 的 feedback adapter 都把它映射成应用内 toast。
      ctx.feedback.success('配置已保存')
      return true
    } catch (err) {
      ctx.feedback.error(`保存配置失败: ${errorText(err)}`)
      return false
    }
  }

  async function fetchLLMProviders(): Promise<void> {
    try {
      llmProviders.value = await ctx.apiClient.call('getLLMProviders', undefined)
    } catch (err) {
      ctx.feedback.warn(errorText(err, '获取LLM提供商列表失败'))
    }
  }

  async function fetchLLMModels(provider: string): Promise<void> {
    try {
      llmModels.value = await ctx.apiClient.call('getLLMModels', { provider })
    } catch (err) {
      ctx.feedback.warn(errorText(err, '获取LLM模型列表失败'))
      llmModels.value = []
    }
  }

  function updateAgentStatus(agentId: string, status: AgentStatus): void {
    const index = agents.value.findIndex((a) => a.agent_id === agentId)
    if (index === -1) return
    const previous = agents.value[index]!.status
    // 暂停粘性：turn_end 与 reconcileWithAgentStatus 会无条件写 idle，若直接采信，
    // 用户刚看到的 "已暂停" 会被立刻冲回 "空闲"。这里只挡 paused→idle 这一条
    // （running / disconnected 照常覆盖），最终权威仍是 10s 一次的 fetchAgents。
    if (previous === 'paused' && status === 'idle') return
    agents.value.splice(index, 1, { ...agents.value[index]!, status })
  }

  function parseMention(text: string): { targetAgentId: string | null; cleanText: string } {
    if (!agents.value.length) return { targetAgentId: null, cleanText: text }
    const mentionRegex = /@([\w\u4e00-\u9fa5\-]+)(?:\s|$)/
    const match = text.match(mentionRegex)
    if (match?.[1]) {
      const name = match[1].toLowerCase()
      const target = agents.value.find((a) => (a.name || '').toLowerCase() === name)
      if (target) return { targetAgentId: target.agent_id, cleanText: text.replace(mentionRegex, '').trim() }
    }
    return { targetAgentId: null, cleanText: text.trim() === '@' ? '' : text.trim() }
  }

  function clearCache(): void {
    persistVisibility()
    agentConfigs.value.clear()
    agents.value = []
    selectedAgentId.value = ''
    selectedAgent.value = null
    selectedAgentConfig.value = null
  }

  return {
    sessionId,
    agents,
    agentConfigs,
    selectedAgentId,
    selectedAgent,
    selectedAgentConfig,
    loading,
    error,
    currentAgentId,
    currentAgentName,
    llmProviders,
    llmModels,
    visibleAgentIds,
    setSessionId,
    fetchAgents,
    fetchAgentConfig,
    fetchAgentConfigs,
    selectAgent,
    saveAgentConfig,
    fetchLLMProviders,
    fetchLLMModels,
    updateAgentStatus,
    parseMention,
    getAgentById: (id) => agents.value.find((a) => a.agent_id === id),
    getAgentConfigById: (id, agentId) => agentConfigs.value.get(`${id}_${agentId}`),
    getStatusColor: (status) =>
      ({ idle: 'success', running: 'primary', connecting: 'warning', paused: 'warning', disconnected: 'danger' })[
        status
      ] ?? 'info',
    getStatusText: (status) =>
      ({ idle: '空闲', running: '运行中', connecting: '连接中', paused: '已暂停', disconnected: '断开连接' })[status] ??
      '未知',
    getTypeIcon: (type) =>
      ({
        assistant: 'User',
        code_assistant: 'Document',
        research_assistant: 'Search',
        task_manager: 'List',
        data_analyst: 'PieChart',
      })[type] ?? 'QuestionFilled',
    getTypeColor: (type) =>
      ({
        assistant: 'blue',
        code_assistant: 'green',
        research_assistant: 'orange',
        task_manager: 'purple',
        data_analyst: 'cyan',
      })[type] ?? 'gray',
    toggleAgentVisibility(agentId) {
      persistVisibility()
      const idx = visibleAgentIds.value.indexOf(agentId)
      visibleAgentIds.value =
        idx === -1 ? [...visibleAgentIds.value, agentId] : visibleAgentIds.value.filter((id) => id !== agentId)
    },
    setVisibleAgents(ids) {
      persistVisibility()
      visibleAgentIds.value = ids
    },
    clearCache,
  }
}
