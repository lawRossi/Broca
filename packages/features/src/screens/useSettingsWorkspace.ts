/**
 * 设置页（`ScreenName: 'settings'`）的唯一绑定层。
 *
 * 与 `useChatShell` / `useCrewWorkspace` / `useTaskWorkspace` 同构：
 * `SettingsWorkspace` / `SettingsPanels` 是哑视图（props/emits），
 * `useSettingsStore()` 是唯一状态源，本 composable 负责把两者接起来。
 * 宿主（Web `views/Settings.vue`、VS Code `webview/App.vue` 的面板内设置屏、
 * `webview/ConfigApp.vue` 独立设置面板）只剩「进屏守卫 + 屏幕/路由」。
 *
 * 收口前的漂移（本文件的回归目标）：
 *   1. 三处宿主各写一份「4 个 config computed + 进屏拉 4 份 + save 的 5 分支
 *      switch」，且 handler 签名是 `(panel: string, value: unknown)` —— 新增一个
 *      面板时少接一个分支，编译器不会报错（与 Tasks/Jobs 那批 bug 同一机制）。
 *   2. VS Code `App.vue` 只在面板启动时拉过一次配置；设置是长驻面板里的屏幕，
 *      切进去不重拉 → 在别处（Web / 独立设置面板）改过配置后回来看到的是旧值。
 *      `active` 选项补这一次。
 *   3. 「客户端」保存有三份不同实现：Web 双写 `settings` + `chat` 两个 store、
 *      `App.vue` 只调 `chat.setDisplayMode`、`ConfigApp.vue` 只调
 *      `settings.setDisplayMode('')`（只写全局键，也不触发聊天数据重载）。
 *      → 收口为「偏好落盘（含 session legacy 键）+ 可选 `onDisplayModeChange`」。
 *
 * 平台差异只剩四个回调：`onNavigate`（路由 vs 面板屏幕）、`onDisplayModeChange`
 * （有 chat store 的宿主负责持久化 + 按新模式重载数据）、`onClientPreferences`
 * （VS Code 的连接地址写进 IDE 配置）、`canEnter`（Web 的登录守卫）。
 */
import { getCurrentInstance, onMounted, ref, watch } from 'vue'
import type { GeneralConfig, LLMWireConfig, McpConfig, ToolPermissionConfig } from '@broca/protocol'
import { usePlatform } from '@broca/protocol'
import { useSettingsStore } from '../stores/settings.ts'
import type { SaveOptions } from '../stores/settingsSlice.ts'
import type { DisplayMode } from '../stores/preferences.ts'
import type { ClientPreferences } from '../components/settings/clientPreferences.ts'
import { formatConfigText, validateConfigText } from '../components/settings/extensionConfigText.ts'
import type { ExtensionConfigEditorState } from '../components/settings/extensionConfigText.ts'
import type { ServerSettingsPanel, SettingsPanel } from '../components/settings/panels.ts'
import type { ExtensionSettingsRow } from '../extensions/state'
import type { NavigationRef } from '../navigation'

/** `SettingsWorkspace.vue` 的 props 契约（单一事实源，与屏幕的 `defineProps` 同名同义）。 */
export interface SettingsWorkspaceProps {
  general: GeneralConfig
  llm: LLMWireConfig
  toolPermission: ToolPermissionConfig
  mcp: McpConfig
  displayMode: DisplayMode
  serverUrl: string
  wsUrl: string
  saving: boolean
  /** Task 5.2 — 扩展列表（内置 + 外部），由宿主注入。 */
  extensions: readonly ExtensionSettingsRow[]
  extensionsBusy: boolean
  /**
   * Task 2.3 — 扩展配置文件编辑器状态（`null` = 弹窗关闭）。
   *
   * 状态由本 composable 持有：两个宿主只摊 props/handlers，弹窗与请求都不必各写一份。
   */
  extensionConfig: ExtensionConfigEditorState | null
  /**
   * 保存一个面板的配置，**返回 Promise**：resolve = 已落盘，reject = 失败。
   *
   * 为什么是 prop 而不是 emit：`emit` 天生 return void，面板拿不到「存成没存成」，
   * 于是只能把基线提前推进 —— 保存失败时面板照样显示「已保存」（用户以为存住了，
   * 实际没有）。面板改成自动保存后，状态行必须能区分「保存中 / 已保存 HH:mm:ss /
   * 保存失败：原因」，所以结果是必须回传的。
   *
   * 保存路径固定走 `quiet`：成功/失败提示由面板自己弹（它知道是哪个 tab，且能按
   * 面板做频率去重，避免自动保存每 800ms 弹一次 toast）。
   */
  requestSave: (panel: SettingsPanel, value: unknown) => Promise<void>
}

