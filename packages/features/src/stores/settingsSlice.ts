// Settings slice: host config operations plus the C14 display-mode bridge.
import { ref } from 'vue'
import type { Ref } from 'vue'
import type { GeneralConfig, LLMWireConfig, McpConfig, ToolPermissionConfig } from '@broca/protocol'
import { useCtx } from './context.ts'
import { readDisplayMode, writeDisplayMode } from './preferences.ts'
import type { DisplayMode } from './preferences.ts'

export interface SettingsSlice {
  displayMode: Ref<DisplayMode>
  generalConfig: Ref<GeneralConfig | null>
  llmConfig: Ref<LLMWireConfig | null>
  toolPermission: Ref<ToolPermissionConfig | null>
  mcpConfig: Ref<McpConfig | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  loadDisplayMode(sessionId: string): DisplayMode
  setDisplayMode(sessionId: string, mode: DisplayMode): void
  fetchGeneralConfig(): Promise<void>
  saveGeneralConfig(config: GeneralConfig): Promise<void>
  fetchLLMConfig(): Promise<void>
  saveLLMConfig(config: LLMWireConfig): Promise<void>
  fetchToolPermission(): Promise<void>
  saveToolPermission(config: ToolPermissionConfig): Promise<void>
  fetchMcpConfig(): Promise<void>
  saveMcpConfig(config: McpConfig): Promise<void>
}

export function createSettingsSlice(): SettingsSlice {
  const ctx = useCtx()
  const displayMode = ref<DisplayMode>('concise')
  const generalConfig = ref<GeneralConfig | null>(null)
  const llmConfig = ref<LLMWireConfig | null>(null)
  const toolPermission = ref<ToolPermissionConfig | null>(null)
  const mcpConfig = ref<McpConfig | null>(null)
  const loading = ref(false)
  const saving = ref(false)

  function loadDisplayMode(sessionId: string): DisplayMode {
    displayMode.value = readDisplayMode(ctx, sessionId)
    return displayMode.value
  }

  function setDisplayMode(sessionId: string, mode: DisplayMode): void {
    displayMode.value = mode
    writeDisplayMode(ctx, sessionId, mode)
  }

  async function load<T>(op: Parameters<typeof ctx.apiClient.call>[0], assign: (value: T) => void): Promise<void> {
    loading.value = true
    try {
      const value = await ctx.apiClient.call(op, undefined as never)
      assign(value as T)
    } catch {
      // Config may be absent on a fresh install; keep last known value.
    } finally {
      loading.value = false
    }
  }

  async function save(op: Parameters<typeof ctx.apiClient.call>[0], config: unknown): Promise<void> {
    saving.value = true
    try {
      await ctx.apiClient.call(op, config as never)
      ctx.feedback.info('配置已保存')
    } catch {
      ctx.feedback.error('保存配置失败')
    } finally {
      saving.value = false
    }
  }

  return {
    displayMode,
    generalConfig,
    llmConfig,
    toolPermission,
    mcpConfig,
    loading,
    saving,
    loadDisplayMode,
    setDisplayMode,
    fetchGeneralConfig: () =>
      load<GeneralConfig>('getGeneralConfig', (v) => {
        generalConfig.value = v
      }),
    saveGeneralConfig: (config) => save('saveGeneralConfig', { config }),
    fetchLLMConfig: () =>
      load<LLMWireConfig>('getLLMConfig', (v) => {
        llmConfig.value = v
      }),
    saveLLMConfig: (config) => save('saveLLMConfig', { config }),
    fetchToolPermission: () =>
      load<ToolPermissionConfig>('getToolPermissionConfig', (v) => {
        toolPermission.value = v
      }),
    saveToolPermission: (config) => save('saveToolPermissionConfig', { config }),
    fetchMcpConfig: () =>
      load<McpConfig>('getMcpConfig', (v) => {
        mcpConfig.value = v
      }),
    saveMcpConfig: (config) => save('saveMcpConfig', { config }),
  }
}
