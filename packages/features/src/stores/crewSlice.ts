// Crew executions + workspace config editor slice. Crew events arrive only on
// the refcounted `crew:<session_id>` subscription (never the chat channel).
import { ref } from 'vue'
import type { Ref } from 'vue'
import type {
  CrewConfigDetail,
  CrewConfigFile,
  CrewExecution,
  CrewListResponse,
  CrewValidateResult,
  Message,
} from '@broca/protocol'
import { crewEvent, crewEventNames, isCrewEventData } from '@broca/protocol'
import { errorText, useCtx } from './context.ts'
import type { RealtimePort, Subscription } from './realtimeSlice.ts'

export interface CrewSlice {
  executions: Ref<CrewExecution[]>
  loading: Ref<boolean>
  total: Ref<number>
  sessionFilter: Ref<string>
  statusFilter: Ref<string>
  detailDrawerVisible: Ref<boolean>
  selectedExecutionId: Ref<string | undefined>
  executionDetail: Ref<CrewExecution | null>
  detailLoading: Ref<boolean>
  submitting: Ref<boolean>
  yamlEditorVisible: Ref<boolean>
  yamlContent: Ref<string>
  validationErrors: Ref<string[]>
  configFiles: Ref<CrewConfigFile[]>
  configFilesLoading: Ref<boolean>
  selectedConfigFile: Ref<CrewConfigDetail | null>
  configDetailLoading: Ref<boolean>
  activeWorkspace: Ref<string>
  currentEditedFilePath: Ref<string>
  currentEditedFilename: Ref<string>
  saving: Ref<boolean>
  fetchExecutions(params?: { session_id?: string; status?: string }): Promise<void>
  fetchDetail(id: string): Promise<CrewExecution | undefined>
  submitCrew(yaml: string, sessionId: string): Promise<unknown>
  submitCrewByPath(path: string, sessionId: string): Promise<unknown>
  validateYaml(yaml: string): Promise<boolean>
  abortExecution(id: string): Promise<void>
  deleteExecution(id: string): Promise<void>
  openDetail(id: string): Promise<void>
  closeDetail(): void
  openYamlEditor(prefilled?: string): void
  closeYamlEditor(): void
  setSessionFilter(value: string): void
  setStatusFilter(value: string): void
  refresh(): Promise<void>
  setActiveWorkspace(workspace: string): void
  fetchConfigFiles(workspace?: string): Promise<void>
  fetchConfigDetail(filename: string, workspace?: string): Promise<CrewConfigDetail | null>
  loadConfigIntoEditor(filename: string, workspace?: string): Promise<void>
  saveConfigFile(content: string): Promise<boolean>
  /** Bind the isolated crew subscription for the active session. */
  bindSession(sessionId: string): Promise<void>
  dispose(): void
}

