// Settings slice: host config operations plus the C14 display-mode bridge.
import { ref } from 'vue'
import type { Ref } from 'vue'
import type { GeneralConfig, LLMWireConfig, McpConfig, ToolPermissionConfig } from '@broca/protocol'
import { useCtx } from './context.ts'
import { readDisplayMode, writeDisplayMode } from './preferences.ts'
import type { DisplayMode } from './preferences.ts'

/**
 * 保存选项。
 *
 * `quiet`：不弹成功/失败 toast。设置面板改成自动保存后由**面板自己**弹提示
 * （它知道是哪个 tab、能按面板做频率去重），store 再弹一遍就是双份。
 */
export interface SaveOptions {
  quiet?: boolean
}

export interface SettingsSlice {
  displayMode: Ref<DisplayMode>
  generalConfig: Ref<GeneralConfig | null>
  llmConfig: Ref<LLMWireConfig | null>
  toolPermission: Ref<ToolPermissionConfig | null>
  mcpConfig: Ref<McpConfig | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  /** 最近一次保存失败的原因（成功即清空）。 */
  lastError: Ref<string | null>
  loadDisplayMode(sessionId: string): DisplayMode
  setDisplayMode(sessionId: string, mode: DisplayMode): void
  fetchGeneralConfig(): Promise<void>
  saveGeneralConfig(config: GeneralConfig, options?: SaveOptions): Promise<void>
  fetchLLMConfig(): Promise<void>
  saveLLMConfig(config: LLMWireConfig, options?: SaveOptions): Promise<void>
  fetchToolPermission(): Promise<void>
  saveToolPermission(config: ToolPermissionConfig, options?: SaveOptions): Promise<void>
  fetchMcpConfig(): Promise<void>
  saveMcpConfig(config: McpConfig, options?: SaveOptions): Promise<void>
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
  const lastError = ref<string | null>(null)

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

  /**
   * 保存一份服务端配置。
   *
   * 失败时**必须抛出**：调用方（设置面板）要据此把状态显示成「保存失败」并保持
   * dirty，让下一次编辑自动重试。此前这里吞掉异常只弹一句通用 toast，面板照样
   * 把基线推进、显示「已保存」—— 用户以为存住了，实际没有。
   */
  async function save(
    op: Parameters<typeof ctx.apiClient.call>[0],
    config: unknown,
    options: SaveOptions = {},
  ): Promise<void> {
    saving.value = true
    try {
      await ctx.apiClient.call(op, config as never)
      lastError.value = null
      if (!options.quiet) ctx.feedback.info('配置已保存')
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : ''
      lastError.value = detail ? detail.slice(1) : '保存配置失败'
      if (!options.quiet) ctx.feedback.error('保存配置失败')
      throw error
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
    lastError,
    loadDisplayMode,
    setDisplayMode,
    fetchGeneralConfig: () =>
      load<GeneralConfig>('getGeneralConfig', (v) => {
        generalConfig.value = v
      }),
    saveGeneralConfig: (config, options) => save('saveGeneralConfig', { config }, options),
    fetchLLMConfig: () =>
      load<LLMWireConfig>('getLLMConfig', (v) => {
        llmConfig.value = v
      }),
    saveLLMConfig: (config, options) => save('saveLLMConfig', { config }, options),
    fetchToolPermission: () =>
      load<ToolPermissionConfig>('getToolPermissionConfig', (v) => {
        toolPermission.value = v
      }),
    saveToolPermission: (config, options) => save('saveToolPermissionConfig', { config }, options),
    fetchMcpConfig: () =>
      load<McpConfig>('getMcpConfig', (v) => {
        mcpConfig.value = v
      }),
    saveMcpConfig: (config, options) => save('saveMcpConfig', { config }, options),
  }
}