/** `SettingsWorkspace.vue` 的 emits 契约。 */
export interface SettingsWorkspaceHandlers {
  save: (panel: SettingsPanel, value: unknown) => void
  navigate: (ref: NavigationRef) => void
  toggleExtension: (id: string, enabled: boolean) => void
  reloadExtensions: () => void
  /** 打开某个扩展的配置文件编辑器（点「配置」按钮）。 */
  openExtensionConfig: (id: string) => void
  closeExtensionConfig: () => void
  updateExtensionConfig: (content: string) => void
  saveExtensionConfig: () => void
  formatExtensionConfig: () => void
}

/** Pinia store 实例（`<script setup>` store：成员已解包）。 */
type SettingsStore = ReturnType<typeof useSettingsStore>

export interface UseSettingsWorkspaceOptions {
  /**
   * 会话 id：`displayMode` 的 legacy 键按会话区分（C14 双写）。
   *
   * Web / VS Code 聊天面板传 `chat.sessionId`；独立设置面板没有会话（空串）。
   */
  sessionId?: () => string
  /**
   * 「设置屏当前是否可见」。
   *
   * Web 每次进路由都会重新挂载（`onMounted` 即拉取）；VS Code 的面板长驻，
   * 屏幕切换不会重挂组件 —— 必须靠这个 getter 在「进入设置屏」时补一次拉取，
   * 否则看到的是面板启动时那份旧配置。
   */
  active?: () => boolean
  /** 进屏前置条件；返回 false 时跳过拉取（Web 未登录 → 宿主跳 `/auth`）。 */
  canEnter?: () => boolean
  /** `displayMode` 的读取来源；缺省读 `settings.displayMode`。 */
  displayMode?: () => DisplayMode
  /** 连接地址（仅 VS Code 有宿主配置可读），缺省空串 → 面板不展示该字段。 */
  serverUrl?: () => string
  wsUrl?: () => string
  /**
   * 显示模式落地。
   *
   * 有 chat store 的宿主传 `chat.setDisplayMode`：它负责持久化 **并按新模式重载
   * 数据**（明细/精简是两套数据源）。缺省只写偏好（独立设置面板没有聊天视图）。
   */
  onDisplayModeChange?: (mode: DisplayMode) => void | Promise<void>
  /**
   * 平台侧客户端偏好（连接地址）保存。抛错 = 失败：错误文案由宿主给，
   * 本层只负责「失败不报成功」。
   */
  onClientPreferences?: (prefs: ClientPreferences) => void | Promise<void>
  /** 屏幕意图（返回聊天 / 其它屏）→ 宿主路由或面板退屏。 */
  onNavigate?: (ref: NavigationRef) => void
  /**
   * 扩展列表（内置 + 外部），Task 5.2。
   *
   * 数据源留在宿主：Web 是扩展 store（`useWebExtensions().rows`，含 loader 的失败
   * 原因），VS Code 是扩展宿主的 `states` + `GET /api/extensions`。绑定层只透传。
   */
  extensions?: () => readonly ExtensionSettingsRow[]
  /** 开关请求进行中（禁用所有开关，避免连点产生并发写）。 */
  extensionsBusy?: () => boolean
  /** 扩展启停：乐观更新 + 写后端 + 失败回弹都在宿主完成（含 toast）。 */
  onToggleExtension?: (id: string, enabled: boolean) => void
  /** 重新扫描扩展（Web 重跑 loader；VS Code 只重拉后端列表）。 */
  onReloadExtensions?: () => void
  /** 测试注入用；缺省 `useSettingsStore()`。 */
  store?: SettingsStore
}

/** 无扩展时的稳定空数组（每次调用返回同一引用，避免 getter 造成无谓重渲染）。 */
const EMPTY_EXTENSIONS: readonly ExtensionSettingsRow[] = []

/**
 * 保存失败 / 读取失败的细节文案：固定中文前缀 + 原始错误细节（细节保留，别让用户看天书）。
 */
function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

export interface SettingsWorkspaceBinding {
  readonly store: SettingsStore
  readonly workspaceProps: SettingsWorkspaceProps
  readonly workspaceHandlers: SettingsWorkspaceHandlers
  /** 重新拉取 4 份服务端配置 + 重读显示模式（进屏 / 保存失败后重试）。 */
  refresh: () => Promise<void>
  /**
   * 统一的保存入口：`panel` 是联合类型，新增面板漏接分支会编译报错。
   *
   * 返回 Promise：reject = 没存成（面板据此显示失败并保持 dirty）。
   */
  savePanel: (panel: SettingsPanel, value: unknown, options?: SaveOptions) => Promise<void>
  /** 设定显示模式并落地（面板外也可能调用，如「跟随主题」联动）。 */
  setDisplayMode: (mode: DisplayMode) => Promise<void>
}

