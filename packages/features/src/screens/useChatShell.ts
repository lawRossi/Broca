/**
 * `ChatWorkspace` 的唯一绑定层（Web / VS Code 共用），对齐 `useCrewWorkspace`。
 *
 * 共享屏幕保持哑视图（props/emits）。本 composable 负责三件事：
 *   1. 把 `chat` / `agent` store 摊平成 `ChatWorkspace` 的 props；
 *   2. 把屏幕意图翻译成 store 调用（发送 / 停止 / 撤销 / 翻页 / 侧栏…）；
 *   3. 派生平台端口（附件上传、草稿存储、`@`/`#`/`/` 补全源）与对话框状态。
 *
 * 平台差异只经两个回调注入：`onNavigate`（Web 路由 vs VS Code 面板屏幕）与
 * `onPreviewFile`（`window.open` vs `HostBridge.openFile`）。其余一律共享。
 *
 * 回归背景（为什么必须收口）：这份"接线"原先两端各写一遍，于是出现过多次
 * 只有一端正确的偏差——
 *   - VS Code 漏传 `attachmentAdapter` / `draftStorage`（📎 与草稿恢复死掉）；
 *   - VS Code 的 Realtime 适配器漏发连接状态 → `busy` 恒为 true（输入框永远「停止」、
 *     Enter 变成 abort）；
 *   - 两端各写一份 `saveAgentConfig`，Web 那份绕过 store（不更新缓存、不报错）；
 *   - VS Code 在右栏多塞了一个 `#actions` 入口（Web 没有）。
 * 单一绑定层 + 契约测试让"一边漏接/接错"不再可能。
 */
import { computed, getCurrentInstance, inject, ref, unref } from 'vue'
import type { MaybeRef, Ref } from 'vue'
import type { Agent, Message, MessageFileRef, PlatformContext, Session, StoragePort } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import { useAgentStore } from '../stores/agent.ts'
import { useChatStore } from '../stores/chat.ts'
import type { DisplayMode } from '../stores/preferences.ts'
import type { TurnSummary } from '../stores/turnsSlice.ts'
import type { NavigationRef } from '../navigation'
import { useChatCompletionSources } from '../components/input/completionSources.ts'
import type { AttachmentAdapter, UploadedFileData } from '../components/input/attachment.ts'
import type { CompletionSource } from '../components/input/completion.ts'
import { BrocaChatActionsKey } from '../extensions/keys'

/** `ChatWorkspace.vue` 的 props 契约（单一事实源，与屏幕的 `defineProps` 同名同义）。 */
export interface ChatWorkspaceProps {
  messages: readonly Message[]
  turns: readonly TurnSummary[]
  agents: readonly Agent[]
  session?: Session
  displayMode: DisplayMode
  mobile: boolean
  busy: boolean
  connected: boolean
  connecting: boolean
  input: string
  loading: boolean
  runnerAlive: boolean
  targetAgent: string
  hasMore: boolean
  loadingMore: boolean
  showRedo: boolean
  autoScroll: boolean
  sessionId: string
  currentAgentId: string
  isOrchestration: boolean
  showLeftSidebar: boolean
  showRightSidebar: boolean
  flush: boolean
  attachmentAdapter?: AttachmentAdapter
  completionSources: readonly CompletionSource[]
  draftStorage?: StoragePort
  draftKey: string
}

/**
 * `ChatWorkspace.vue` 的 emits 契约（单一事实源）。
 *
 * 故意**不含 `send`**：`ChatInput` 同时 emit `send`（纯文本，旧宿主）与
 * `sendWithFiles`（带附件）。两个都绑会发两条消息，所以宿主统一只接
 * `sendWithFiles`（`@send-with-files`）。
 */
export interface ChatWorkspaceHandlers {
  navigate: (ref: NavigationRef) => void
  sendWithFiles: (payload: { text: string; files: readonly UploadedFileData[] }) => void
  stop: () => void
  'update:input': (value: string) => void
  toggleDisplayMode: () => void
  action: (message: Message, action: string) => void
  undo: (message: Message, level: 'turn' | 'step') => void
  undoTurn: (turn: TurnSummary) => void
  openDiff: (turnId: string, filePath: string) => void
  previewFile: (file: MessageFileRef) => void
  loadMore: () => void
  redo: () => void
  toggleLeftSidebar: () => void
  toggleRightSidebar: () => void
}

