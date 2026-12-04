<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { UiButton, UiDialog, UiInput, UiInputNumber, UiSelect, UiSwitch } from '@broca/ui'
import { usePlatform, type ApiClient } from '@broca/protocol'

/**
 * Shared Agent configuration dialog (aligned with the `main` branch's rich form):
 * LLM provider/model, 基本信息, 工具与技能 + MCP, 行为开关, 运行环境, 持久化记忆配置,
 * 上下文压缩配置. The dialog self-fetches via the protocol op table
 * (getAgentConfig / getLLMProviders / getLLMModels / getAvailableTools /
 * getAvailableSkills) so behaviour is identical on Web + VS Code; `apiClient` can
 * still be injected for tests.
 *
 * `workspace` 由宿主透传（Web 取会话 workspace，VS Code 再回退到当前打开文件夹），
 * 少了它会看不到 workspace 级自定义工具与 skill —— 详见 prop 注释。
 */
export interface AgentConfigForm {
  name: string
  role: string
  server_url: string
  provider: string
  model: string
  tools: string[]
  skills: string[]
  mcp_servers: string
  interactive: boolean
  save_history: boolean
  enable_context_compression: boolean
  enable_snapshot_tracking: boolean
  bash_security_check: boolean
  tool_execution_mode: string
  max_parallel_tools: number | null
  skill_loading_mode: string
  environment: string
  system_prompt_template: string
  persistent_memory_config: {
    auto_extract: boolean
    minimum_messages_to_init: number | null
    minimum_messages_between_update: number | null
    steps_between_updates: number | null
    freshness_warning_days: number | null
  }
  compact_config: {
    strategy: string
    sliding_window_turns: number | null
    session_trunc_threshold: number | null
    session_trunc_percentage: number | null
    keep_steps: number | null
  }
}

const props = withDefaults(
  defineProps<{
    visible: boolean
    sessionId: string
    agentId: string
    agentName?: string
    /** Optional initial config (used as fallback before/without a successful fetch). */
    config?: Partial<AgentConfigForm>
    /** Optional override; falls back to usePlatform().apiClient when provided. */
    apiClient?: ApiClient
    /**
     * 共享保存入口（两端都传 `shell.saveAgentConfig`）。用 prop 而不是只靠
     * `emit('save')`：VS Code 外壳用 `v-if` 控制弹窗，关闭会让组件立刻卸载，
     * 必须能 await 这次保存并只在成功后关闭。未传时保留 emit 以兼容独立使用。
     */
    saveHandler?: (payload: {
      sessionId: string
      agentId: string
      config: Record<string, unknown>
    }) => Promise<boolean | void> | boolean | void
    /**
     * 当前会话的 workspace。**必须传**，否则工具/skill 列表只剩内置与全局的那批：
     * 后端 `/tools` 只有带 `workspace` 才扫描 `{workspace}/.broca/tools.py`，
     * `/skills` 只有带 `workspace` 才并入 `{workspace}/skills` 与 `{workspace}/.agents/skills`
     * （见 `broca-web/backend/app/api/tools.py` / `skills.py`）。重构前 Web 的
     * `AgentSidebar` 与 VS Code 的 `resolveConfigWorkspace` 都解析过这段，收口时漏了。
     */
    workspace?: string
  }>(),
  { agentName: '', config: () => ({}), apiClient: undefined, saveHandler: undefined, workspace: '' },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  close: []
  save: [payload: { sessionId: string; agentId: string; config: Record<string, unknown> }]
}>()

function resolveApi(): ApiClient | null {
  if (props.apiClient) return props.apiClient
  try {
    return usePlatform().apiClient
  } catch {
    return null
  }
}

