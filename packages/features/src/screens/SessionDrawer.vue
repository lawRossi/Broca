<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CreateSessionParams, Session } from '@broca/protocol'
import SessionDrawerPanel from '../components/session/SessionDrawer.vue'
import SessionList from '../components/session/SessionList.vue'
import SessionSearchFilter from '../components/session/SessionSearchFilter.vue'
import CreateSessionDialog from '../components/session/CreateSessionDialog.vue'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'

const props = withDefaults(
  defineProps<{
    visible: boolean
    sessions: readonly Session[]
    selectedIds?: readonly string[]
    keyword?: string
    mobile?: boolean
    navigation?: NavigationPort | null
    /** 宿主正在创建会话（弹窗按钮显示「正在启动进程...」）。 */
    creating?: boolean
    /**
     * 创建弹窗的工作目录默认值（VS Code 端传当前打开的项目路径）。
     * Web 端不传 → 与改造前一致（空 + 历史建议）。
     *
     * 同一个值也当作会话列表「只看当前项目」开关的**范围**（只用于显示开关与
     * tooltip）：空值 = 没有这个概念 → 开关不出现，列表不过滤。
     */
    defaultWorkspace?: string
    /**
     * 「只看当前项目」开关状态（受控）。
     *
     * 过滤发生在**服务端**（`getSessions` 的 `workspace` 参数），所以状态归宿主的
     * session store 所有：这里只负责显示 + 上抛，不在组件内改列表。
     */
    filterByWorkspace?: boolean
    /** 打开抽屉时直接弹出「创建会话」弹窗（宿主用于「一个会话都没有」时的提示）。 */
    autoCreate?: boolean
  }>(),
  {
    selectedIds: () => [],
    keyword: '',
    mobile: false,
    navigation: undefined,
    creating: false,
    defaultWorkspace: '',
    filterByWorkspace: false,
    autoCreate: false,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  close: []
  'update:keyword': [value: string]
  /** 「只看当前项目」开关：宿主写回 store 并按新范围重拉列表（服务端筛选）。 */
  'update:filterByWorkspace': [value: boolean]
  /** 创建弹窗提交：宿主负责调用 createSession 并决定是否跳转到新会话。 */
  create: [params: CreateSessionParams]
  select: [sessionId: string]
  /** 双击会话卡片：由宿主在「新 tab / 新面板」里打开该会话（不改当前视图）。 */
  openInNew: [sessionId: string]
  remove: [sessionId: string]
  /** 卡片启动/停止 runner 后，宿主重新拉取会话列表（刷新运行状态）。 */
  refresh: []
  /**
   * 轮询 D 拍：宿主**静默**重拉列表（`fetchSessions(undefined, true)`）。
   *
   * 与 `refresh`（用户动作触发，失败要弹提示）分开：轮询每几秒一发，
   * 网络抖动时不能每次都弹「加载会话列表失败」，失败就等下一拍。
   */
  poll: []
}>()

const nav = useScreenNavigation(emit, props.navigation)
const createOpen = ref(false)

/**
 * 筛选后的空态提示。
 *
 * 列表由**服务端**按 `workspace` 过滤（见 `useSessionStore().filterByWorkspace`），所以
 * 「筛选开着且列表为空」= 这个项目下确实没有会话。仍然要把话说清楚：用户很容易以为
 * 会话丢了（明明是同一个后端），提示关掉开关就能看到全部。
 */
const emptyHint = computed(() => (props.filterByWorkspace ? '当前项目下没有会话，关闭「只看当前项目」可查看全部' : ''))

// 抽屉关闭时一并收起创建弹窗，避免宿主关闭抽屉后弹窗仍浮在上面。
// 「一个会话都没有」时宿主传 autoCreate=true：抽屉一打开就弹创建弹窗（提示创建会话）。
watch(
  () => [props.visible, props.autoCreate] as const,
  ([visible, autoCreate]) => {
    if (!visible) createOpen.value = false
    else if (autoCreate) createOpen.value = true
  },
  { immediate: true },
)

/**
 * runner 状态轮询。
 *
 * `runner_status` 是后端 SessionRunner 子进程的**真实进程状态**
 * （starting/alive/shutting_down/dead/error/none），只在「拉列表」那一刻取一次快照。
 * 会话管理页以前只在挂载 / 增删 / 用户点按钮时拉列表，于是：
 *   - 点「启动」后卡片写死 `localStatus='starting'`，启动完成后没有任何请求回来，
 *     状态一直显示 Starting；
 *   - 别处（另一个 tab / 命令行 / 聊天页）启停过的会话，状态永远停在打开页面那一刻。
 *
 * 所以抽屉打开期间按间隔静默重拉：
 *   - 有会话处于过渡态（starting / shutting_down）时加密到 1.5s —— 启动通常几秒内完成，
 *     慢了用户会以为卡在「启动中」；
 *   - 全部稳定后回到 5s：能发现别处的启停变化，又不至于空转；
 *   - 页面隐藏（后台标签页 / 隐藏的 webview）跳过这一拍，不白跑请求。
 *
 * 拉取动作交给宿主（`poll` → `fetchSessions(undefined, true)`）：轮询失败不弹提示。
 */
const POLL_TRANSIENT_MS = 1500
const POLL_IDLE_MS = 5000
/** 过渡态：跑完之前状态还会自己变，需要盯紧一点。 */
const TRANSIENT_STATUSES = new Set(['starting', 'shutting_down', 'stopping'])

let pollTimer: ReturnType<typeof setTimeout> | null = null
let polling = false

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

/** 列表里是否还有会话处于过渡态（决定下一拍的间隔）。 */
function hasTransient(): boolean {
  return props.sessions.some((item) => TRANSIENT_STATUSES.has((item.runner_status ?? '').toLowerCase()))
}

function nextPollDelay(): number {
  return hasTransient() ? POLL_TRANSIENT_MS : POLL_IDLE_MS
}

/** 递归 setTimeout 而不是 setInterval：间隔要随状态（过渡态/稳定）变化。 */
function schedulePoll(delay: number): void {
  clearPollTimer()
  if (!polling) return
  pollTimer = setTimeout(() => {
    pollTimer = null
    if (!polling) return
    if (typeof document !== 'undefined' && document.hidden) {
      schedulePoll(POLL_IDLE_MS)
      return
    }
    emit('poll')
    schedulePoll(nextPollDelay())
  }, delay)
}

function startPolling(): void {
  if (polling) return
  polling = true
  // 打开即取一次最新快照：挂载时的列表可能已经放了很久（抽屉是常驻挂载的浮层）。
  emit('poll')
  schedulePoll(nextPollDelay())
}

function stopPolling(): void {
  polling = false
  clearPollTimer()
}

watch(
  () => props.visible,
  (visible) => {
    if (visible) startPolling()
    else stopPolling()
  },
)

// 放在 onMounted 而不是 watch(immediate)：抽屉在两端都是「常驻挂载、只切显隐」，
// setup 期间同步 emit 会落在父组件 render 里（handler 立刻改 store 状态）。
onMounted(() => {
  if (props.visible) startPolling()
})

// 列表刷新后出现过渡态（点了启动）→ 立刻切到快节奏，别让 5s 的慢拍拖住「启动中」。
watch(hasTransient, (transient) => {
  if (!polling || !transient) return
  schedulePoll(POLL_TRANSIENT_MS)
})

onBeforeUnmount(stopPolling)

function open(sessionId: string): void {
  // I02/I03: selecting a session closes the drawer and returns to chat.
  emit('select', sessionId)
  nav.go('chat', { session_id: sessionId })
}

/**
 * 双击卡片：在**新 tab / 新面板**打开该会话。
 *
 * 只把事件交给宿主 —— 这里既不能 `emit('select')`（宿主会把它当成「同列换面板」，
 * 双击就退化成单击），也不能 `nav.go`（那是当前视图内的路由跳转）。宿主各自决定
 * 「新 tab」的含义：Web 是浏览器新标签页，VS Code 是旁边的编辑器组。
 */
function openInNew(sessionId: string): void {
  emit('openInNew', sessionId)
}

function openCreate(): void {
  createOpen.value = true
}
</script>

<template>
  <SessionDrawerPanel
    :visible="visible"
    :mobile="mobile"
    :keyword="keyword"
    @update:visible="emit('close')"
    @update:keyword="emit('update:keyword', $event)"
  >
    <SessionSearchFilter
      :keyword="keyword"
      :workspace-scope="defaultWorkspace"
      :filter-by-workspace="filterByWorkspace"
      @update:keyword="emit('update:keyword', $event)"
      @update:filter-by-workspace="emit('update:filterByWorkspace', $event)"
      @create="openCreate"
    />
    <SessionList
      :sessions="sessions"
      :selected-ids="selectedIds"
      :double-click-open="!mobile"
      :empty-hint="emptyHint"
      @open="open"
      @open-in-new="openInNew"
      @select="emit('select', $event)"
      @remove="emit('remove', $event)"
      @refresh="emit('refresh')"
    />
    <slot />

    <!-- 「创建」按钮弹出的创建会话弹窗（与 main 分支 web 的 CreateSessionDialog 对齐） -->
    <CreateSessionDialog
      v-model:visible="createOpen"
      :sessions="sessions"
      :creating="creating"
      :default-workspace="defaultWorkspace"
      :mobile="mobile"
      @create="emit('create', $event)"
    />
  </SessionDrawerPanel>
</template>