export interface UseChatShellOptions {
  /** 宿主屏幕导航：`ChatWorkspace` 的 `navigate` 事件（任务/Job/设置/会话抽屉…）。 */
  onNavigate?: (ref: NavigationRef) => void
  /** 用户点击消息附件：Web 走 `window.open` / files API，VS Code 走宿主打开文件。 */
  onPreviewFile?: (file: MessageFileRef) => void
  /**
   * 当前会话元数据。来源由宿主决定（Web 拉 `getSession`，VS Code 读会话列表），
   * 这里只负责把它同时喂给屏幕 props 与 `#` 路径补全的 workspace。
   *
   * 消息统计（`SessionStats`）**不再是屏幕 props**：那张卡片已整体迁入
   * `@broca/ext-message-stats`，由它自己经 `platform.http` 取数并沿 `right` 槽的
   * scope 拿 `sessionId`。绑定层因此不再需要 `stats` 通道（两端都没有人再传它）。
   */
  session?: MaybeRef<Session | null | undefined>
  /**
   * 会话没有 workspace 时给 Agent 配置弹窗用的回退值。
   *
   * 对齐 VS Code 老路径 `resolveConfigWorkspace`：会话记录优先，没有就用当前打开的文件夹
   * —— 否则用户在「未绑定 workspace 的会话」里打开配置弹窗，`{folder}/.broca/tools.py`
   * 里的自定义工具与 `.agents/skills` 依然看不见。Web 不传（没有「打开的文件夹」概念）。
   */
  fallbackWorkspace?: string
  /** 满高贴边布局（VS Code）；Web 保持默认的卡片式留白。 */
  flush?: boolean
  /** 自动滚到底部；两端默认开启。 */
  autoScroll?: boolean
  /** 右上角文件预览入口（只有 Web 有 files 屏）。 */
  /** 测试注入用；缺省 `usePlatform()`。 */
  platform?: PlatformContext
}

export interface ChatShellBinding {
  props: ChatWorkspaceProps
  handlers: ChatWorkspaceHandlers
  /** 派生量：宿主模板直接用，避免各自再算一遍。 */
  readonly targetAgentName: string
  readonly isMobile: boolean
  readonly attachmentAdapter: AttachmentAdapter | undefined
  readonly draftStorage: StoragePort | undefined
  readonly completionSources: readonly CompletionSource[]
  /** diff 对话框（两端都是共享 `DiffDialog`）。 */
  readonly diffVisible: Ref<boolean>
  readonly diffTurnId: string
  readonly diffFilePath: string
  /** Agent 配置对话框。 */
  readonly agentConfigVisible: Ref<boolean>
  readonly agentConfigId: string
  readonly agentConfigName: string
  /**
   * Agent 配置弹窗要用的 workspace：会话记录的优先，缺省回退 `options.fallbackWorkspace`
   * （VS Code 传当前打开的文件夹）。弹窗据此拉 workspace 级自定义工具与 skill。
   */
  readonly agentConfigWorkspace: string
  /** 动作（模板事件 / 宿主回调复用）。 */
  openDiff: (turnId: string, filePath: string) => void
  openAgentConfig: (agentId: string) => void
  closeAgentConfig: () => void
  saveAgentConfig: (payload: {
    sessionId: string
    agentId: string
    config: Record<string, unknown>
  }) => Promise<boolean>
  respondPermission: (granted: boolean, sessionAction?: string) => void
  respondUserAnswer: (answer: string) => void
  sendWithFiles: (payload: { text: string; files: readonly UploadedFileData[] }) => void
}

