<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch, computed } from 'vue'
import { useChatStore, useAgentStore, useSessionStore } from '@/stores'
import type { Agent } from '@/stores/agent'
import { agentApi } from '@/api/agent'
import {
  ElIcon,
  ElTooltip,
  ElTag,
  ElButton,
  ElDialog,
  ElSelect,
  ElOption,
  ElMessage,
  ElInput,
  ElCheckbox,
  ElDropdown,
  ElDropdownMenu,
  ElDropdownItem,
} from 'element-plus'
import {
  UserFilled,
  QuestionFilled,
  Tools,
  Document,
  Upload,
  Download,
  Connection,
  ChatDotRound,
  Setting,
} from '@element-plus/icons-vue'

const chatStore = useChatStore()
const agentStore = useAgentStore()
const sessionStore = useSessionStore()

const showConfigDialog = ref(false)
const loading = ref(false)
const selectedAgent = ref<Agent | null>(null)
const autoRefreshInterval = ref<number | null>(null)
const lastRefreshTime = ref<Date>(new Date())

// LLM 配置编辑相关
const selectedProvider = ref<string>('')
const selectedModel = ref<string>('')
const availableProviders = ref<{ id: string; name: string }[]>([])
const availableModels = ref<{ id: string; name: string }[]>([])
const saving = ref(false)

// ==================== Agent 配置表单模型（分组表单编辑） ====================
const configForm = ref<any>({
  name: '',
  role: '',
  server_url: '',
  tools: [] as string[],
  skills: [] as string[],
  mcp_servers: '',
  interactive: true,
  save_history: true,
  enable_context_compression: false,
  enable_snapshot_tracking: true,
  bash_security_check: true,
  tool_execution_mode: '',
  max_parallel_tools: null as number | null,
  skill_loading_mode: 'eager',
  workspace: '',
  environment: '',
  system_prompt_template: '',
  persistent_memory_config: {
    auto_extract: false,
    minimum_messages_to_init: 50,
    minimum_messages_between_update: 30,
    steps_between_updates: 20,
    freshness_warning_days: 7,
  },
  compact_config: {
    strategy: 'session_memory',
    sliding_window_turns: 1,
    session_trunc_threshold: 250000,
    session_trunc_percentage: 0.5,
    keep_steps: 5,
  },
})

// 可选工具列表（从后端 API 动态获取，允许用户自定义输入）
const availableTools = ref<string[]>([])

const fetchAvailableTools = async () => {
  if (availableTools.value.length > 0) return // 已加载过则跳过
  try {
    // 从当前会话获取 workspace，使 workspace 级别自定义工具也出现在列表中
    const currentSession = sessionStore.sessions.find(
      (s: any) => s.session_id === chatStore.sessionId,
    )
    const workspace = currentSession?.workspace || ''
    availableTools.value = await agentApi.getAvailableTools(workspace || undefined)
  } catch (err: any) {
    console.error('获取可用工具列表失败:', err)
  }
}

// 可选技能列表（从后端 API 动态获取，允许用户自定义输入）
const availableSkills = ref<string[]>([])

const fetchAvailableSkills = async () => {
  if (availableSkills.value.length > 0) return // 已加载过则跳过
  try {
    // 从当前会话获取 workspace，使 workspace 级别 skills 也出现在列表中
    const currentSession = sessionStore.sessions.find(
      (s: any) => s.session_id === chatStore.sessionId,
    )
    const workspace = currentSession?.workspace || ''
    availableSkills.value = await agentApi.getAvailableSkills(workspace || undefined)
  } catch (err: any) {
    console.error('获取可用技能列表失败:', err)
  }
}

// 使用 computed 从 agentStore 获取 agents 列表（main_agent 排第一）
const agents = computed(() => agentStore.agents)

const sortedAgents = computed(() => {
  const list = [...agents.value]
  const mainId = agentStore.currentAgentId
  if (!mainId) return list
  const idx = list.findIndex((a) => a.agent_id === mainId)
  if (idx > 0) {
    const [main] = list.splice(idx, 1)
    list.unshift(main)
  }
  return list
})

// 使用 computed 从 agentStore 获取选中的 agent 配置
const selectedAgentConfig = computed(() => agentStore.selectedAgentConfig)
const configLoading = computed(() => agentStore.loading)