export function useSettingsWorkspace(options: UseSettingsWorkspaceOptions = {}): SettingsWorkspaceBinding {
  const store = options.store ?? useSettingsStore()
  const platform = usePlatform()

  function sessionId(): string {
    return options.sessionId?.() ?? ''
  }

  async function refresh(): Promise<void> {
    store.loadDisplayMode(sessionId())
    await Promise.all([
      store.fetchGeneralConfig(),
      store.fetchLLMConfig(),
      store.fetchToolPermission(),
      store.fetchMcpConfig(),
    ])
  }

  /**
   * 同一轮触发里的多次「该重拉了」合并成一次请求
   * （同 `useTaskWorkspace.scheduleFetch`）：进屏时 `active` 变化与 `onMounted`
   * 可能同时发生，各自发一遍会重复请求同一份配置。
   */
  let pending = false
  function scheduleRefresh(): void {
    if (pending) return
    pending = true
    void Promise.resolve().then(() => {
      pending = false
      return refresh()
    })
  }

  const isActive = options.active
  if (isActive) {
    watch(isActive, (active) => {
      if (active) scheduleRefresh()
    })
  }
  if (getCurrentInstance()) {
    onMounted(() => {
      if (options.canEnter && !options.canEnter()) return
      if (!isActive || isActive()) scheduleRefresh()
    })
  }

  async function setDisplayMode(mode: DisplayMode): Promise<void> {
    if (options.onDisplayModeChange) {
      await options.onDisplayModeChange(mode)
      return
    }
    store.setDisplayMode(sessionId(), mode)
  }

  /**
   * 客户端偏好落地：显示模式 + 平台侧偏好（VS Code 的连接地址写 IDE 配置）。
   *
   * `quiet`（面板自动保存用）时不弹 toast —— 面板自己弹；失败**必须抛出**，否则
   * 面板会把「连接地址写失败」当成已保存。
   */
  async function saveClientPreferences(prefs: ClientPreferences, saveOptions: SaveOptions = {}): Promise<void> {
    await setDisplayMode(prefs.displayMode)
    if (options.onClientPreferences) {
      try {
        await options.onClientPreferences(prefs)
      } catch (error) {
        // 宿主给的文案优先（例如「连接地址保存失败：…」）：失败不能顺带报成功。
        const message = error instanceof Error && error.message ? error.message : '客户端设置保存失败'
        if (!saveOptions.quiet) platform.feedback.error(message)
        throw error instanceof Error ? error : new Error(message)
      }
    }
    if (!saveOptions.quiet) platform.feedback.info('客户端设置已保存')
  }

  /**
   * 服务端配置面板 → store 方法。
   *
   * 用 `Record<ServerSettingsPanel, …>` 而不是 `switch`：`SettingsPanel` 新增一项时
   * 这里必然缺键，`vue-tsc` 直接报错（旧的三份宿主 switch 都是 `panel: string`，
   * 少接一个分支零报错、零测试覆盖）。
   */
  const savers: Record<ServerSettingsPanel, (value: unknown, options?: SaveOptions) => Promise<void>> = {
    general: (value, options) => store.saveGeneralConfig(value as GeneralConfig, options),
    llm: (value, options) => store.saveLLMConfig(value as LLMWireConfig, options),
    toolPermission: (value, options) => store.saveToolPermission(value as ToolPermissionConfig, options),
    mcp: (value, options) => store.saveMcpConfig(value as McpConfig, options),
  }

  function savePanel(panel: SettingsPanel, value: unknown, options?: SaveOptions): Promise<void> {
    if (panel === 'client') return saveClientPreferences(value as ClientPreferences, options)
    // 「扩展」不保存配置：开关走宿主的 `toggleExtension`（写 `extensions.json`）。少了这
    // 一个分支，`savers[panel]` 会因联合类型未收窄而编译失败 —— 穷尽性检查在此生效。
    if (panel === 'extensions') return Promise.resolve()
    return savers[panel](value, options)
  }

  /**
   * 扩展配置文件编辑器：打开 → 拉取原文 → 编辑 → 本地校验 → 保存。
   *
   * 状态机只有 `null`（关闭）与「一份正在编辑的文档」两个态：读失败也留在打开态，
   * 把原因写在 `error` 上 —— 直接关掉弹窗，用户就再没机会看到「为什么没打开」。
   */
  const editor = ref<ExtensionConfigEditorState | null>(null)

  async function openExtensionConfig(id: string): Promise<void> {
    // 名称从宿主给的列表里取（用户看到的标题必与列表一致）；拿不到就退回 id。
    const name = options.extensions?.()?.find((row) => row.id === id)?.name ?? id
    // 先开弹窗（空白 + 未保存态），再等响应：点了按钮立刻有反馈，而不是等一次往返。
    editor.value = { id, name, path: '', content: '', saving: false, error: null }
    try {
      const doc = await platform.apiClient.call('getExtensionConfig', { extensionId: id })
      editor.value = editor.value ? { ...editor.value, path: doc.path, content: doc.content } : editor.value
    } catch (error) {
      const detail = errorMessage(error)
      editor.value = editor.value
        ? { ...editor.value, error: detail ? `读取配置失败，请稍后重试（${detail}）` : '读取配置失败，请稍后重试' }
        : editor.value
    }
  }

  function closeExtensionConfig(): void {
    editor.value = null
  }

  function updateExtensionConfig(content: string): void {
    // 改了内容就清掉上一条错误：否则用户修好了还看着旧红字。
    if (editor.value) editor.value = { ...editor.value, content, error: null }
  }

  function formatExtensionConfig(): void {
    if (!editor.value) return
    const pretty = formatConfigText(editor.value.content)
    // 非法 JSON 不覆盖用户的原文（格式化失败 ≠ 内容丢失）。
    if (pretty !== null) editor.value = { ...editor.value, content: pretty, error: null }
  }

  async function saveExtensionConfig(): Promise<void> {
    const cur = editor.value
    if (!cur) return
    const problem = validateConfigText(cur.content)
    if (problem !== null) {
      // 本地校验先拦：这类错误请求根本不该发出（服务端 400 只能给一句通用话术）。
      editor.value = { ...cur, error: problem }
      return
    }
    editor.value = { ...cur, saving: true, error: null }
    try {
      // `silent: true` 的理由：非 silent 的 HTTP 错误会由 http 传输层弹**全局 toast**，
      // 而这次失败要在弹窗内联显示 —— 不静音的话同一次失败会提示两遍。
      await platform.apiClient.call(
        'saveExtensionConfig',
        { extensionId: cur.id, content: cur.content },
        { silent: true },
      )
      platform.feedback.info('配置已保存')
      editor.value = null
    } catch {
      // 失败不报成功、也不关闭：用户的内容与光标都还在原处，可以直接改完再存。
      editor.value = { ...cur, saving: false, error: '保存失败，请检查内容后重试' }
    }
  }

  const workspaceProps: SettingsWorkspaceProps = {
    get general() {
      return store.generalConfig ?? {}
    },
    get llm() {
      return store.llmConfig ?? ({} as LLMWireConfig)
    },
    get toolPermission() {
      return store.toolPermission ?? { tools: {} }
    },
    get mcp() {
      return store.mcpConfig ?? ({} as McpConfig)
    },
    get displayMode() {
      return options.displayMode ? options.displayMode() : store.displayMode
    },
    get serverUrl() {
      return options.serverUrl?.() ?? ''
    },
    get wsUrl() {
      return options.wsUrl?.() ?? ''
    },
    get saving() {
      return store.saving
    },
    get extensions() {
      return options.extensions?.() ?? EMPTY_EXTENSIONS
    },
    get extensionsBusy() {
      return options.extensionsBusy?.() ?? false
    },
    get extensionConfig() {
      return editor.value
    },
    // 面板拿到的是「返回 Promise 的保存」：只有它能让面板区分存成没存成。
    requestSave: (panel, value) => savePanel(panel, value, { quiet: true }),
  }

  const workspaceHandlers: SettingsWorkspaceHandlers = {
    // 兼容入口（宿主 `v-on="workspaceHandlers"` 仍在）：面板已改用 `requestSave`
    // prop，这里只对旧触发方保持「非 quiet + 自己吞掉异常」的老行为。
    save: (panel, value) => {
      void savePanel(panel, value).catch(() => undefined)
    },
    navigate: (ref) => {
      options.onNavigate?.(ref)
    },
    toggleExtension: (id, enabled) => {
      options.onToggleExtension?.(id, enabled)
    },
    reloadExtensions: () => {
      options.onReloadExtensions?.()
    },
    // 五个编辑器 handler 只是把屏幕的 emit 转给上面那台状态机；异步的两个用 `void`
    // 摊平（`SettingsWorkspaceHandlers` 的返回类型是 `void`）。
    openExtensionConfig: (id) => {
      void openExtensionConfig(id)
    },
    closeExtensionConfig: () => {
      closeExtensionConfig()
    },
    updateExtensionConfig: (content) => {
      updateExtensionConfig(content)
    },
    saveExtensionConfig: () => {
      void saveExtensionConfig()
    },
    formatExtensionConfig: () => {
      formatExtensionConfig()
    },
  }

  return {
    store,
    workspaceProps,
    workspaceHandlers,
    refresh,
    savePanel,
    setDisplayMode,
  }
}