export function createCrewSlice(realtime: RealtimePort): CrewSlice {
  const ctx = useCtx()
  const executions = ref<CrewExecution[]>([])
  const loading = ref(false)
  const total = ref(0)
  const sessionFilter = ref('')
  const statusFilter = ref('')
  const detailDrawerVisible = ref(false)
  const selectedExecutionId = ref<string | undefined>()
  const executionDetail = ref<CrewExecution | null>(null)
  const detailLoading = ref(false)
  const submitting = ref(false)
  const yamlEditorVisible = ref(false)
  const yamlContent = ref('')
  const validationErrors = ref<string[]>([])
  const configFiles = ref<CrewConfigFile[]>([])
  const configFilesLoading = ref(false)
  const selectedConfigFile = ref<CrewConfigDetail | null>(null)
  const configDetailLoading = ref(false)
  const activeWorkspace = ref('')
  const currentEditedFilePath = ref('')
  const currentEditedFilename = ref('')
  const saving = ref(false)
  let crewSubscriptionHandle: Subscription | undefined
  let boundSession = ''

  const unsubCrewEvent = realtime.on(crewEvent.name, (payload) => {
    const message = payload as Message
    if (!message?.data || !isCrewEventData(message.data)) return
    const record = message.data.payload as Record<string, unknown> | undefined
    const update = (record?.execution ? record.execution : record) as CrewExecution | undefined
    if (!update?.execution_id) return
    /**
     * `deleted` 是唯一的**移除语义**：其余事件（start / progress / complete /
     * error / aborted）都是对已存在行的整行替换。
     *
     * 多端场景（Web 多标签、VS Code 面板同时开同一 session）下，一端删除后如果
     * 不广播、或者广播了却仍按「替换」处理，其它端会留下一条点进去就报
     * 「加载编排详情失败」的僵尸行 —— 而 DB 里其实已经删掉了。
     */
    if (message.data.crew_event === crewEventNames.deleted) {
      const index = executions.value.findIndex((e) => e.execution_id === update.execution_id)
      if (index >= 0) {
        executions.value.splice(index, 1)
        total.value = Math.max(0, total.value - 1)
      }
      if (selectedExecutionId.value === update.execution_id) closeDetail()
      return
    }
    const index = executions.value.findIndex((e) => e.execution_id === update.execution_id)
    if (index >= 0) executions.value.splice(index, 1, update)
    if (selectedExecutionId.value === update.execution_id && executionDetail.value) executionDetail.value = update
  })

  async function bindSession(sessionId: string): Promise<void> {
    if (!sessionId || boundSession === sessionId) return
    await crewSubscriptionHandle?.unsubscribe()
    boundSession = sessionId
    crewSubscriptionHandle = await realtime.subscribeCrew(sessionId)
  }

  async function fetchExecutions(params?: { session_id?: string; status?: string }): Promise<void> {
    loading.value = true
    try {
      const listParams = {
        session_id: params?.session_id ?? (sessionFilter.value || undefined),
        status: params?.status ?? (statusFilter.value || undefined),
      }
      const response: CrewListResponse = await ctx.apiClient.call('list', listParams as { status?: string })
      executions.value = response.executions
      total.value = response.total
    } catch (error) {
      ctx.feedback.error('加载编排列表失败')
      throw error
    } finally {
      loading.value = false
    }
  }

  async function fetchDetail(id: string): Promise<CrewExecution | undefined> {
    detailLoading.value = true
    try {
      executionDetail.value = await ctx.apiClient.call('getDetail', { execution_id: id })
      return executionDetail.value
    } catch (error) {
      ctx.feedback.error('加载编排详情失败')
      executionDetail.value = null
      throw error
    } finally {
      detailLoading.value = false
    }
  }

  async function submit(payload: { yaml_content?: string; yaml_path?: string }, sessionId: string): Promise<unknown> {
    submitting.value = true
    try {
      const result = await ctx.apiClient.call('submit', { ...payload, session_id: sessionId })
      ctx.feedback.info('编排已提交')
      yamlEditorVisible.value = false
      yamlContent.value = ''
      validationErrors.value = []
      await fetchExecutions()
      return result
    } catch (error) {
      ctx.feedback.error(errorText(error, '提交编排失败'))
      throw error
    } finally {
      submitting.value = false
    }
  }

  async function validateYaml(yaml: string): Promise<boolean> {
    try {
      const result: CrewValidateResult = await ctx.apiClient.call('validate', { yaml_content: yaml })
      validationErrors.value = result.errors
      if (result.valid) ctx.feedback.info('配置校验通过')
      else ctx.feedback.warn(`配置有 ${result.error_count} 个错误`)
      return result.valid
    } catch (error) {
      validationErrors.value = [errorText(error, '校验请求失败')]
      return false
    }
  }

  async function abortExecution(id: string): Promise<void> {
    if (!(await ctx.feedback.confirm('确定要中止此编排执行吗？'))) return
    try {
      await ctx.apiClient.call('abort', { execution_id: id })
      ctx.feedback.info('编排已中止')
      await fetchExecutions()
      if (selectedExecutionId.value === id) await fetchDetail(id)
    } catch (error) {
      ctx.feedback.error(`中止编排失败: ${errorText(error)}`)
    }
  }

  async function deleteExecution(id: string): Promise<void> {
    if (!(await ctx.feedback.confirm('确定要删除此编排执行记录吗？'))) return
    try {
      await ctx.apiClient.call('delete', { execution_id: id })
      ctx.feedback.info('编排已删除')
      executions.value = executions.value.filter((e) => e.execution_id !== id)
      if (selectedExecutionId.value === id) closeDetail()
    } catch (error) {
      ctx.feedback.error(`删除编排失败: ${errorText(error)}`)
    }
  }

  function closeDetail(): void {
    detailDrawerVisible.value = false
    selectedExecutionId.value = undefined
    setTimeout(() => {
      if (!detailDrawerVisible.value) executionDetail.value = null
    }, 300)
  }

  async function fetchConfigFiles(workspace?: string): Promise<void> {
    const ws = workspace || activeWorkspace.value
    if (!ws) {
      configFiles.value = []
      return
    }
    configFilesLoading.value = true
    try {
      const response = await ctx.apiClient.call('listConfigs', { workspace: ws })
      configFiles.value = response.configs
      activeWorkspace.value = ws
    } catch {
      configFiles.value = [] // workspace may not have crew_configs yet
    } finally {
      configFilesLoading.value = false
    }
  }

  async function fetchConfigDetail(filename: string, workspace?: string): Promise<CrewConfigDetail | null> {
    const ws = workspace || activeWorkspace.value
    if (!ws) return null
    configDetailLoading.value = true
    try {
      selectedConfigFile.value = await ctx.apiClient.call('getConfigDetail', { filename, workspace: ws })
      return selectedConfigFile.value
    } catch (error) {
      ctx.feedback.error('加载编排配置失败')
      selectedConfigFile.value = null
      void error
      return null
    } finally {
      configDetailLoading.value = false
    }
  }

  return {
    executions,
    loading,
    total,
    sessionFilter,
    statusFilter,
    detailDrawerVisible,
    selectedExecutionId,
    executionDetail,
    detailLoading,
    submitting,
    yamlEditorVisible,
    yamlContent,
    validationErrors,
    configFiles,
    configFilesLoading,
    selectedConfigFile,
    configDetailLoading,
    activeWorkspace,
    currentEditedFilePath,
    currentEditedFilename,
    saving,
    fetchExecutions,
    fetchDetail,
    submitCrew: (yaml, sessionId) => submit({ yaml_content: yaml }, sessionId),
    submitCrewByPath: (path, sessionId) => submit({ yaml_path: path }, sessionId),
    validateYaml,
    abortExecution,
    deleteExecution,
    openDetail: async (id) => {
      selectedExecutionId.value = id
      detailDrawerVisible.value = true
      if (executionDetail.value?.execution_id !== id) await fetchDetail(id)
    },
    closeDetail,
    openYamlEditor(prefilled) {
      yamlEditorVisible.value = true
      validationErrors.value = []
      currentEditedFilePath.value = ''
      currentEditedFilename.value = ''
      if (prefilled) yamlContent.value = prefilled
    },
    closeYamlEditor() {
      yamlEditorVisible.value = false
      yamlContent.value = ''
      validationErrors.value = []
      currentEditedFilePath.value = ''
      currentEditedFilename.value = ''
    },
    setSessionFilter(value) {
      sessionFilter.value = value
    },
    setStatusFilter(value) {
      statusFilter.value = value
    },
    refresh: async () => {
      await fetchExecutions()
      if (selectedExecutionId.value && executionDetail.value) await fetchDetail(selectedExecutionId.value)
    },
    setActiveWorkspace(workspace) {
      activeWorkspace.value = workspace
    },
    fetchConfigFiles,
    fetchConfigDetail,
    loadConfigIntoEditor: async (filename, workspace) => {
      const detail = await fetchConfigDetail(filename, workspace)
      if (detail) {
        yamlContent.value = detail.content
        currentEditedFilePath.value = detail.path
        currentEditedFilename.value = detail.filename
        validationErrors.value = []
        yamlEditorVisible.value = true
      }
    },
    saveConfigFile: async (content) => {
      if (!activeWorkspace.value || !currentEditedFilename.value) {
        ctx.feedback.warn('没有可保存的目标文件')
        return false
      }
      saving.value = true
      try {
        await ctx.apiClient.call('saveConfig', {
          filename: currentEditedFilename.value,
          workspace: activeWorkspace.value,
          content,
        })
        ctx.feedback.info('配置已保存')
        yamlContent.value = content
        await fetchConfigFiles(activeWorkspace.value)
        return true
      } catch (error) {
        ctx.feedback.error(errorText(error, '保存配置失败'))
        return false
      } finally {
        saving.value = false
      }
    },
    bindSession,
    dispose() {
      unsubCrewEvent()
      void crewSubscriptionHandle?.unsubscribe()
      crewSubscriptionHandle = undefined
      boundSession = ''
    },
  }
}