// Agent 消息过滤相关
const allVisible = computed(() => {
  return agents.value.length > 0 && agents.value.every((a) => agentStore.visibleAgentIds.includes(a.agent_id))
})

const handleFilterCommand = (command: string) => {
  if (command === 'selectAll') {
    toggleAll()
  }
}

const toggleAll = () => {
  if (allVisible.value) {
    agentStore.setVisibleAgents([])
  } else {
    agentStore.setVisibleAgents(agents.value.map((a) => a.agent_id))
  }
}

const statusColors: Record<string, string> = {
  idle: 'success',
  running: 'primary',
  connecting: 'warning',
  disconnected: 'danger',
}

const typeIcons: Record<string, any> = {
  assistant: UserFilled,
  code_assistant: Document,
}

const typeColors: Record<string, string> = {
  assistant: 'blue',
  code_assistant: 'green',
  research_assistant: 'orange',
  task_manager: 'purple',
  data_analyst: 'cyan',
}

const getStatusText = (status: string) => {
  switch (status) {
    case 'idle':
      return '空闲'
    case 'running':
      return '运行中'
    case 'connecting':
      return '连接中'
    case 'disconnected':
      return '断开连接'
    default:
      return '未知'
  }
}

const getTypeIcon = (type: string) => {
  return typeIcons[type] || QuestionFilled
}

const getTypeColor = (type: string) => {
  return typeColors[type] || 'gray'
}

const refreshAgents = async () => {
  if (!chatStore.sessionId) return
  loading.value = true
  try {
    // preserveRunning: 周期性刷新读的是 DB 中滞后的 agent_status（心跳每 5s
    // 才同步一次），长工具执行期间没有 socket 事件纠正，若直接覆盖会把
    // running 误降级为 idle。详见 agent store 中 fetchAgents 的说明。
    await agentStore.fetchAgents(chatStore.sessionId, { preserveRunning: true })
    lastRefreshTime.value = new Date()
  } finally {
    loading.value = false
  }
}

// 自动刷新相关
const startAutoRefresh = (intervalMs: number = 10000) => {
  if (autoRefreshInterval.value) {
    stopAutoRefresh()
  }
  // 立即刷新一次
  if (chatStore.sessionId) {
    refreshAgents()
  }
  // 设置定时器
  autoRefreshInterval.value = window.setInterval(() => {
    if (chatStore.sessionId && !loading.value) {
      refreshAgents()
    }
  }, intervalMs)
}

const stopAutoRefresh = () => {
  if (autoRefreshInterval.value) {
    window.clearInterval(autoRefreshInterval.value)
    autoRefreshInterval.value = null
  }
}

// 刷新配置
const refreshConfig = async () => {
  if (!selectedAgent.value || !chatStore.sessionId) return
  const config = await agentStore.fetchAgentConfig(chatStore.sessionId, selectedAgent.value.agent_id)
  if (config) {
    agentStore.selectedAgentConfig = config
  }
  initConfigEdit()
}

// 初始化配置编辑状态（填充表单）
const initConfigEdit = async () => {
  if (!selectedAgentConfig.value?.config_content) return

  // 加载 LLM 提供商列表
  await agentStore.fetchLLMProviders()
  availableProviders.value = agentStore.llmProviders

  // 从当前配置中提取 provider 和 model
  const config = selectedAgentConfig.value.config_content
  selectedProvider.value = config.provider || ''
  selectedModel.value = config.model || ''

  // 填充表单字段
  configForm.value = {
    name: config.name ?? '',
    role: config.role ?? '',
    server_url: config.server_url ?? '',
    tools: Array.isArray(config.tools)
      ? [...config.tools]
      : config.tools
        ? String(config.tools)
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean)
        : [],
    skills: config.skills === 'all'
      ? ['all']
      : config.skills
        ? String(config.skills)
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean)
        : [],
    mcp_servers:
      config.mcp_servers !== undefined && config.mcp_servers !== null
        ? JSON.stringify(config.mcp_servers, null, 2)
        : '',
    interactive: config.interactive ?? true,
    save_history: config.save_history ?? true,
    enable_context_compression: config.enable_context_compression ?? false,
    enable_snapshot_tracking: config.enable_snapshot_tracking ?? true,
    bash_security_check: config.bash_security_check ?? true,
    tool_execution_mode: config.tool_execution_mode ?? '',
    max_parallel_tools: config.max_parallel_tools ?? null,
    skill_loading_mode: config.skill_loading_mode ?? 'eager',
    workspace: config.workspace ?? '',
    environment: config.environment ?? '',
    system_prompt_template: config.system_prompt_template ?? '',
    persistent_memory_config: { ...(config.persistent_memory_config || {}) },
    compact_config: {
      strategy: 'session_memory',
      sliding_window_turns: 1,
      session_trunc_threshold: 250000,
      session_trunc_percentage: 0.5,
      keep_steps: 5,
      ...(config.compact_config || {}),
    },
  }

  // 如果已有 provider，加载对应的 models
  if (selectedProvider.value) {
    await agentStore.fetchLLMModels(selectedProvider.value)
    availableModels.value = agentStore.llmModels
  }
}