function defaultForm(): AgentConfigForm {
  return {
    name: '',
    role: '',
    server_url: '',
    provider: '',
    model: '',
    tools: [],
    skills: [],
    mcp_servers: '',
    interactive: true,
    save_history: true,
    enable_context_compression: false,
    enable_snapshot_tracking: true,
    bash_security_check: true,
    tool_execution_mode: '',
    max_parallel_tools: null,
    skill_loading_mode: 'eager',
    environment: '',
    system_prompt_template: '',
    persistent_memory_config: {
      auto_extract: false,
      minimum_messages_to_init: null,
      minimum_messages_between_update: null,
      steps_between_updates: null,
      freshness_warning_days: null,
    },
    compact_config: {
      strategy: 'session_memory',
      sliding_window_turns: 1,
      session_trunc_threshold: 250000,
      session_trunc_percentage: 0.5,
      keep_steps: 5,
    },
  }
}

const form = reactive<AgentConfigForm>(defaultForm())
const rawConfig = ref<Record<string, unknown>>({})
const availableTools = ref<string[]>([])
const availableSkills = ref<string[]>([])
const availableProviders = ref<Array<{ id: string; name: string }>>([])
const availableModels = ref<Array<{ id: string; name: string }>>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')

const providerOptions = computed(() =>
  availableProviders.value.map((p) => ({ label: p.name, value: p.id, disabled: false })),
)
const modelOptions = computed(() => availableModels.value.map((m) => ({ label: m.name, value: m.id, disabled: false })))

const TOOL_EXEC_OPTIONS = [
  { label: 'Parallel', value: 'parallel', disabled: false },
  { label: 'Serial', value: 'serial', disabled: false },
]
const SKILL_MODE_OPTIONS = [
  { label: 'Eager', value: 'eager', disabled: false },
  { label: 'Lazy', value: 'lazy', disabled: false },
]
const STRATEGY_OPTIONS = [
  { label: '会话记忆提取 (session_memory)', value: 'session_memory', disabled: false },
  { label: '滑动窗口 (sliding_window)', value: 'sliding_window', disabled: false },
]