export function useChatShell(options: UseChatShellOptions = {}): ChatShellBinding {
  const platform = options.platform ?? usePlatform()
  const chat = useChatStore()
  const agentStore = useAgentStore()
  /**
   * Extension chat actions (Task 1.3): an extension may take over a message action
   * such as `'search'`. `inject` only works inside a component, and this composable is
   * also called directly by tests, so the lookup is guarded instead of warning.
   */
  const chatActions = getCurrentInstance() ? inject(BrocaChatActionsKey, null) : null

  const session = computed(() => unref(options.session) ?? undefined)
  /** `fallbackWorkspace` 允许宿主后期才拿到值（VS Code 的 `workspacePath` 来自 init-data）。 */
  const fallbackWorkspace = computed(() => (unref(options.fallbackWorkspace) || '').trim())
  const isMobile = computed(() => chat.isMobile)

  /** 输入框「发送给: xxx」展示的目标 agent。 */
  const targetAgentName = computed(() => {
    const id = agentStore.currentAgentId
    return agentStore.agents.find((agent) => agent.agent_id === id)?.name || ''
  })

  /**
   * C05/C07 附件上传端口：两端同一套（VS Code webview 读成 base64 交给扩展宿主上传，
   * 扩展再落 S3 或后端本地盘）。`sha256` / `storage_key` / `local_path` 必须一并回传，
   * 后端才能据此物化媒体引用。
   */
  const attachmentAdapter: AttachmentAdapter | undefined = platform.hostBridge
    ? {
        async upload(file: File) {
          const result = await platform.hostBridge!.uploadFile({ content: file, name: file.name })
          return {
            name: file.name,
            url: result.url ?? '',
            path: result.path,
            size: result.size ?? file.size,
            type: result.type || file.type,
            sha256: result.sha256,
            storage_key: result.storageKey,
            local_path: result.localPath,
          }
        },
      }
    : undefined
  /** 草稿持久化（未发送的输入跨导航/重渲染保留）。 */
  const draftStorage = platform.storage
  /** `@` agent / `#` 路径 / `/` 命令补全 —— 两端同一份定义。 */
  const completionSources = useChatCompletionSources({
    workspace: () => session.value?.workspace || '',
  })

  // ── 对话框状态（两端结构一致，收口后只剩一份） ──────────────────────
  const diffVisible = ref(false)
  const diffTurnId = ref('')
  const diffFilePath = ref('')
  const agentConfigVisible = ref(false)
  const agentConfigId = ref('')
  const agentConfigName = computed(() => {
    const id = agentConfigId.value
    return agentStore.agents.find((agent) => agent.agent_id === id)?.name || id
  })
  /**
   * 弹窗拿它去查 workspace 级自定义工具/skill。空串 → 弹窗按「不传」处理
   * （只列内置工具 + 全局 skills），不会把空 workspace 发到后端。
   */
  const agentConfigWorkspace = computed(() => session.value?.workspace || fallbackWorkspace.value || '')

  function openDiff(turnId: string, filePath: string): void {
    diffTurnId.value = turnId
    diffFilePath.value = filePath
    diffVisible.value = true
  }

  function openAgentConfig(agentId: string): void {
    agentConfigId.value = agentId
    agentConfigVisible.value = true
  }

  function closeAgentConfig(): void {
    agentConfigVisible.value = false
  }

  /**
   * Agent 配置保存：统一走 store（`agentStore.saveAgentConfig` 会更新缓存并给出
   * 失败提示）。Web 端此前直接 `apiClient.call('updateAgentConfig')`，缓存不更新、
   * 失败无提示 —— 与 VS Code 行为不一致。返回是否成功，供共享弹窗决定何时关闭：
   * VS Code 外壳用 `v-if` 挂载弹窗，保存事件刚发出就关闭会把异步请求连带卸载，
   * 必须等这次调用落定。
   */
  async function saveAgentConfig(payload: {
    sessionId: string
    agentId: string
    config: Record<string, unknown>
  }): Promise<boolean> {
    return await agentStore.saveAgentConfig(payload.sessionId, payload.agentId, payload.config)
  }

  /**
   * 发送：文本 + 附件走同一个 store 调用。
   * `/redo` 是客户端命令（不是普通消息），走 realtime 而不是发一条消息。
   */
  function sendWithFiles(payload: { text: string; files: readonly UploadedFileData[] }): void {
    const text = payload.text.trim()
    if (text === '/redo') {
      void platform.realtime.emit('redo', {
        receiverId: agentStore.currentAgentId,
        subscription: chat.sessionId,
      })
      return
    }
    // `UploadedFileData` → 消息体需要的 media-ref 形状（保留 sha256/storage_key/local_path）。
    const files = payload.files.length
      ? payload.files.map((file) => ({
          name: file.name,
          url: file.url,
          path: file.path,
          size: file.size,
          type: file.type,
          storage_key: file.storage_key,
          local_path: file.local_path,
          sha256: file.sha256,
          upload_time: file.upload_time,
        }))
      : undefined
    void chat.sendUserMessage(text, undefined, files)
  }

  const props: ChatWorkspaceProps = {
    get messages() {
      return chat.filteredMessages
    },
    get turns() {
      return chat.filteredTurnSummaries
    },
    get agents() {
      return agentStore.agents
    },
    get session() {
      return session.value
    },
    get displayMode() {
      return chat.displayMode
    },
    get mobile() {
      return isMobile.value
    },
    // `busy` 与 Web 主分支同义：连接中即视为忙（`ChatInput` 据此渲染「停止」）。
    // 它必须来自真实连接状态——宿主漏发连接事件就会让输入框永久停在「停止」。
    get busy() {
      return chat.connecting
    },
    get connected() {
      return chat.connected
    },
    get connecting() {
      return chat.connecting
    },
    get input() {
      return chat.input
    },
    get loading() {
      return chat.displayMode === 'concise' ? chat.loadingTurns : chat.loading
    },
    get runnerAlive() {
      return chat.runnerAlive
    },
    get targetAgent() {
      return targetAgentName.value
    },
    get hasMore() {
      return chat.displayMode === 'concise' ? chat.hasMoreTurns : chat.hasMoreHistory
    },
    get loadingMore() {
      return chat.displayMode === 'concise' ? chat.loadingMoreTurns : chat.loadingMore
    },
    get showRedo() {
      return chat.showRedoButton
    },
    autoScroll: options.autoScroll ?? true,
    get sessionId() {
      return chat.sessionId
    },
    get currentAgentId() {
      return agentStore.currentAgentId
    },
    get isOrchestration() {
      return chat.isAgentOrchestration
    },
    get showLeftSidebar() {
      return chat.showLeftSidebar
    },
    get showRightSidebar() {
      return chat.showRightSidebar
    },
    flush: options.flush ?? false,
    attachmentAdapter,
    completionSources,
    draftStorage,
    get draftKey() {
      return chat.sessionId || 'default'
    },
  }

  const handlers: ChatWorkspaceHandlers = {
    navigate: (ref) => {
      options.onNavigate?.(ref)
    },
    sendWithFiles: (payload) => {
      sendWithFiles(payload)
    },
    stop: () => {
      void chat.sendAbort()
    },
    'update:input': (value) => {
      chat.input = value
    },
    toggleDisplayMode: () => {
      chat.toggleDisplayMode()
    },
    // 消息头部 🔍 / 撤销 / 重做这类动作由**扩展**注册 `chatAction(name)` 提供
    // （搜索就是 `@broca/ext-message-search`）。宿主只做转发：
    // 没有处理器时静默 no-op —— 这正是「扩展被停用」的语义，不会再出现内置回退导致
    // 「两个搜索弹窗」或「搜了两次」。
    action: (_message, action) => {
      chatActions?.chatActionFor(action)?.(_message)
    },
    undo: (message) => {
      void chat.undoMessage(message)
    },
    undoTurn: (turn) => {
      void chat.undoTurn(turn)
    },
    openDiff: (turnId, filePath) => {
      openDiff(turnId, filePath)
    },
    previewFile: (file) => {
      options.onPreviewFile?.(file)
    },
    loadMore: () => {
      void chat.loadMore()
    },
    redo: () => {
      void chat.redo()
    },
    toggleLeftSidebar: () => {
      chat.toggleLeftSidebar()
    },
    toggleRightSidebar: () => {
      chat.toggleRightSidebar()
    },
  }

  return {
    props,
    handlers,
    get targetAgentName() {
      return targetAgentName.value
    },
    get isMobile() {
      return isMobile.value
    },
    attachmentAdapter,
    draftStorage,
    completionSources,
    diffVisible,
    get diffTurnId() {
      return diffTurnId.value
    },
    get diffFilePath() {
      return diffFilePath.value
    },
    agentConfigVisible,
    get agentConfigId() {
      return agentConfigId.value
    },
    get agentConfigName() {
      return agentConfigName.value
    },
    get agentConfigWorkspace() {
      return agentConfigWorkspace.value
    },
    openDiff,
    openAgentConfig,
    closeAgentConfig,
    saveAgentConfig,
    respondPermission: (granted, sessionAction) => {
      void chat.respondPermission(granted, sessionAction)
    },
    respondUserAnswer: (answer) => {
      void chat.respondUserAnswer(answer)
    },
    sendWithFiles,
  }
}