// 当提供商改变时，更新模型列表
const handleProviderChange = async (provider: string) => {
  selectedProvider.value = provider
  selectedModel.value = ''
  if (provider) {
    await agentStore.fetchLLMModels(provider)
    availableModels.value = agentStore.llmModels
  } else {
    availableModels.value = []
  }
}

// 由表单字段构造 config_content 对象
const buildConfigContent = (): Record<string, any> => {
  const form = configForm.value
  // 从原始配置拷贝一份，保留未被表单覆盖的未知字段
  const original = { ...(selectedAgentConfig.value?.config_content || {}) }

  let mcpServers: any = undefined
  const mcpStr = (form.mcp_servers || '').trim()
  if (mcpStr) {
    try {
      mcpServers = JSON.parse(mcpStr)
    } catch {
      // 非法 JSON 时保持原值
      mcpServers = original.mcp_servers
    }
  }

  const configContent: Record<string, any> = {
    ...original,
    name: form.name,
    role: form.role,
    server_url: form.server_url,
    tools: form.tools,
    skills: form.skills.length === 1 && form.skills[0] === 'all'
      ? 'all'
      : form.skills.join(','),
    interactive: form.interactive,
    save_history: form.save_history,
    enable_context_compression: form.enable_context_compression,
    enable_snapshot_tracking: form.enable_snapshot_tracking,
    bash_security_check: form.bash_security_check,
    tool_execution_mode: form.tool_execution_mode || undefined,
    max_parallel_tools: form.max_parallel_tools || undefined,
    skill_loading_mode: form.skill_loading_mode,
    workspace: form.workspace,
    environment: form.environment,
    system_prompt_template: form.system_prompt_template,
    persistent_memory_config: { ...form.persistent_memory_config },
    compact_config: { ...form.compact_config },
  }
  if (mcpServers !== undefined) {
    configContent.mcp_servers = mcpServers
  } else {
    delete configContent.mcp_servers
  }

  // 覆盖 provider 和 model
  if (selectedProvider.value) configContent.provider = selectedProvider.value
  if (selectedModel.value) configContent.model = selectedModel.value

  return configContent
}

// 保存配置
const saveConfig = async () => {
  if (!selectedAgent.value || !chatStore.sessionId || !selectedAgentConfig.value) return

  saving.value = true
  try {
    const configContent = buildConfigContent()

    // 保存到后端
    const success = await agentStore.saveAgentConfig(chatStore.sessionId, selectedAgent.value.agent_id, configContent)

    if (success) {
      ElMessage.success({
        message: '配置保存成功！请重启 session 进程以使更改生效。',
        duration: 6000,
      })
      // 保存成功后自动关闭弹窗
      closeConfigDialog()
    }
  } finally {
    saving.value = false
  }
}

// 点击查看 Agent 配置
const handleAgentClick = async (agent: Agent) => {
  // 打开配置弹窗时暂停自动刷新，避免覆盖用户编辑
  stopAutoRefresh()
  selectedAgent.value = agent
  // 确保工具/技能列表已加载（首次打开时从 API 获取）
  fetchAvailableTools()
  fetchAvailableSkills()
  // 使用 agentStore 的 selectAgent 方法来获取配置
  if (chatStore.sessionId) {
    await agentStore.selectAgent(agent.agent_id, chatStore.sessionId)
    await initConfigEdit()
  }
  showConfigDialog.value = true
}