function csvToList(value: unknown): string[] {
  if (Array.isArray(value)) return [...value] as string[]
  if (value === undefined || value === null || value === '') return []
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function applyFromConfig(content: Record<string, unknown> | undefined | null): void {
  const c = (content ?? {}) as Record<string, unknown>
  rawConfig.value = { ...c }
  const d = defaultForm()
  form.name = (c.name as string) ?? d.name
  form.role = (c.role as string) ?? d.role
  form.server_url = (c.server_url as string) ?? d.server_url
  form.provider = (c.provider as string) ?? d.provider
  form.model = (c.model as string) ?? d.model
  form.tools = csvToList(c.tools)
  form.skills = c.skills === 'all' ? ['all'] : csvToList(c.skills)
  form.mcp_servers = c.mcp_servers !== undefined && c.mcp_servers !== null ? JSON.stringify(c.mcp_servers, null, 2) : ''
  form.interactive = (c.interactive as boolean) ?? d.interactive
  form.save_history = (c.save_history as boolean) ?? d.save_history
  form.enable_context_compression = (c.enable_context_compression as boolean) ?? d.enable_context_compression
  form.enable_snapshot_tracking = (c.enable_snapshot_tracking as boolean) ?? d.enable_snapshot_tracking
  form.bash_security_check = (c.bash_security_check as boolean) ?? d.bash_security_check
  form.tool_execution_mode = (c.tool_execution_mode as string) ?? d.tool_execution_mode
  form.max_parallel_tools = (c.max_parallel_tools as number) ?? d.max_parallel_tools
  form.skill_loading_mode = (c.skill_loading_mode as string) ?? d.skill_loading_mode
  form.environment = (c.environment as string) ?? d.environment
  form.system_prompt_template = (c.system_prompt_template as string) ?? d.system_prompt_template
  form.persistent_memory_config = {
    ...d.persistent_memory_config,
    ...((c.persistent_memory_config as Partial<AgentConfigForm['persistent_memory_config']>) ?? {}),
  }
  form.compact_config = {
    ...d.compact_config,
    ...((c.compact_config as Partial<AgentConfigForm['compact_config']>) ?? {}),
  }
}

async function loadModels(provider: string): Promise<void> {
  const api = resolveApi()
  if (!api || !provider) {
    availableModels.value = []
    return
  }
  const requested = provider
  try {
    const result = await api.call('getLLMModels', { provider })
    // 慢响应：用户已经切到别的提供商时丢弃，否则会覆盖新 provider 的模型列表/回填。
    if (form.provider !== requested) return
    availableModels.value = Array.isArray(result) ? result : []
    // 只有一个可选模型时直接回填，用户不用再多点一次下拉。
    const [only] = availableModels.value
    if (availableModels.value.length === 1 && only) form.model = String(only.id)
  } catch {
    availableModels.value = []
  }
}

async function loadAll(): Promise<void> {
  const api = resolveApi()
  applyFromConfig(props.config as Record<string, unknown>)
  if (!api) return
  loading.value = true
  error.value = ''
  // 空白串等价于「没有 workspace」：后端把 `?workspace=` 当成 falsy 处理，这里统一成 undefined，
  // 免得 URL 上挂一个空参（也让调用断言只有一种形态）。
  const workspace = (props.workspace || '').trim() || undefined
  try {
    const [cfg, providers, toolsRes, skillsRes] = await Promise.all([
      api.call('getAgentConfig', { session_id: props.sessionId, agent_id: props.agentId }),
      api.call('getLLMProviders', undefined),
      api.call('getAvailableTools', { workspace }),
      api.call('getAvailableSkills', { workspace }),
    ])
    availableProviders.value = providers ?? []
    availableTools.value = toolsRes.tools ?? []
    availableSkills.value = skillsRes.skills ?? []
    const content = (cfg as { config_content?: Record<string, unknown> })?.config_content
    if (content) applyFromConfig(content)
    // `skills: "all"` 是后端的哨兵值（表示全部技能）。展开成具体技能列表，
    // 这样多选框里能直接看出"哪些技能已选"，保存时再折回 "all"（见 buildConfigContent）。
    if (form.skills.length === 1 && form.skills[0] === 'all' && availableSkills.value.length) {
      form.skills = [...availableSkills.value]
    }
    if (form.provider) await loadModels(form.provider)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  if (props.visible) void loadAll()
})
watch(
  () => props.visible,
  (open) => {
    if (open) void loadAll()
  },
)

function onProviderChange(value: unknown): void {
  form.provider = value === undefined || value === null ? '' : String(value)
  form.model = ''
  void loadModels(form.provider)
}

/** 选中了全部可用技能（或仍是 'all' 哨兵）→ 保存时写回 'all'，保持"跟随全部技能"的语义。 */
function isAllSkillsSelected(): boolean {
  if (form.skills.length === 1 && form.skills[0] === 'all') return true
  const list = availableSkills.value
  if (!list.length) return false
  return list.length === form.skills.length && list.every((skill) => form.skills.includes(skill))
}

function buildConfigContent(): Record<string, unknown> {
  const original = { ...rawConfig.value }
  let mcpServers: unknown
  const mcpStr = (form.mcp_servers || '').trim()
  if (mcpStr) {
    try {
      mcpServers = JSON.parse(mcpStr)
    } catch {
      mcpServers = original.mcp_servers
    }
  }
  const content: Record<string, unknown> = {
    ...original,
    name: form.name.trim(),
    role: form.role,
    server_url: form.server_url,
    tools: [...form.tools],
    skills: isAllSkillsSelected() ? 'all' : form.skills.join(','),
    interactive: form.interactive,
    save_history: form.save_history,
    enable_context_compression: form.enable_context_compression,
    enable_snapshot_tracking: form.enable_snapshot_tracking,
    bash_security_check: form.bash_security_check,
    tool_execution_mode: form.tool_execution_mode || undefined,
    max_parallel_tools: form.max_parallel_tools || undefined,
    skill_loading_mode: form.skill_loading_mode,
    environment: form.environment,
    system_prompt_template: form.system_prompt_template,
    persistent_memory_config: { ...form.persistent_memory_config },
    compact_config: { ...form.compact_config },
  }
  if (mcpServers !== undefined) content.mcp_servers = mcpServers
  else delete content.mcp_servers
  if (form.provider) content.provider = form.provider
  if (form.model) content.model = form.model
  return content
}

function close(): void {
  emit('update:visible', false)
  emit('close')
}

async function submit(): Promise<void> {
  if (!form.name.trim()) {
    error.value = 'Agent name is required.'
    return
  }
  error.value = ''
  saving.value = true
  const payload = { sessionId: props.sessionId, agentId: props.agentId, config: buildConfigContent() }
  try {
    if (props.saveHandler) {
      // 只有保存真正成功才关闭：Web/VS Code 共用同一个 handler，失败时弹窗保持打开，
      // 用户能看到错误提示并重试（否则 VS Code 里表现为「点了保存什么都没发生」）。
      const result = await props.saveHandler(payload)
      if (result === false) {
        error.value = '保存配置失败，请重试。'
        return
      }
    } else {
      emit('save', payload)
    }
    close()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog
    :model-value="visible"
    :title="`Agent 配置详情 - ${agentName || agentId}`"
    width="700px"
    data-testid="agent-config-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div v-if="loading" class="broca-agent-config__loading">正在获取配置信息…</div>
    <p v-else-if="error" class="broca-agent-config__error" role="alert">{{ error }}</p>

    <div v-if="!loading" class="broca-agent-config">
      <!-- LLM 配置 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(168, 85, 247, 0.14)">⚙️</span>LLM 配置
        </h4>
        <div class="broca-agent-config__grid">
          <label class="broca-agent-config__field"
            >Provider
            <UiSelect
              :model-value="form.provider"
              :options="providerOptions"
              size="small"
              filterable
              placeholder="选择 LLM 提供商"
              data-testid="config-provider"
              @update:model-value="onProviderChange"
            />
          </label>
          <label class="broca-agent-config__field"
            >Model
            <UiSelect
              :model-value="form.model"
              :options="modelOptions"
              size="small"
              filterable
              placeholder="选择模型"
              :disabled="!form.provider"
              data-testid="config-model"
              @update:model-value="(v) => (form.model = v == null ? '' : String(v))"
            />
          </label>
        </div>
      </section>

      <!-- 基本信息 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(59, 130, 246, 0.14)">👤</span>基本信息
        </h4>
        <div class="broca-agent-config__grid">
          <label class="broca-agent-config__field"
            >Name
            <UiInput
              :model-value="form.name"
              placeholder="Agent 名称"
              size="small"
              readonly
              data-testid="config-name"
            />
          </label>
          <label class="broca-agent-config__field"
            >Role
            <UiInput :model-value="form.role" placeholder="角色标识" size="small" readonly data-testid="config-role" />
          </label>
        </div>
      </section>

      <!-- 工具与技能 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(6, 182, 212, 0.14)">🛠️</span>工具与技能
        </h4>
        <div class="broca-agent-config__stack">
          <div class="broca-agent-config__field">
            <div class="broca-agent-config__label-row">
              <span>Tools</span>
              <span class="broca-agent-config__links">
                <UiButton size="small" text @click="form.tools = [...availableTools]">全选</UiButton>
                <UiButton size="small" text @click="form.tools = []">全不选</UiButton>
              </span>
            </div>
            <UiSelect
              :model-value="form.tools"
              :options="availableTools"
              multiple
              filterable
              size="small"
              placeholder="选择或输入工具名称"
              data-testid="config-tools"
              @update:model-value="(v) => (form.tools = (v as unknown as string[]) ?? [])"
            />
          </div>
          <div class="broca-agent-config__field">
            <div class="broca-agent-config__label-row">
              <span>Skills</span>
              <span class="broca-agent-config__links">
                <UiButton size="small" text @click="form.skills = [...availableSkills]">全选</UiButton>
                <UiButton size="small" text @click="form.skills = []">全不选</UiButton>
              </span>
            </div>
            <UiSelect
              :model-value="form.skills"
              :options="availableSkills"
              multiple
              filterable
              size="small"
              placeholder="选择或输入技能名称"
              data-testid="config-skills"
              @update:model-value="(v) => (form.skills = (v as unknown as string[]) ?? [])"
            />
          </div>
          <label class="broca-agent-config__field"
            >MCP Servers（JSON）
            <UiInput
              :model-value="form.mcp_servers"
              type="textarea"
              :rows="3"
              placeholder="[]"
              size="small"
              @update:model-value="form.mcp_servers = String($event)"
            />
          </label>
        </div>
      </section>

      <!-- 行为开关 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(168, 85, 247, 0.14)">🎛️</span>行为开关
        </h4>
        <div class="broca-agent-config__stack">
          <div class="broca-agent-config__row">
            <span>Interactive</span
            ><UiSwitch size="small" :model-value="form.interactive" @update:model-value="form.interactive = $event" />
          </div>
          <div class="broca-agent-config__row">
            <span>Save History</span
            ><UiSwitch size="small" :model-value="form.save_history" @update:model-value="form.save_history = $event" />
          </div>
          <div class="broca-agent-config__row">
            <span>启用上下文压缩</span
            ><UiSwitch
              size="small"
              :model-value="form.enable_context_compression"
              @update:model-value="form.enable_context_compression = $event"
            />
          </div>
          <div class="broca-agent-config__row">
            <span>快照跟踪（undo 恢复文件）</span
            ><UiSwitch
              size="small"
              :model-value="form.enable_snapshot_tracking"
              @update:model-value="form.enable_snapshot_tracking = $event"
            />
          </div>
          <div class="broca-agent-config__row">
            <span>Bash 安全代码检查</span
            ><UiSwitch
              size="small"
              :model-value="form.bash_security_check"
              @update:model-value="form.bash_security_check = $event"
            />
          </div>
          <div class="broca-agent-config__row">
            <span>工具执行方式</span>
            <UiSelect
              :model-value="form.tool_execution_mode"
              :options="TOOL_EXEC_OPTIONS"
              size="small"
              clearable
              placeholder="全局"
              style="width: 140px"
              @update:model-value="(v) => (form.tool_execution_mode = v == null ? '' : String(v))"
            />
          </div>
          <div class="broca-agent-config__row">
            <span>最大并行工具数</span>
            <UiInputNumber
              :model-value="form.max_parallel_tools"
              :min="1"
              :max="50"
              :controls="false"
              size="small"
              placeholder="全局"
              style="width: 80px"
              data-testid="config-max-parallel"
              @update:model-value="form.max_parallel_tools = $event"
            />
          </div>
          <div class="broca-agent-config__row">
            <span>Skill 加载模式</span>
            <UiSelect
              :model-value="form.skill_loading_mode"
              :options="SKILL_MODE_OPTIONS"
              size="small"
              style="width: 140px"
              @update:model-value="(v) => (form.skill_loading_mode = v == null ? 'eager' : String(v))"
            />
          </div>
        </div>
      </section>

      <!-- 运行环境 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(34, 197, 94, 0.14)">🔌</span>运行环境
        </h4>
        <div class="broca-agent-config__stack">
          <label class="broca-agent-config__field"
            >System Prompt Template
            <UiInput
              :model-value="form.system_prompt_template"
              type="textarea"
              :rows="6"
              size="small"
              @update:model-value="form.system_prompt_template = String($event)"
            />
          </label>
          <label class="broca-agent-config__field"
            >Environment
            <UiInput
              :model-value="form.environment"
              type="textarea"
              :rows="3"
              size="small"
              readonly
              data-testid="config-environment"
            />
          </label>
        </div>
      </section>

      <!-- 持久化记忆配置 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(239, 68, 68, 0.14)">🧠</span>持久化记忆配置
        </h4>
        <div class="broca-agent-config__row">
          <span>自动提取 (Auto Extract)</span
          ><UiSwitch
            size="small"
            :model-value="form.persistent_memory_config.auto_extract"
            @update:model-value="form.persistent_memory_config.auto_extract = $event"
          />
        </div>
        <div class="broca-agent-config__grid">
          <label class="broca-agent-config__field"
            >最小消息数(初始化)
            <UiInputNumber
              :model-value="form.persistent_memory_config.minimum_messages_to_init"
              :min="0"
              size="small"
              @update:model-value="form.persistent_memory_config.minimum_messages_to_init = $event"
            />
          </label>
          <label class="broca-agent-config__field"
            >更新间隔消息数
            <UiInputNumber
              :model-value="form.persistent_memory_config.minimum_messages_between_update"
              :min="0"
              size="small"
              @update:model-value="form.persistent_memory_config.minimum_messages_between_update = $event"
            />
          </label>
          <label class="broca-agent-config__field"
            >更新Step数
            <UiInputNumber
              :model-value="form.persistent_memory_config.steps_between_updates"
              :min="0"
              size="small"
              @update:model-value="form.persistent_memory_config.steps_between_updates = $event"
            />
          </label>
          <label class="broca-agent-config__field"
            >新鲜度告警天数
            <UiInputNumber
              :model-value="form.persistent_memory_config.freshness_warning_days"
              :min="0"
              size="small"
              @update:model-value="form.persistent_memory_config.freshness_warning_days = $event"
            />
          </label>
        </div>
      </section>

      <!-- 上下文压缩配置 -->
      <section class="broca-agent-config__section">
        <h4 class="broca-agent-config__section-title">
          <span class="broca-agent-config__chip" style="background: rgba(99, 102, 241, 0.14)">🗜️</span>上下文压缩配置
        </h4>
        <div class="broca-agent-config__grid">
          <label class="broca-agent-config__field"
            >压缩策略
            <UiSelect
              :model-value="form.compact_config.strategy"
              :options="STRATEGY_OPTIONS"
              size="small"
              @update:model-value="(v) => (form.compact_config.strategy = v == null ? 'session_memory' : String(v))"
            />
          </label>
          <label v-if="form.compact_config.strategy === 'sliding_window'" class="broca-agent-config__field"
            >滑动窗口保留 Turn 数
            <UiInputNumber
              :model-value="form.compact_config.sliding_window_turns"
              :min="1"
              size="small"
              @update:model-value="form.compact_config.sliding_window_turns = $event"
            />
          </label>
          <label class="broca-agent-config__field"
            >触发截断 Token 阈值
            <UiInputNumber
              :model-value="form.compact_config.session_trunc_threshold"
              :min="0"
              size="small"
              @update:model-value="form.compact_config.session_trunc_threshold = $event"
            />
          </label>
          <label class="broca-agent-config__field"
            >截断百分比
            <UiInputNumber
              :model-value="form.compact_config.session_trunc_percentage"
              :min="0"
              :max="1"
              :step="0.1"
              size="small"
              @update:model-value="form.compact_config.session_trunc_percentage = $event"
            />
          </label>
          <label v-if="form.compact_config.strategy !== 'sliding_window'" class="broca-agent-config__field"
            >保留最近 Step 数
            <UiInputNumber
              :model-value="form.compact_config.keep_steps"
              :min="1"
              size="small"
              @update:model-value="form.compact_config.keep_steps = $event"
            />
          </label>
        </div>
      </section>
    </div>

    <template #footer>
      <UiButton data-testid="config-cancel" @click="close">关闭</UiButton>
      <UiButton type="primary" data-testid="config-save" :disabled="saving" @click="submit">保存</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-agent-config {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-agent-config__loading {
  padding: var(--broca-space-6);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-agent-config__section {
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface-raised);
}
.broca-agent-config__section-title {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  margin: 0 0 var(--broca-space-2);
  font-size: var(--broca-text-sm);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.broca-agent-config__chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  font-size: 13px;
  line-height: 1;
  flex-shrink: 0;
}
.broca-agent-config__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--broca-space-2);
}
.broca-agent-config__stack {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-agent-config__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-agent-config__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-agent-config__label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.broca-agent-config__links {
  display: flex;
  gap: var(--broca-space-1);
}
.broca-agent-config__error {
  color: var(--broca-color-danger);
}
</style>
