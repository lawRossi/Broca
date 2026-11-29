/**
 * `CrewWorkspace` 的唯一绑定层（Web / VS Code 三处宿主共用）。
 *
 * 共享屏幕保持哑视图（props/emits），本 composable 负责把 `useCrewStore()` /
 * `useSessionStore()` 的状态摊平成屏幕 props，并把屏幕意图翻译成 store 调用。
 * 平台差异只经两个回调注入：`onOpenChat`（Web 路由跳转 / VS Code host 面板）
 * 与 `openFile`（VS Code `HostBridge.openFile`）。
 */
import { computed, onBeforeUnmount, onMounted, ref, unref, watch } from 'vue'
import type { MaybeRef } from 'vue'
import type { CrewConfigFile, CrewExecution, PlatformContext } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import type { NavigationPort } from '../navigation'
import { useCrewStore } from '../stores/crew.ts'
import { useSessionStore } from '../stores/session.ts'
import { CREW_TEMPLATES, type CrewTemplate } from '../components/crew/crewTemplates.ts'
import { shortId } from '../components/crew/crewModel.ts'
import type { CrewSessionOption, CrewYamlSavePayload, CrewYamlSubmitPayload } from '../components/crew/crewModel.ts'

export type CrewTab = 'executions' | 'configs'

/** `CrewWorkspace.vue` 的 props 契约（单一事实源）。 */
export interface CrewWorkspaceProps {
  sessionId: string
  workspace: string
  executions: readonly CrewExecution[]
  executionsLoading: boolean
  executionsTotal: number
  statusFilter: string
  selectedExecutionId: string
  configFiles: readonly CrewConfigFile[]
  configFilesLoading: boolean
  executingFile: string
  sessionExecuting: boolean
  detail: CrewExecution | null
  detailVisible: boolean
  detailLoading: boolean
  yamlVisible: boolean
  yamlContent: string
  yamlErrors: readonly string[]
  yamlValidating: boolean
  yamlSaving: boolean
  yamlSubmitting: boolean
  yamlFilename: string
  sessionOptions: readonly CrewSessionOption[]
  templates: readonly CrewTemplate[]
  openFileEnabled: boolean
  mobile: boolean
  navigation?: NavigationPort | null
}

/** `CrewWorkspace.vue` 的 emits 契约（单一事实源）。 */
export interface CrewWorkspaceHandlers {
  'update:statusFilter': (value: string) => void
  clearSession: () => void
  refresh: (tab: CrewTab) => void
  open: (executionId: string) => void
  openChat: (execution: CrewExecution) => void
  abort: (executionId: string) => void
  delete: (executionId: string) => void
  closeDetail: () => void
  editConfig: (config: CrewConfigFile) => void
  executeConfig: (config: CrewConfigFile) => void
  openConfigFile: (path: string) => void
  openEditor: () => void
  closeEditor: () => void
  'update:yaml': (value: string) => void
  validate: () => void
  save: (payload: CrewYamlSavePayload) => void
  submit: (payload: CrewYamlSubmitPayload) => void
  loadConfig: (filename: string) => void
  'update:sessionId': (value: string) => void
}

export interface UseCrewWorkspaceOptions {
  /** 宿主给出的当前会话（Web 路由 query / VS Code 面板 init data）。 */
  sessionId: MaybeRef<string>
  /** 「查看聊天日志」由宿主决定落地方式。 */
  onOpenChat?: (execution: CrewExecution) => void
  /** 「在宿主中打开配置文件」（VS Code 传 `hostBridge.openFile`；Web 不传）。 */
  openFile?: (path: string) => void
  /** 覆盖「目标 Session」下拉数据源，缺省用 `sessionStore.sessions`。 */
  sessionOptions?: MaybeRef<readonly CrewSessionOption[]>
  templates?: readonly CrewTemplate[]
  openFileEnabled?: boolean
  mobile?: boolean
  /** 测试注入用；缺省 `usePlatform()`。 */
  platform?: PlatformContext
}

export interface CrewWorkspaceBinding {
  props: CrewWorkspaceProps
  handlers: CrewWorkspaceHandlers
}

/** 会话 → 工作空间；优先用已加载的会话列表，未命中再查单个会话（对齐 main 的兜底顺序）。 */
export async function resolveSessionWorkspace(
  sessionId: string,
  deps: { findLocal: (id: string) => string | undefined; fetchRemote: (id: string) => Promise<string | undefined> },
): Promise<string> {
  if (!sessionId) return ''
  const local = deps.findLocal(sessionId)
  if (local) return local
  try {
    return (await deps.fetchRemote(sessionId)) ?? ''
  } catch {
    return ''
  }
}