// 关闭配置弹窗
const closeConfigDialog = () => {
  showConfigDialog.value = false
  selectedAgent.value = null
  agentStore.selectedAgentConfig = null
  configForm.value = {
    name: '',
    role: '',
    server_url: '',
    tools: [],
    skills: [],
    mcp_servers: '',
    interactive: true,
    save_history: true,
    enable_context_compression: false,
    enable_snapshot_tracking: true,
    bash_security_check: true,
    tool_execution_mode: '',
    max_parallel_tools: null as number | null,
    workspace: '',
    environment: '',
    system_prompt_template: '',
    persistent_memory_config: {},
    compact_config: {},
  }
  selectedProvider.value = ''
  selectedModel.value = ''
  // 关闭弹窗后，仅在 runner 运行时恢复自动刷新
  if (chatStore.sessionId && chatStore.runnerAlive) {
    startAutoRefresh(10000)
  }
}

// 监听 Runner 状态变化，控制自动刷新启停
watch(
  () => chatStore.runnerAlive,
  (isAlive) => {
    if (isAlive && chatStore.sessionId) {
      startAutoRefresh(10000)
    } else {
      stopAutoRefresh()
    }
  },
  { immediate: true }
)

// 额外监听 runner status 变化作为后备：当 status 变为 'alive' 时确保自动轮询启动
// 与 runnerAlive watcher 互补，处理 computed 可能因竞态未触发的边界情况
watch(
  () => chatStore.runnerInfo?.status,
  (newStatus) => {
    if (newStatus === 'alive' && chatStore.sessionId) {
      // 先立即刷新一次 agent 数据，确保用户点击"启动进程"后能看到最新数据
      if (!autoRefreshInterval.value) {
        refreshAgents()
        startAutoRefresh(10000)
      }
    }
  }
)

// 监听 session 变化，当 runner 运行时自动刷新 agents
watch(
  () => chatStore.sessionId,
  (newSessionId, oldSessionId) => {
    // 切换 session 时重置工具/技能缓存，避免跨 workspace 数据泄漏
    if (newSessionId && newSessionId !== oldSessionId) {
      availableTools.value = []
      availableSkills.value = []
    }
    if (newSessionId && newSessionId !== oldSessionId && chatStore.runnerAlive) {
      startAutoRefresh(10000)
    } else if (!newSessionId) {
      stopAutoRefresh()
    }
  }
)

onMounted(() => {
  if (chatStore.sessionId && chatStore.runnerAlive) {
    // 启动自动刷新（10秒间隔）
    startAutoRefresh(10000)
  }
})

onUnmounted(() => {
  stopAutoRefresh()
})
</script>

<template>
  <div
    class="col-span-10 lg:col-span-2 flex-col gap-4 overflow-y-auto pr-1"
    :class="{
      flex: !chatStore.isMobile || chatStore.showLeftSidebar,
      hidden: chatStore.isMobile && !chatStore.showLeftSidebar,
      'fixed inset-x-0 top-[57px] bottom-0 z-40 bg-gray-50 p-3 rounded-none border-t lg:rounded-lg shadow-xl border':
        chatStore.isMobile && chatStore.showLeftSidebar,
    }"
  >
    <!-- Agent面板标题 -->
    <div class="flex items-center justify-between mb-2">
      <div class="flex items-center gap-2">
        <h3 class="text-sm font-semibold text-gray-900">Session Agents</h3>
      </div>
      <div class="flex items-center gap-1">
        <!-- Agent 消息过滤下拉 -->
        <el-dropdown trigger="click" @command="handleFilterCommand">
          <el-button size="small" class="!p-1 !h-6 !w-6" :disabled="!agents.length">
            <el-icon :size="14">
              <Setting />
            </el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="selectAll">
                <el-checkbox :model-value="allVisible" size="small" @click.stop="toggleAll" />
                <span class="ml-1">全部</span>
              </el-dropdown-item>
              <el-dropdown-item v-for="agent in sortedAgents" :key="agent.agent_id" :command="agent.agent_id">
                <el-checkbox
                  :model-value="agentStore.visibleAgentIds.includes(agent.agent_id)"
                  size="small"
                  @click.stop="agentStore.toggleAgentVisibility(agent.agent_id)"
                />
                <span class="ml-1 truncate" :title="agent.name">{{ agent.name }}</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <!-- Agent列表 -->
    <div class="space-y-3">
      <div
        v-for="agent in sortedAgents"
        :key="agent.agent_id"
        class="bg-white rounded-lg border p-3 shadow-sm hover:shadow-md transition-shadow duration-200 cursor-pointer"
        :class="{
          'ring-2 ring-blue-500': agentStore.currentAgentId === agent.agent_id,
        }"
        @click="handleAgentClick(agent)"
      >
        <!-- Agent 头部：名称、类型、状态 -->
        <div class="flex items-start justify-between mb-3">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <div class="min-w-0 flex-1">
              <div class="text-sm font-semibold text-gray-900 truncate">
                {{ agent.name }}
              </div>
              <div class="text-xs text-gray-500">
                {{ agent.role || '未指定' }}
              </div>
            </div>
          </div>
          <div class="flex items-center gap-1">
            <el-tag
              size="small"
              :type="(agent.status ? statusColors[agent.status] : 'warning') as any"
              class="!text-xs !px-2 !py-0 !h-5"
            >
              {{ getStatusText(agent.status || 'connecting') }}
            </el-tag>
            <el-tooltip v-if="agent.status === 'running'" content="中断此Agent" placement="top" :show-after="300">
              <el-button
                type="danger"
                size="small"
                class="!px-2 !py-1 !h-7 !w-auto min-w-[32px] border-0 bg-red-500 hover:bg-red-600 text-white shadow-sm hover:shadow transition-all duration-200 transform hover:scale-105 active:scale-95"
                title="中断此Agent"
                @click.stop="chatStore.sendAbort(agent.agent_id)"
              >
                <span class="text-xs font-medium">停止</span>
              </el-button>
            </el-tooltip>
          </div>
        </div>

        <!-- 描述 -->
        <p v-if="agent.description" class="text-xs text-gray-600 mb-3 line-clamp-2 leading-relaxed">
          {{ agent.description }}
        </p>

        <!-- LLM 统计信息 -->
        <div class="bg-gradient-to-r from-gray-50 to-blue-50 rounded-lg p-2.5 border border-gray-100">
          <div class="grid grid-cols-2 gap-2 text-xs stats-grid">
            <!-- 调用次数 -->
            <div class="flex items-center gap-1.5">
              <div class="p-1 bg-blue-100 rounded">
                <el-icon :size="12" class="text-blue-600">
                  <ChatDotRound />
                </el-icon>
              </div>
              <div class="flex flex-col">
                <span class="text-gray-500 text-[10px]">调用次数</span>
                <span class="font-semibold text-blue-700">{{ agent.total_llm_calls || 0 }}</span>
              </div>
            </div>

            <!-- 上下文长度 -->
            <div v-if="agent.last_context_length !== undefined" class="flex items-center gap-1.5">
              <div class="p-1 bg-purple-100 rounded">
                <el-icon :size="12" class="text-purple-600">
                  <Document />
                </el-icon>
              </div>
              <div class="flex flex-col">
                <span class="text-gray-500 text-[10px]">上下文</span>
                <span class="font-semibold text-purple-700">{{ agent.last_context_length || 0 }}</span>
              </div>
            </div>

            <!-- Token 输入 -->
            <div class="flex items-center gap-1.5">
              <div class="p-1 bg-green-100 rounded">
                <el-icon :size="12" class="text-green-600">
                  <Download />
                </el-icon>
              </div>
              <div class="flex flex-col">
                <span class="text-gray-500 text-[10px]">输入 Token</span>
                <span class="font-semibold text-green-700">{{ (agent.total_input_tokens || 0).toLocaleString() }}</span>
              </div>
            </div>

            <!-- Token 输出 -->
            <div class="flex items-center gap-1.5">
              <div class="p-1 bg-orange-100 rounded">
                <el-icon :size="12" class="text-orange-600">
                  <Upload />
                </el-icon>
              </div>
              <div class="flex flex-col">
                <span class="text-gray-500 text-[10px]">输出 Token</span>
                <span class="font-semibold text-orange-700">{{
                  (agent.total_output_tokens || 0).toLocaleString()
                }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 无Agent提示 -->
      <div v-if="agents.length === 0 && !loading" class="text-center py-8 text-gray-500">
        <el-icon :size="32" class="mb-2">
          <User />
        </el-icon>
        <p>暂无Agent</p>
        <p v-if="!chatStore.sessionId" class="text-xs mt-1">请先进入一个会话</p>
      </div>
    </div>
  </div>

  <!-- Agent配置详情弹窗 -->
  <el-dialog
    v-model="showConfigDialog"
    :title="`Agent 配置详情 - ${selectedAgent?.name || '未知'}`"
    :width="chatStore.isMobile ? '100%' : '700px'"
    :fullscreen="chatStore.isMobile"
    :close-on-click-modal="false"
    class="agent-config-dialog"
  >
    <!-- 刷新配置按钮 -->
    <div v-if="selectedAgent" class="flex items-center gap-2 mb-4">
      <el-button size="small" :icon="Refresh" :loading="configLoading" @click="refreshConfig"> 刷新配置 </el-button>
      <el-tag v-if="selectedAgentConfig" size="small" type="success"> 已加载 </el-tag>
    </div>

    <!-- 加载状态 -->
    <div v-if="configLoading" class="text-center py-8 text-gray-500">
      <el-icon :size="32" class="mb-2 animate-spin">
        <Loading />
      </el-icon>
      <p>正在获取配置信息...</p>
      <p class="text-xs mt-1">请稍候</p>
    </div>

    <!-- JSON配置信息展示 -->
    <div v-else-if="selectedAgentConfig" class="space-y-4 max-h-[60vh] overflow-y-auto agent-config-content">
      <!-- LLM 提供商和模型选择 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-purple-500">
            <Setting />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">LLM 配置</span>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-gray-600 mb-1">Provider</label>
            <el-select
              v-model="selectedProvider"
              placeholder="选择 LLM 提供商"
              size="small"
              style="width: 100%"
              @change="handleProviderChange"
            >
              <el-option v-for="p in availableProviders" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">Model</label>
            <el-select
              v-model="selectedModel"
              placeholder="选择模型"
              size="small"
              style="width: 100%"
              :disabled="!selectedProvider"
            >
              <el-option v-for="m in availableModels" :key="m.id" :label="m.name" :value="m.id" />
            </el-select>
          </div>
        </div>
      </div>

      <!-- 基本信息 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-blue-500">
            <UserFilled />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">基本信息</span>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-gray-600 mb-1">Name</label>
            <el-input v-model="configForm.name" size="small" placeholder="Agent 名称" />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">Role</label>
            <el-input v-model="configForm.role" size="small" placeholder="角色标识" />
          </div>
        </div>
      </div>

      <!-- 工具与技能 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-cyan-500">
            <Tools />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">工具与技能</span>
        </div>
        <div class="space-y-3">
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs text-gray-600">Tools</label>
              <div class="flex gap-1">
                <el-button size="small" link type="primary" @click="configForm.tools = [...availableTools]">全选</el-button>
                <el-button size="small" link @click="configForm.tools = []">全不选</el-button>
              </div>
            </div>
            <el-select
              v-model="configForm.tools"
              multiple
              filterable
              allow-create
              default-first-option
              :reserve-keyword="false"
              size="small"
              style="width: 100%"
              placeholder="选择或输入工具名称"
            >
              <el-option v-for="t in availableTools" :key="t" :label="t" :value="t" />
            </el-select>
          </div>
          <div>
            <div class="flex items-center justify-between mb-1">
              <label class="block text-xs text-gray-600">Skills</label>
              <div class="flex gap-1">
                <el-button size="small" link type="primary" @click="configForm.skills = [...availableSkills]">全选</el-button>
                <el-button size="small" link @click="configForm.skills = []">全不选</el-button>
              </div>
            </div>
            <el-select
              v-model="configForm.skills"
              multiple
              filterable
              allow-create
              default-first-option
              :reserve-keyword="false"
              size="small"
              style="width: 100%"
              placeholder="选择或输入技能名称"
            >
              <el-option v-for="s in availableSkills" :key="s" :label="s" :value="s" />
            </el-select>
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">MCP Servers（JSON）</label>
            <el-input
              v-model="configForm.mcp_servers"
              type="textarea"
              :rows="3"
              placeholder="[]"
              class="config-editor"
            />
          </div>
        </div>
      </div>

      <!-- 行为开关 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-purple-500">
            <Setting />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">行为开关</span>
        </div>
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">Interactive</span>
            <el-switch v-model="configForm.interactive" size="small" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">Save History</span>
            <el-switch v-model="configForm.save_history" size="small" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">启用上下文压缩</span>
            <el-switch v-model="configForm.enable_context_compression" size="small" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">快照跟踪（undo 恢复文件）</span>
            <el-switch v-model="configForm.enable_snapshot_tracking" size="small" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">Bash 安全代码检查</span>
            <el-switch v-model="configForm.bash_security_check" size="small" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">工具执行方式</span>
            <el-select v-model="configForm.tool_execution_mode" size="small" style="width: 140px" clearable placeholder="全局">
              <el-option label="Parallel" value="parallel" />
              <el-option label="Serial" value="serial" />
            </el-select>
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">最大并行工具数</span>
            <el-input-number v-model="configForm.max_parallel_tools" size="small" :min="1" :max="50" :controls="false" style="width: 100px" placeholder="全局" />
          </div>
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">Skill 加载模式</span>
            <el-select v-model="configForm.skill_loading_mode" size="small" style="width: 140px">
              <el-option label="Eager" value="eager" />
              <el-option label="Lazy" value="lazy" />
            </el-select>
          </div>
        </div>
      </div>

      <!-- 运行环境 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-green-500">
            <Connection />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">运行环境</span>
        </div>
        <div class="space-y-3">
          <div>
            <label class="block text-xs text-gray-600 mb-1">Workspace</label>
            <el-input v-model="configForm.workspace" size="small" placeholder="工作空间路径" />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">System Prompt Template</label>
            <el-input v-model="configForm.system_prompt_template" type="textarea" :rows="6" />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">Environment</label>
            <el-input v-model="configForm.environment" type="textarea" :rows="3" />
          </div>
        </div>
      </div>

      <!-- 持久化记忆配置 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-red-500">
            <Document />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">持久化记忆配置</span>
        </div>
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs text-gray-600">自动提取 (Auto Extract)</span>
            <el-switch v-model="configForm.persistent_memory_config.auto_extract" size="small" />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3 mt-2">
          <div>
            <label class="block text-xs text-gray-600 mb-1">最小消息数(初始化)</label>
            <el-input-number
              v-model="configForm.persistent_memory_config.minimum_messages_to_init"
              size="small"
              :min="0"
              style="width: 100%"
            />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">更新间隔消息数</label>
            <el-input-number
              v-model="configForm.persistent_memory_config.minimum_messages_between_update"
              size="small"
              :min="0"
              style="width: 100%"
            />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">更新Step数</label>
            <el-input-number
              v-model="configForm.persistent_memory_config.steps_between_updates"
              size="small"
              :min="0"
              style="width: 100%"
            />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">新鲜度告警天数</label>
            <el-input-number
              v-model="configForm.persistent_memory_config.freshness_warning_days"
              size="small"
              :min="0"
              style="width: 100%"
            />
          </div>
        </div>
      </div>

      <!-- 上下文压缩配置 -->
      <div v-if="selectedAgentConfig.config_content" class="bg-gray-50 p-3 rounded border">
        <div class="flex items-center gap-2 mb-3">
          <el-icon :size="16" class="text-indigo-500">
            <Upload />
          </el-icon>
          <span class="text-sm font-medium text-gray-700">上下文压缩配置</span>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-gray-600 mb-1">压缩策略</label>
            <el-select
              v-model="configForm.compact_config.strategy"
              size="small"
              style="width: 100%"
            >
              <el-option label="会话记忆提取 (session_memory)" value="session_memory" />
              <el-option label="滑动窗口 (sliding_window)" value="sliding_window" />
            </el-select>
          </div>
          <div v-if="configForm.compact_config.strategy === 'sliding_window'">
            <label class="block text-xs text-gray-600 mb-1">滑动窗口保留 Turn 数</label>
            <el-input-number
              v-model="configForm.compact_config.sliding_window_turns"
              size="small"
              :min="1"
              style="width: 100%"
            />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">触发截断 Token 阈值</label>
            <el-input-number
              v-model="configForm.compact_config.session_trunc_threshold"
              size="small"
              :min="0"
              style="width: 100%"
            />
          </div>
          <div>
            <label class="block text-xs text-gray-600 mb-1">截断百分比</label>
            <el-input-number
              v-model="configForm.compact_config.session_trunc_percentage"
              size="small"
              :min="0"
              :max="1"
              :step="0.1"
              style="width: 100%"
            />
          </div>
          <div v-if="configForm.compact_config.strategy !== 'sliding_window'">
            <label class="block text-xs text-gray-600 mb-1">保留最近 Step 数</label>
            <el-input-number
              v-model="configForm.compact_config.keep_steps"
              size="small"
              :min="1"
              style="width: 100%"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- 无配置信息提示 -->
    <div v-else class="text-center py-8 text-gray-500">
      <el-icon :size="32" class="mb-2">
        <Setting />
      </el-icon>
      <p>暂无配置信息</p>
      <p class="text-xs mt-1">请选择一个Agent查看配置</p>
    </div>

    <!-- 弹窗底部按钮 -->
    <template #footer>
      <div class="flex justify-end gap-2">
        <el-button size="small" @click="closeConfigDialog"> 关闭 </el-button>
        <el-button type="primary" size="small" :loading="saving" :disabled="!selectedAgentConfig" @click="saveConfig">
          保存
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.animate-spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.overflow-y-auto::-webkit-scrollbar {
  width: 4px;
}

.stats-grid {
  grid-template-columns: 1fr 1fr !important;
}

.overflow-y-auto::-webkit-scrollbar-track {
  background: #f1f1f1;
  border-radius: 3px;
}

.overflow-y-auto::-webkit-scrollbar-thumb {
  background: #c1c1c1;
  border-radius: 3px;
}

.overflow-y-auto::-webkit-scrollbar-thumb:hover {
  background: #a8a8a8;
}

:deep(.agent-config-dialog) {
  max-height: 80vh;
}

:deep(.agent-config-dialog .el-dialog__body) {
  padding: 20px;
}

/* 移动端优化 */
@media (max-width: 768px) {
  :deep(.agent-config-dialog) {
    margin: 0 !important;
    border-radius: 0 !important;
    width: 100% !important;
    max-height: 100vh;
    overflow: hidden;
  }

  :deep(.agent-config-dialog .el-dialog__header) {
    padding: 16px 20px;
    margin: 0;
    border-bottom: 1px solid var(--el-border-color-light);
  }

  :deep(.agent-config-dialog .el-dialog__title) {
    font-size: 18px;
    font-weight: 600;
  }

  :deep(.agent-config-dialog .el-dialog__body) {
    padding: 16px 20px !important;
    overflow-y: auto;
    flex: 1;
    max-height: calc(100vh - 120px);
  }

  :deep(.agent-config-dialog .el-dialog__footer) {
    padding: 12px 20px;
    border-top: 1px solid var(--el-border-color-light);
  }

  :deep(.agent-config-dialog pre) {
    font-size: 12px;
    line-height: 1.4;
  }
}

/* iOS Safari 会对获得焦点的 <16px 表单控件（input/textarea/select）自动放大页面。
   断点与 isMobile（<1024px）保持一致，覆盖 iPhone 竖屏和横屏。
   弹窗内所有表单控件统一提升到 16px：包括 size="small" 的输入框/下拉框/数字框，
   以及 .config-editor 中字体为 12px 的等宽 textarea。
   这里以组件模板中的 .agent-config-content（带 scopeId）作为 :deep 前缀，
   因为 el-dialog 是 teleport 到 body 的子组件，其内部节点不带本组件的 scopeId。 */
@media (max-width: 1024px) {
  .agent-config-content :deep(.el-input__inner),
  .agent-config-content :deep(.el-textarea__inner),
  .agent-config-content :deep(.el-select__wrapper),
  .agent-config-content :deep(.el-select__input),
  .agent-config-content :deep(.el-select__placeholder),
  .agent-config-content :deep(.el-select__selected-item) {
    font-size: 16px;
  }
}

/* 配置编辑器样式 */
.config-editor :deep(.el-textarea__inner) {
  font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  min-height: 200px;
  background-color: #1e1e2e;
  color: #cdd6f4;
  border: 1px solid #45475a;
  border-radius: 6px;
  padding: 12px;
  tab-size: 2;
}

.config-editor :deep(.el-textarea__inner:focus) {
  border-color: #89b4fa;
  box-shadow: 0 0 0 1px #89b4fa;
}

/* 下拉选择框样式 */
:deep(.el-select) {
  --el-select-border-color-hover: #89b4fa;
  --el-select-input-focus-border-color: #89b4fa;
}
</style>