export function useCrewWorkspace(options: UseCrewWorkspaceOptions): CrewWorkspaceBinding {
  const crew = useCrewStore()
  const session = useSessionStore()
  const platform = options.platform ?? usePlatform()

  const hostSessionId = computed(() => String(unref(options.sessionId) ?? ''))
  const activeSessionId = ref(hostSessionId.value)
  const workspace = ref('')
  const executingFile = ref('')
  const validating = ref(false)

  const sessionExecuting = computed(() =>
    crew.executions.some((item) => item.session_id === activeSessionId.value && item.status === 'running'),
  )

  const sessionOptions = computed<readonly CrewSessionOption[]>(() => {
    if (options.sessionOptions) return unref(options.sessionOptions)
    return session.sessions.map((item) => ({
      value: item.session_id,
      label: item.description || shortId(item.session_id),
    }))
  })

  async function resolveWorkspace(id: string): Promise<string> {
    return resolveSessionWorkspace(id, {
      findLocal: (target) => session.sessions.find((item) => item.session_id === target)?.workspace,
      fetchRemote: async (target) => {
        const detail = await platform.apiClient.call('getSession', { session_id: target })
        return detail?.workspace
      },
    })
  }

  async function applyWorkspace(id: string): Promise<void> {
    const resolved = await resolveWorkspace(id)
    workspace.value = resolved
    crew.setActiveWorkspace(resolved)
    if (resolved) await crew.fetchConfigFiles(resolved)
  }

  async function loadSession(id: string): Promise<void> {
    crew.setSessionFilter(id)
    if (id) await crew.bindSession(id)
    await applyWorkspace(id)
    await crew.fetchExecutions()
  }

  onMounted(async () => {
    if (activeSessionId.value) crew.setSessionFilter(activeSessionId.value)
    else void session.fetchSessions()
    void crew.fetchExecutions().catch(() => undefined)
    if (activeSessionId.value) {
      await crew.bindSession(activeSessionId.value)
      await applyWorkspace(activeSessionId.value)
    }
  })

  watch(hostSessionId, (value) => {
    if (!value || value === activeSessionId.value) return
    activeSessionId.value = value
    void loadSession(value)
  })

  onBeforeUnmount(() => {
    crew.dispose()
  })

  async function switchSession(value: string): Promise<void> {
    if (value === activeSessionId.value) return
    activeSessionId.value = value
    await loadSession(value)
  }

  async function executeConfig(config: CrewConfigFile): Promise<void> {
    if (!activeSessionId.value) {
      platform.feedback.warn('请先选择一个会话')
      return
    }
    if (sessionExecuting.value) {
      platform.feedback.warn('该会话已有编排正在执行，请等待完成后再试')
      return
    }
    executingFile.value = config.filename
    try {
      await crew.submitCrewByPath(config.path, activeSessionId.value)
    } catch {
      // crew slice 已给出错误提示
    } finally {
      executingFile.value = ''
    }
  }

  /**
   * 用 getter 暴露 props：既是精确的 `CrewWorkspaceProps` 类型（免断言），
   * 又在访问时读取 store 的响应式状态（模板里 `crew.props.executions` 会追踪依赖）。
   */
  const props: CrewWorkspaceProps = {
    get sessionId() {
      return activeSessionId.value
    },
    get workspace() {
      return workspace.value
    },
    get executions() {
      return crew.executions
    },
    get executionsLoading() {
      return crew.loading
    },
    get executionsTotal() {
      return crew.total
    },
    get statusFilter() {
      return crew.statusFilter
    },
    get selectedExecutionId() {
      return crew.selectedExecutionId ?? ''
    },
    get configFiles() {
      return crew.configFiles
    },
    get configFilesLoading() {
      return crew.configFilesLoading
    },
    get executingFile() {
      return executingFile.value
    },
    get sessionExecuting() {
      return sessionExecuting.value
    },
    get detail() {
      return crew.executionDetail
    },
    get detailVisible() {
      return crew.detailDrawerVisible
    },
    get detailLoading() {
      return crew.detailLoading
    },
    get yamlVisible() {
      return crew.yamlEditorVisible
    },
    get yamlContent() {
      return crew.yamlContent
    },
    get yamlErrors() {
      return crew.validationErrors
    },
    get yamlValidating() {
      return validating.value
    },
    get yamlSaving() {
      return crew.saving
    },
    get yamlSubmitting() {
      return crew.submitting
    },
    get yamlFilename() {
      return crew.currentEditedFilename ?? ''
    },
    get sessionOptions() {
      return sessionOptions.value
    },
    templates: options.templates ?? CREW_TEMPLATES,
    openFileEnabled: options.openFileEnabled ?? Boolean(options.openFile),
    mobile: options.mobile ?? false,
  }

  const handlers: CrewWorkspaceHandlers = {
    'update:statusFilter': (value) => {
      crew.setStatusFilter(value)
      void crew.fetchExecutions().catch(() => undefined)
    },
    clearSession: () => {
      crew.setSessionFilter('')
      void crew.fetchExecutions().catch(() => undefined)
    },
    refresh: (tab: CrewTab) => {
      if (tab === 'configs') void crew.fetchConfigFiles(workspace.value)
      else void crew.refresh().catch(() => undefined)
    },
    open: (executionId) => {
      void crew.openDetail(executionId).catch(() => undefined)
    },
    openChat: (execution) => {
      options.onOpenChat?.(execution)
    },
    abort: (executionId) => {
      void crew.abortExecution(executionId)
    },
    delete: (executionId) => {
      void crew.deleteExecution(executionId)
    },
    closeDetail: () => {
      crew.closeDetail()
    },
    editConfig: (config) => {
      void crew.loadConfigIntoEditor(config.filename, workspace.value)
    },
    executeConfig: (config) => {
      void executeConfig(config)
    },
    openConfigFile: (path) => {
      options.openFile?.(path)
    },
    openEditor: () => {
      crew.openYamlEditor()
    },
    closeEditor: () => {
      crew.closeYamlEditor()
    },
    'update:yaml': (value) => {
      crew.yamlContent = value
    },
    validate: () => {
      validating.value = true
      void crew.validateYaml(crew.yamlContent).finally(() => {
        validating.value = false
      })
    },
    save: (payload) => {
      if (payload.filename) crew.currentEditedFilename = payload.filename
      void crew.saveConfigFile(payload.content)
    },
    submit: (payload) => {
      void crew.submitCrew(payload.content, payload.sessionId)
    },
    loadConfig: (filename) => {
      void crew.loadConfigIntoEditor(filename, workspace.value)
    },
    'update:sessionId': (value) => {
      void switchSession(value)
    },
  }

  return { props, handlers }
}
