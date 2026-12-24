import './styles.css'
import { getDefaultConfig, type VoiceConfig } from '../shared/config'
import type { VoiceApi } from '../shared/ipcTypes'
import { computeBallColor } from '../shared/connectionState'
import { beginDrag, dragMove, endDrag, initialDragState } from '../shared/ballDrag'
import {
  applyTurnEnd,
  applyTurnStart,
  mergeAgentRunStates,
  type AgentRunState,
} from '../shared/agentStatusMerge'
import { abbreviateSessionId, hasMoreSessions, nextSessionSkip, pickDefaultAgent } from '../shared/selection'
import { formatContextSize } from '../shared/contextSize'
import { formatElapsed } from '../shared/elapsed'
import {
  completeFiles,
  createSession,
  deleteSession,
  fetchAgents,
  fetchCommands,
  fetchLLMProviders,
  fetchLLMModels,
  fetchSessions,
  getHomeDirectory,
  listFiles,
  restartRunner,
  stopRunner,
  uploadFile,
  type AgentSummary,
  type CommandInfo,
  type FileListEntry,
  type LlmModel,
  type LlmProvider,
  type SessionSummary,
  type UploadedFileData,
} from './rest'
import {
  applyCompletion,
  detectCompletionToken,
  resolveOptions,
  type CompletionOption,
  type CompletionSource,
  type CompletionToken,
} from '../shared/completion'
import {
  buildCreateSessionParams,
  emptyCreateSessionForm,
  SESSION_CATEGORY_OPTIONS,
  type CreateSessionFormState,
} from '../shared/createSessionForm'
import {
  canStartRunner,
  canStopRunner,
  normalizeRunnerStatus,
  sessionStatusClass,
  sessionStatusLabel,
} from '../shared/sessionStatus'
import { RealtimeConnection } from './socket'
import { LocalVad } from './vad'
import { asrWsUrlFromRest, transcribeSegment } from './asr'
import { appendText, clearText } from '../shared/textBuffer'
import {
  planAutoSend,
  shouldAutoSend,
  type UserMessageFileRef,
} from '../shared/sendMode'
import { canAbort } from '../shared/abort'
import {
  belongsToSelection,
  classifyAgentMessage,
  compactText,
  feedDisplayText,
  parseAgentResponseData,
  shouldShowFeed,
  type FeedItem,
  type RawAgentMessage,
} from '../shared/messageFeed'
import { pickLastReplyText, shouldSpeak, toSpeakable, type ReplyFragment } from '../shared/ttsReply'
import { replyAutoDismissMs } from '../shared/replyBubble'
import { renderMarkdown } from '@broca/protocol'
import { voiceSelectOptions, normalizeVoiceOptions, type VoiceOption } from '../shared/ttsVoices'
import { shouldBargeIn } from '../shared/bargein'
import { shouldSuppressVad } from '../shared/echoGuard'
import { shouldStopTtsOnAgentMessage } from '../shared/ttsStopOnMessage'
import { decideVadOnVisibility, type VadVisibilityState } from '../shared/vadVisibility'
import {
  activeRequest,
  classifyPermissionSpeech,
  dialogExpiryMs,
  enqueueRequest,
  parseAgentQuery,
  parsePermissionRequest,
  parseRequestResolved,
  permissionChoices,
  removeRequest,
  removeRequestsByAgent,
  requestAnnouncement,
  type PendingRequest,
  type RawInteractionMessage,
} from '../shared/interaction'
import { TtsController } from './tts'

declare global {
  interface Window {
    voiceApi: VoiceApi
  }
}

// ---------- state ----------
let config: VoiceConfig
let sessions: SessionSummary[] = []
let sessionsTotal = 0
let sessionsSkip = 0
let sessionsLimit = 20
let sessionsKeyword = ''
// 删除确认：第一次点击「删除」→ 按钮变「确认删除?」，再次点击才真正删除；超时自动复位
let pendingDeleteId: string | null = null
let pendingDeleteTimer: ReturnType<typeof setTimeout> | null = null
let selectedSessionId: string | null = null
let agents: AgentSummary[] = []
let selectedAgentId: string | null = null
let agentMenuOpen = false // 选择面板里点击 session 后才展开 agent 二级菜单
let agentMenuTop = 0 // 二级联动菜单的定位（视口坐标，对齐点击的 session 行）
let agentMenuLeft = 0
let agentStates: Record<string, AgentRunState> = {}
// 每个 agent 进入 running 的时刻（ms）→ 供 running→idle 保护的宽限期判定（见 agentStatusMerge）
const runningSince: Record<string, number> = {}
let socketConnected = false
let isSpeaking = false // 由本地 VAD 驱动（Task 2.1）
let selectionNotice = ''
let pendingText = '' // 识别文本缓冲区（Task 2.2 / 2.3）
let latestFeedItem: FeedItem | null = null // 最新一条实时消息（只展示最新一个，覆盖式，复用状态展示区）
let turnFragments: ReplyFragment[] = [] // 当前 turn 的 agent_response 分片（TTS，Task 3.2.1）
// 最终回复文本气泡状态（markdown 渲染；自动结束规则见 shared/replyBubble.ts）
let replyBubbleTimer: ReturnType<typeof setTimeout> | null = null
let replyBubbleVisible = false
// barge-in 打断播报后气泡先保留，等真正识别到 ASR 文本再收起（见 recognizeSegment）
let replyBubbleAwaitingAsr = false
// 未决的交互请求队列（ask_user / 权限），FIFO 只展示队首，多余以「还有 N 个」提示
let pendingRequests: PendingRequest[] = []
const requestTimers = new Map<string, ReturnType<typeof setTimeout>>()
// 当前渲染中的 ask 弹窗对应的 requestId（用于按需重建选项列表/清空输入框）
let renderedAskId: string | null = null
// 悬浮球拖动状态（区分点击/拖动；拖动期间不切换指针穿透、抑制误触点击）
const ballDrag = initialDragState()
// 悬浮球 hover 上下文徽标：当前选中 agent 是否有可展示的上下文大小
let ballContextAvailable = false
// 上下文徽标是否正处于 hover 展示中（展示时让位给运行计时，避免球心重叠）
let ballContextShowing = false
// ---------- 创建会话（弹窗）状态 ----------
let csForm: CreateSessionFormState = emptyCreateSessionForm()
let createProviders: LlmProvider[] = []
let createModels: LlmModel[] = []
let createSubmitting = false
// 工作目录选择器状态（浏览目录用）
let wpCurrentPath = ''
let wpParentPath: string | null = null
// ---------- 输入框（手动打开 / 补全 / 附件）状态 ----------
// 手动打开输入框：点击「📝」→ 弹出并聚焦 voice-bar（空文本时也保持可见）
let composeOpen = false
// 已上传文件（发送前暂存，跟随 user_message 一起发；含上传中/失败状态）
interface AttachedFile {
  id: number
  name: string
  status: 'uploading' | 'success' | 'error'
  data?: UploadedFileData
  error?: string
}
let attachedFiles: AttachedFile[] = []
let nextAttachedFileId = 1
// 补全下拉状态（仅末尾 token；异步解析用 seq 丢弃过期响应）
let completionToken: CompletionToken | null = null
let completionOptions: readonly CompletionOption[] = []
let completionActiveIndex = -1
let completionSeq = 0
let commandsCache: CompletionOption[] | null = null
const clientId: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `dv-${Date.now()}`

const localVad = new LocalVad()

const tts = new TtsController({
  onDegrade: (message) => showBanner(message, 'warn'),
  onSpeakingChange: () => {
    // 回复气泡的收起不再跟随 TTS 生命周期：自然播完（finish）/ barge-in 打断 / 手动停止播报
    // 都不自动关，只由显式触发点（新 turn / 新消息 / 切换选中 / 报错 / 关开关 / 手动 ×）收起。
    render()
  },
})

/** TTS 播报中且有新消息到来（属于当前选中会话/Agent）→ 立即停掉播报（新消息抢占，非 barge-in）。 */
function stopTtsIfSpeaking(): void {
  if (tts.isSpeaking) tts.stop()
}

/** 统一写入 agentStates 并维护 runningSince（进入 running 记时刻，离开即清）。 */
function applyAgentStates(next: Record<string, AgentRunState>): void {
  const now = Date.now()
  for (const id of Object.keys(next)) {
    if (next[id] === 'running') {
      if (runningSince[id] === undefined) runningSince[id] = now
    } else {
      delete runningSince[id]
    }
  }
  agentStates = next
}

/** 从后端重新拉取 agent 列表并对账四态（trustIdle=重连/打断后按 DB 权威降级卡住的 running）。 */
async function resyncAgents(trustIdle: boolean): Promise<void> {
  if (!selectedSessionId) return
  try {
    agents = await fetchAgents(config.backend.restUrl, selectedSessionId)
    applyAgentStates(
      mergeAgentRunStates(agents, agentStates, {
        now: Date.now(),
        runningSince,
        trustIdle,
      }),
    )
    render()
  } catch {
    // 网络抖动：忽略（连接态由 socket 反映）
  }
}

const realtime = new RealtimeConnection({
  onConnect: () => {
    socketConnected = true
    render()
    maybeResendBuffer() // 发送通道恢复 → auto 模式补发暂存文本（G3/F15）
    void resyncAgents(true) // 重连期间可能丢失 turn_end 等事件 → 按 DB 权威重新对账
  },
  onDisconnect: () => {
    socketConnected = false
    // 断线：所有 agent 视为未连接
    const next: Record<string, AgentRunState> = {}
    for (const id of Object.keys(agentStates)) next[id] = 'disconnected'
    applyAgentStates(next)
    render()
  },
  onConnectError: () => {
    socketConnected = false
    render()
  },
  onTurnStart: (agentId) => {
    applyAgentStates(applyTurnStart(agentStates, agentId))
    if (agentId === selectedAgentId) {
      turnFragments = []
      tts.stop() // 新一轮开始 → 上一轮播报立即停止（不朗读旧回复残句）
      dismissReplyBubble() // 新一轮开始 → 上一轮回复文本气泡一起收起
      latestFeedItem = null // 新一轮开始 → 徽标回显「运行中」，等新活动覆盖
    }
    render()
  },
  onTurnEnd: (agentId) => {
    applyAgentStates(applyTurnEnd(agentStates, agentId))
    // 该 agent 的 turn 已结束 → 它自己的未决交互请求都已失效（应答/超时）；
    // 只清这个 agent 的，不能清掉其它（非选中）agent 仍在等待的弹窗。
    dropRequestsForAgent(agentId)
    if (agentId === selectedAgentId) {
      triggerReply() // 展示本轮最终回复文本 +（TTS 开启时）播报该回复
      latestFeedItem = null // 一轮结束 → 徽标回显最终状态（空闲/暂停）
    }
    render()
  },
  onAgentMessage: (message) => {
    handleAgentMessage(message)
  },
  onAgentQuery: (message) => {
    const raw = message as RawInteractionMessage
    const req = parseAgentQuery(raw)
    if (!req) return
    // 订阅的是整个 session：ask_user 来自该会话任意 agent 都要响应（回执仍发给发起 agent）
    if (!isInteractionForSession(raw)) return
    enqueueInteraction(req)
  },
  onPermissionRequest: (message) => {
    const raw = message as RawInteractionMessage
    const req = parsePermissionRequest(raw)
    if (!req) return
    // 同一会话任意 agent 的权限请求都要响应
    if (!isInteractionForSession(raw)) return
    enqueueInteraction(req)
  },
  onRequestResolved: (message) => {
    const raw = message as RawInteractionMessage
    const resolved = parseRequestResolved(raw)
    if (!resolved) return
    // request_resolved 的 sender_id 是应答端/服务端（非 agent），只按 session 过滤
    if (!isInteractionForSession(raw)) return
    dropRequest(resolved.requestId)
  },
  onError: (message) => {
    handleErrorMessage(message)
  },
})

// ---------- DOM helpers ----------
const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T
const ballEl = () => $<HTMLDivElement>('#ball')
const badgeEl = () => $<HTMLDivElement>('#badge')
const bannerEl = () => $<HTMLDivElement>('#banner')
const sessionListEl = () => $<HTMLUListElement>('#session-list')
const agentListEl = () => $<HTMLUListElement>('#agent-list')
const selectionPanelEl = () => $<HTMLElement>('#selection-panel')
const configPopupEl = () => $<HTMLElement>('#config-popup')
const createSessionPopupEl = () => $<HTMLElement>('#create-session-popup')
const workspacePickerEl = () => $<HTMLElement>('#workspace-picker')

function showBanner(text: string, kind: 'warn' | 'error' = 'warn'): void {
  const el = bannerEl()
  el.className = `banner ${kind === 'error' ? 'error' : ''}`
  el.textContent = ''
  const span = document.createElement('span')
  span.className = 'banner-text'
  span.textContent = text
  const close = document.createElement('button')
  close.className = 'banner-close'
  close.textContent = '×'
  close.title = '关闭'
  close.setAttribute('data-hit', '')
  close.addEventListener('click', (e) => {
    e.stopPropagation()
    hideBanner()
  })
  el.appendChild(span)
  el.appendChild(close)
}

/** 隐藏横幅（关闭按钮 / 联动操作）。 */
function hideBanner(): void {
  const el = bannerEl()
  el.className = 'banner hidden'
  el.textContent = ''
}

/** 仅当当前展示的是「错误」横幅时自动关闭（告警/提示横幅保留，交由用户手动关闭）。 */
function hideErrorBannerIfShown(): void {
  const el = bannerEl()
  if (el.classList.contains('error') && !el.classList.contains('hidden')) {
    hideBanner()
  }
}

const STATE_TEXT: Record<AgentRunState, string> = {
  disconnected: '未连接',
  running: '运行中',
  paused: '暂停',
  idle: '空闲',
}

// ---------- orb 能量（音量驱动 Siri 式光球脉动）----------
/** 设置光球能量（0..1）——驱动 .orb 缩放脉动；由本地 VAD 帧的 RMS 更新。 */
function setEnergy(v: number): void {
  const e = Math.max(0, Math.min(1, v))
  ballEl().style.setProperty('--energy', e.toFixed(3))
}

function pushRms(rms: number): void {
  setEnergy(rms * 6)
}

// ---------- render ----------
/** 刷新悬浮球 hover 上下文徽标文本（fixture：仅数字变化，显隐由 hover 控制）。 */
function updateBallContext(): void {
  const ctxEl = document.querySelector<HTMLElement>('#ball-context')
  const numEl = document.querySelector<HTMLElement>('#ball-context .ctx-num')
  if (!ctxEl || !numEl) return
  const agent = selectedAgentId ? agents.find((a) => a.agent_id === selectedAgentId) : undefined
  const text = formatContextSize(agent?.last_context_length)
  ballContextAvailable = text !== ''
  numEl.textContent = text
  // 无数据 / 鼠标未 hover 时隐藏（hover 显隐由 setupPointerPassthrough 控制）
  if (!ballContextAvailable) ctxEl.classList.remove('show')
}

/**
 * 刷新悬浮球运行计时：选中 agent「运行中」且配置开启（ballTimer）时展示已运行时长，
 * 字体/模糊风格与上下文徽标一致；hover 展示上下文时让位（避免球心重叠）。
 */
function updateBallTimer(): void {
  const timerEl = document.querySelector<HTMLElement>('#ball-timer')
  const textEl = document.querySelector<HTMLElement>('#ball-timer .timer-text')
  if (!timerEl || !textEl) return
  const running = Boolean(selectedAgentId && agentStates[selectedAgentId] === 'running')
  const show = running && config?.ballTimer !== false && !ballContextShowing
  if (!show) {
    timerEl.classList.remove('show')
    return
  }
  const since = selectedAgentId ? runningSince[selectedAgentId] : undefined
  textEl.textContent = formatElapsed(since === undefined ? 0 : Date.now() - since)
  timerEl.classList.add('show')
}

function render(): void {
  const selectedStatus = selectedAgentId ? agentStates[selectedAgentId] : undefined
  const color = computeBallColor({ socketConnected, selectedAgentStatus: selectedStatus, isSpeaking })
  const ball = ballEl()
  const ttsPlaying = tts.isSpeaking
  ball.className = color
  // TTS 播报中给悬浮球加声波效果（外扩同心圆波纹），并提示「点击停止播报」
  ball.classList.toggle('tts-speaking', ttsPlaying)
  document.querySelector<HTMLElement>('.tts-wave')?.classList.toggle('active', ttsPlaying)
  ball.title = ttsPlaying ? '点击停止播报' : '拖动移动位置'
  if (!isSpeaking) setEnergy(0)
  updateBallContext()
  updateBallTimer()

  const badgeState: AgentRunState = selectedAgentId ? (selectedStatus ?? 'disconnected') : 'disconnected'
  const badge = badgeEl()
  badge.dataset.state = badgeState
  // 实时消息复用状态展示区（徽标）：有最新活动时覆盖显示（思考中 / 工具调用），否则显示状态文案
  const badgeText = document.querySelector<HTMLElement>('#badge-text')
  const showLatest = shouldShowFeed(config.showMessages) && latestFeedItem !== null
  if (badgeText) {
    if (showLatest && latestFeedItem) {
      badgeText.textContent = latestFeedItem.text
      badge.dataset.feed = latestFeedItem.kind
    } else {
      badgeText.textContent = STATE_TEXT[badgeState]
      delete badge.dataset.feed
    }
  }

  // 打断按钮在状态展示区末尾，仅选中 agent「运行中 / 暂停」时展示并可用（G3/F10）
  const abortBtn = document.querySelector<HTMLButtonElement>('#btn-abort')
  if (abortBtn) {
    const canAb = canAbort(selectedStatus)
    abortBtn.classList.toggle('hidden', !canAb)
    abortBtn.disabled = !canAb
  }

  renderSessions()
  renderAgents()
  renderVoiceBar()
  renderControls()
}

/** 手动控制按钮（录音开关）的外观同步。 */
function renderControls(): void {
  const micBtn = document.querySelector<HTMLButtonElement>('#btn-mic')
  if (micBtn) {
    const running = localVad.isRunning
    micBtn.textContent = running ? '🔇' : '🎤'
    micBtn.title = running ? '暂停录音（麦克风）' : '恢复录音（麦克风）'
    micBtn.classList.toggle('muted', !running)
  }
}

function renderSessions(): void {
  const list = sessionListEl()
  list.innerHTML = ''
  for (const s of sessions) {
    const li = document.createElement('li')
    li.className = 'session-row'
    if (s.session_id === selectedSessionId) li.classList.add('selected')

    // 主文本（session_id · description），可截断
    const main = document.createElement('span')
    main.className = 'session-main'
    // session_id 折叠（前面折叠，保留尾部），description 完整展示不截断
    const idSpan = document.createElement('span')
    idSpan.className = 'session-id'
    idSpan.textContent = abbreviateSessionId(s.session_id)
    idSpan.title = s.session_id
    main.appendChild(idSpan)
    if (s.description) {
      const desc = document.createElement('span')
      desc.className = 'session-desc'
      desc.textContent = s.description
      desc.title = s.description
      main.appendChild(desc)
    }
    li.appendChild(main)

    // 状态徽标（runner_status 归一）
    const status = normalizeRunnerStatus(s.runner_status)
    const badge = document.createElement('span')
    badge.className = `session-status ${sessionStatusClass(status)}`
    badge.textContent = sessionStatusLabel(status)
    badge.title = `Runner 状态：${s.runner_status ?? 'none'}`
    li.appendChild(badge)

    // 启停按钮：运行中/启动中→停止；已停止/异常/未知→启动；停止中禁用
    const toggleBtn = document.createElement('button')
    toggleBtn.className = 'session-act session-toggle'
    const canStop = canStopRunner(status)
    const canStart = canStartRunner(status)
    toggleBtn.textContent = canStop ? '停止' : canStart ? '启动' : '…'
    toggleBtn.title = canStop ? '停止 Runner 进程' : canStart ? '启动 Runner 进程' : '状态切换中'
    toggleBtn.disabled = !canStop && !canStart
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation() // 不触发选中会话
      void handleToggleRunner(s)
    })
    li.appendChild(toggleBtn)

    // 删除按钮（两段式确认，避免误删 / 原生弹窗）
    const delBtn = document.createElement('button')
    delBtn.className = 'session-act session-del'
    const confirming = pendingDeleteId === s.session_id
    if (confirming) delBtn.classList.add('confirming')
    delBtn.textContent = confirming ? '确认删除?' : '删除'
    delBtn.title = confirming ? '再次点击确认删除该会话' : '删除会话'
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void handleDeleteClick(s)
    })
    li.appendChild(delBtn)

    li.addEventListener('click', () => {
      agentMenuOpen = true // 点击 session → 展开右侧 agent 联动菜单
      const rect = li.getBoundingClientRect()
      agentMenuTop = Math.round(rect.top)
      agentMenuLeft = Math.round(rect.right + 8)
      void selectSession(s.session_id)
    })
    list.appendChild(li)
  }
  const start = sessionsTotal === 0 ? 0 : sessionsSkip + 1
  const end = sessionsSkip + sessions.length
  $('#session-pageinfo').textContent = `${start}-${end} / 共 ${sessionsTotal}`
  const prev = $<HTMLButtonElement>('#session-prev')
  const next = $<HTMLButtonElement>('#session-next')
  prev.disabled = sessionsSkip <= 0
  next.disabled = !hasMoreSessions(sessionsTotal, sessionsSkip, sessionsLimit)
}

/** 启动/停止某会话的 Runner，成功后刷新列表（并延迟再刷一次以反映异步状态过渡）。 */
async function handleToggleRunner(s: SessionSummary): Promise<void> {
  const status = normalizeRunnerStatus(s.runner_status)
  try {
    if (canStopRunner(status)) {
      await stopRunner(config.backend.restUrl, s.session_id)
    } else if (canStartRunner(status)) {
      await restartRunner(config.backend.restUrl, s.session_id)
    } else {
      return
    }
    await loadSessions()
    // 后端 start/stop 是异步的（starting / stopping），稍后再拉一次拿到稳态
    setTimeout(() => void loadSessions(), 1500)
  } catch (e) {
    showBanner(`操作失败：${(e as Error).message}`, 'error')
  }
}

/** 删除按钮点击：先进入确认态，再次点击才真正删除。 */
async function handleDeleteClick(s: SessionSummary): Promise<void> {
  if (pendingDeleteId !== s.session_id) {
    setPendingDelete(s.session_id)
    return
  }
  setPendingDelete(null)
  try {
    await deleteSession(config.backend.restUrl, s.session_id)
    if (selectedSessionId === s.session_id) {
      // 删的是当前选中会话 → 清空选中态并退订
      selectedSessionId = null
      selectedAgentId = null
      agents = []
      latestFeedItem = null
      clearAllRequests()
      dismissReplyBubble()
      realtime.subscribe('')
    }
    await loadSessions()
  } catch (e) {
    showBanner(`删除失败：${(e as Error).message}`, 'error')
  }
}

/** 设置/清除「待确认删除」的会话 id，并刷新列表（含超时自动复位）。 */
function setPendingDelete(sessionId: string | null): void {
  if (pendingDeleteTimer) {
    clearTimeout(pendingDeleteTimer)
    pendingDeleteTimer = null
  }
  pendingDeleteId = sessionId
  if (sessionId) {
    pendingDeleteTimer = setTimeout(() => {
      pendingDeleteId = null
      pendingDeleteTimer = null
      renderSessions()
    }, 4000)
  }
  renderSessions()
}

function renderAgents(): void {
  const menu = document.querySelector<HTMLElement>('#agent-menu')
  const panelOpen = !selectionPanelEl().classList.contains('hidden')
  // 二级联动菜单：仅在面板打开且点击过 session 后、浮在会话行右侧显示
  if (!menu || !agentMenuOpen || !panelOpen) {
    menu?.classList.add('hidden')
    return
  }
  menu.classList.remove('hidden')
  menu.style.top = `${agentMenuTop}px`
  menu.style.left = `${agentMenuLeft}px`
  const list = agentListEl()
  list.innerHTML = ''
  // main-agent 排在最前，其余保持后端原顺序
  const ordered = [...agents].sort(
    (a, b) => (b.role === 'main-agent' ? 1 : 0) - (a.role === 'main-agent' ? 1 : 0)
  )
  for (const a of ordered) {
    const li = document.createElement('li')
    // 只展示 agent 名字（name，如 Broca / explorer；缺失回落 agent_id）
    li.textContent = a.name || a.agent_id
    if (a.agent_id === selectedAgentId) li.classList.add('selected')
    li.addEventListener('click', () => void selectAgent(a.agent_id))
    list.appendChild(li)
  }
  $('#agent-notice').textContent = selectionNotice
}

/** 收起 agent 二级联动菜单。 */
function resetAgentMenu(): void {
  agentMenuOpen = false
  document.querySelector<HTMLElement>('#agent-menu')?.classList.add('hidden')
}

// ---------- selection ----------
async function loadSessions(): Promise<void> {
  try {
    const page = await fetchSessions(config.backend.restUrl, {
      skip: sessionsSkip,
      limit: sessionsLimit,
      keyword: sessionsKeyword || undefined,
    })
    sessions = page.sessions
    sessionsTotal = page.total
    render()
  } catch (e) {
    showBanner(`拉取会话失败：${(e as Error).message}`, 'error')
  }
}

async function selectSession(sessionId: string): Promise<void> {
  selectedSessionId = sessionId
  selectionNotice = ''
  latestFeedItem = null
  turnFragments = []
  clearAllRequests() // 切换会话 → 旧会话的未决交互弹窗作废
  tts.stop()
  dismissReplyBubble()
  realtime.subscribe(sessionId)
  try {
    agents = await fetchAgents(config.backend.restUrl, sessionId)
  } catch (e) {
    agents = []
    showBanner(`拉取 agent 失败：${(e as Error).message}`, 'error')
  }
  // 默认 agent：优先沿用 config 里持久化的（若仍存在），否则 role=main-agent / 退化为首个
  const persisted =
    config.selection.sessionId === sessionId && config.selection.agentId &&
    agents.some((a) => a.agent_id === config.selection.agentId)
      ? config.selection.agentId
      : null
  if (persisted) {
    selectedAgentId = persisted
  } else {
    const pick = pickDefaultAgent(agents.map((a) => ({ agent_id: a.agent_id, role: a.role })))
    selectedAgentId = pick.agentId
    if (pick.reason === 'no-agent') selectionNotice = '该会话没有可用的 agent'
    else if (pick.degraded) selectionNotice = '该会话无 main-agent，已退化到首个可用 agent'
  }
  // 用 REST 结果初始化四态
  applyAgentStates(mergeAgentRunStates(agents, agentStates, { now: Date.now(), runningSince }))
  await persistSelection()
  render()
}

async function selectAgent(agentId: string): Promise<void> {
  selectedAgentId = agentId
  selectionNotice = ''
  latestFeedItem = null
  turnFragments = []
  clearAllRequests() // 切换 agent → 旧 agent 的未决交互弹窗作废
  tts.stop()
  dismissReplyBubble()
  await persistSelection()
  render()
}

async function persistSelection(): Promise<void> {
  const next: VoiceConfig = {
    ...config,
    selection: {
      ...(selectedSessionId ? { sessionId: selectedSessionId } : {}),
      ...(selectedAgentId ? { agentId: selectedAgentId } : {}),
    },
  }
  const ack = await window.voiceApi.saveConfig(next)
  if (ack.ok) config = ack.config
}

// ---------- 本地 VAD（Task 2.1）----------
let deviceLostPending = false
let vadBusy = false

function stopSpeaking(): void {
  if (isSpeaking) {
    isSpeaking = false
    render()
  }
}

async function startVad(): Promise<void> {
  if (localVad.isRunning || vadBusy) return
  vadBusy = true
  try {
    await localVad.start(config.vad, {
    onSpeechRealStart: () => {
      if (echoSuppress()) return
      if (shouldBargeIn({ speaking: true, ttsPlaying: tts.isSpeaking })) {
        // barge-in 打断播报：别立马收起最终回复气泡——保留它，等真正识别到 ASR 文本再收起
        if (replyBubbleVisible) replyBubbleAwaitingAsr = true
        tts.stop() // 播报可打断（barge-in）
      }
      isSpeaking = true
      render()
    },
    onSpeechEnd: (segment) => {
      if (echoSuppress()) return
      isSpeaking = false
      render()
      enqueueRecognize(segment) // 一段语音 → 送 ASR（Task 2.2）
    },
    onVadMisfire: () => {
      if (echoSuppress()) return
      stopSpeaking()
    },
    onFrameProcessed: (rms) => {
      if (echoSuppress()) return
      pushRms(rms)
    },
    onError: (error) => {
      stopSpeaking()
      // 权限被拒 / 无设备 / 资产加载失败 → 可见提示，不崩溃（G3/F7/F14）
      showBanner(`麦克风不可用：${error.message}`, 'error')
    },
    onDeviceLost: (error) => {
      stopSpeaking()
      deviceLostPending = true
      showBanner(`${error.message}，请重新接入麦克风`, 'error')
    },
  })
  // 回音保护退化提示：AEC 不生效时朗读期间静默 VAD（不可打断，G5/F5）
  if (localVad.isRunning && !localVad.aecEffective) {
    showBanner('回声消除不可用，朗读时将静默麦克风（不支持语音打断）', 'warn')
  }
  } finally {
    vadBusy = false
  }
  render()
}

/** 手动暂停/恢复录音（本地 VAD 采集）。 */
async function toggleMic(): Promise<void> {
  if (vadBusy) return
  if (localVad.isRunning) {
    stopSpeaking()
    await localVad.stop()
  } else {
    await startVad()
  }
  render()
}

// 悬浮球可见性 → 隐藏时自动停止录音，重新显示时按需恢复（纯逻辑见 shared/vadVisibility.ts）
let vadVisibility: VadVisibilityState = { pausedByHide: false }

/** 主进程通知悬浮球 show/hide 时调用：隐藏停录音、显示（此前因隐藏而停的才）恢复录音。 */
async function handleVisibilityChange(visible: boolean): Promise<void> {
  const decision = decideVadOnVisibility(vadVisibility, visible, localVad.isRunning)
  vadVisibility = decision.state
  if (decision.stopVad) {
    stopSpeaking()
    await localVad.stop()
    render()
  } else if (decision.resumeVad) {
    await startVad()
  }
}

/** 回音保护：朗读中且回采无法被 AEC 消掉 → 静默 VAD（半双工退化，G5/F5）。 */
function echoSuppress(): boolean {
  return shouldSuppressVad({
    ttsPlaying: tts.isSpeaking,
    aecEffective: localVad.aecEffective,
    ttsEchoCancelable: tts.echoCancelable,
  })
}

// ---------- ask_user / 权限 交互闭环 ----------

/** 请求/广播是否属于当前选中会话（订阅整个 session → 不按 agent 过滤）。 */
function isInteractionForSession(raw: RawInteractionMessage): boolean {
  if (!selectedSessionId) return false
  return raw.subscription === selectedSessionId || raw.room === selectedSessionId
}

/** 把请求入队，并（若成为队首）TTS 朗读。 */
function enqueueInteraction(req: PendingRequest): void {
  const before = pendingRequests.length
  pendingRequests = enqueueRequest(pendingRequests, req)
  if (pendingRequests.length === before) return // 同 request_id 已存在 → 忽略
  // 本地兜底定时器：服务端超时 + 5s 宽限后自动关窗（对齐 Web armTimer）
  const existing = requestTimers.get(req.requestId)
  if (existing) clearTimeout(existing)
  requestTimers.set(
    req.requestId,
    setTimeout(() => dropRequest(req.requestId), dialogExpiryMs(req.timeout)),
  )
  const active = activeRequest(pendingRequests)
  if (active && active.requestId === req.requestId) announceRequest(req)
  renderInteraction()
}

/** 从队列移除某请求；若移除的是队首，则播报/展示下一个。 */
function dropRequest(requestId: string): void {
  const wasActive = activeRequest(pendingRequests)?.requestId === requestId
  const timer = requestTimers.get(requestId)
  if (timer) clearTimeout(timer)
  requestTimers.delete(requestId)
  pendingRequests = removeRequest(pendingRequests, requestId)
  if (wasActive) {
    const next = activeRequest(pendingRequests)
    if (next) announceRequest(next)
  }
  renderInteraction()
}

/** 清空所有未决请求（切换会话/agent、turn 结束时调用）。 */
function clearAllRequests(): void {
  for (const timer of requestTimers.values()) clearTimeout(timer)
  requestTimers.clear()
  pendingRequests = []
  renderInteraction()
}

/** 移除某个 agent 的未决请求（该 agent 的 turn 结束时其请求都已失效）。 */
function dropRequestsForAgent(agentId: string): void {
  const removed = pendingRequests.filter((r) => r.agentId === agentId)
  if (removed.length === 0) return
  const wasActiveId = activeRequest(pendingRequests)?.requestId
  for (const r of removed) {
    const t = requestTimers.get(r.requestId)
    if (t) clearTimeout(t)
    requestTimers.delete(r.requestId)
  }
  pendingRequests = removeRequestsByAgent(pendingRequests, agentId)
  // 队首被移除 → 播报新的队首（若是其它 agent 的请求）
  const newActive = activeRequest(pendingRequests)
  if (newActive && newActive.requestId !== wasActiveId) announceRequest(newActive)
  renderInteraction()
}

/** TTS 朗读请求（TTS 开启时）；用户可打断（barge-in）后语音作答。 */
function announceRequest(req: PendingRequest): void {
  // 新交互请求抢占 → 收起上一条回复文本气泡
  dismissReplyBubble()
  if (!config?.tts?.enabled) return
  const speakable = toSpeakable(requestAnnouncement(req))
  if (!speakable) return
  // 新请求（ask_user / 权限）到来成为队首 → 停掉正在进行的朗读（旧回复 / 上一条请求），再朗读本条
  tts.stop()
  tts.speak(speakable, { voiceName: config.tts.voice })
}

/** 回答 ask_user（回执 user_answer）；成功后关闭该弹窗。 */
function answerAsk(answer: string): void {
  const active = activeRequest(pendingRequests)
  if (!active || active.kind !== 'ask') return
  const text = answer.trim()
  if (!text) return
  const emitted = realtime.sendUserAnswer({
    receiverId: active.agentId,
    subscription: selectedSessionId ?? '',
    senderId: clientId,
    requestId: active.requestId,
    answer: text,
    onAckError: (m) => showBanner(`回答发送失败：${m}`, 'error'),
  })
  if (!emitted) {
    showBanner('回答未发出：发送通道未连接，弹窗保留', 'warn')
    return
  }
  const input = document.querySelector<HTMLInputElement>('#ask-input')
  if (input) input.value = ''
  dropRequest(active.requestId)
}

/** 应答权限请求（回执 permission_response）；成功后关闭该弹窗。 */
function respondPermission(granted: boolean, sessionAction?: 'allow' | 'forbid'): void {
  const active = activeRequest(pendingRequests)
  if (!active || active.kind !== 'permission') return
  const emitted = realtime.sendPermissionResponse({
    receiverId: active.agentId,
    subscription: selectedSessionId ?? '',
    senderId: clientId,
    requestId: active.requestId,
    granted,
    sessionAction,
    onAckError: (m) => showBanner(`权限响应发送失败：${m}`, 'error'),
  })
  if (!emitted) {
    showBanner('权限响应未发出：发送通道未连接，弹窗保留', 'warn')
    return
  }
  dropRequest(active.requestId)
}

/**
 * 语音文本路由：有未决交互请求时，把 ASR 文本当成应答而不是普通用户消息。
 * 返回 true 表示已消费（调用方不再走自动发送/累加待发送）。
 */
function routeVoiceToInteraction(text: string): boolean {
  const active = activeRequest(pendingRequests)
  if (!active) return false
  if (active.kind === 'ask') {
    answerAsk(text)
    return true
  }
  const decision = classifyPermissionSpeech(text)
  if (decision === 'grant') {
    respondPermission(true)
    return true
  }
  if (decision === 'deny') {
    respondPermission(false)
    return true
  }
  showBanner('没听清是否允许，请说「允许」或「拒绝」，或点按钮', 'warn')
  return true
}

function renderInteraction(): void {
  const active = activeRequest(pendingRequests)
  const rest = pendingRequests.length - 1
  renderAskDialog(active && active.kind === 'ask' ? active : null, rest)
  renderPermissionDialog(active && active.kind === 'permission' ? active : null, rest)
}

function setQueueCount(sel: string, rest: number): void {
  const el = document.querySelector<HTMLElement>(sel)
  if (!el) return
  if (rest > 0) {
    el.textContent = `还有 ${rest} 个待处理`
    el.classList.remove('hidden')
  } else {
    el.classList.add('hidden')
  }
}

function renderAskDialog(req: PendingRequest | null, rest: number): void {
  const el = document.querySelector<HTMLElement>('#ask-dialog')
  if (!el) return
  if (!req || req.kind !== 'ask') {
    el.classList.add('hidden')
    renderedAskId = null
    return
  }
  el.classList.remove('hidden')
  setQueueCount('#ask-queue', rest)
  document.querySelector<HTMLElement>('#ask-question')!.textContent = req.question
  if (renderedAskId === req.requestId) return // 同一请求不重建（避免打断输入）
  renderedAskId = req.requestId
  const list = document.querySelector<HTMLUListElement>('#ask-options')!
  list.innerHTML = ''
  for (const opt of req.options) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.className = 'ask-option'
    const name = document.createElement('span')
    name.className = 'opt-name'
    name.textContent = opt.name
    btn.appendChild(name)
    if (opt.description) {
      const desc = document.createElement('span')
      desc.className = 'opt-desc'
      desc.textContent = opt.description
      btn.appendChild(desc)
    }
    btn.addEventListener('click', () => answerAsk(opt.name))
    li.appendChild(btn)
    list.appendChild(li)
  }
  const input = document.querySelector<HTMLInputElement>('#ask-input')
  if (input) {
    input.value = ''
    input.focus()
  }
}

function renderPermissionDialog(req: PendingRequest | null, rest: number): void {
  const el = document.querySelector<HTMLElement>('#perm-dialog')
  if (!el) return
  if (!req || req.kind !== 'permission') {
    el.classList.add('hidden')
    return
  }
  el.classList.remove('hidden')
  setQueueCount('#perm-queue', rest)
  document.querySelector<HTMLElement>('#perm-message')!.textContent = req.message
  const actions = document.querySelector<HTMLElement>('#perm-actions')!
  actions.innerHTML = ''
  for (const choice of permissionChoices(req.requestType)) {
    const btn = document.createElement('button')
    btn.className = `perm-choice ${choice.granted ? 'grant' : 'deny'}`
    const label = document.createElement('span')
    label.className = 'perm-label'
    label.textContent = choice.label
    btn.appendChild(label)
    const desc = document.createElement('span')
    desc.className = 'perm-desc'
    desc.textContent = choice.description
    btn.appendChild(desc)
    btn.addEventListener('click', () => respondPermission(choice.granted, choice.sessionAction))
    actions.appendChild(btn)
  }
}

// ---------- ASR（Task 2.2）----------
let asrChain: Promise<void> = Promise.resolve()

/** 串行化每段识别（保序，避免并发段文本交错）。 */
function enqueueRecognize(segment: Float32Array): void {
  asrChain = asrChain.then(() => recognizeSegment(segment)).catch(() => {})
}

async function recognizeSegment(segment: Float32Array): Promise<void> {
  try {
    const text = await transcribeSegment(asrWsUrlFromRest(config.backend.restUrl), segment)
    if (!text) return
    // barge-in 打断后保留的最终回复气泡：等真正识别到 ASR 文本时才收起
    if (replyBubbleAwaitingAsr) dismissReplyBubble()
    // 有未决的 ask_user / 权限请求 → 语音文本当作应答（交互闭环），不按普通消息发送
    if (routeVoiceToInteraction(text)) return
    if (shouldAutoSend(config.sendMode)) {
      handleAutoSend(text)
    } else {
      pendingText = appendText(pendingText, text)
      renderVoiceBar()
    }
  } catch (e) {
    // 后端 ASR 报错 / 服务不可用 / 端点缺失 → 可见错误提示、不崩溃（G3/F8）
    showBanner(`识别失败：${(e as Error).message}`, 'error')
  }
}

function canSendToAgent(): boolean {
  return Boolean(selectedAgentId && selectedSessionId && realtime.connected)
}

function trySend(content: string, files?: UserMessageFileRef[]): boolean {
  if (!selectedAgentId || !selectedSessionId) return false
  return realtime.sendUserMessage({
    receiverId: selectedAgentId,
    subscription: selectedSessionId,
    content,
    senderId: clientId,
    files,
    onAckError: (m) => showBanner(`发送失败：${m}`, 'error'),
  })
}

function handleAutoSend(segmentText: string): void {
  const available = canSendToAgent()
  const plan = planAutoSend(pendingText, segmentText, available)
  if (plan.toSend !== null) {
    if (trySend(plan.toSend)) {
      pendingText = plan.nextBuffer // 发送成功 → 清空（同段只发一次，G3/F4）
    } else {
      pendingText = appendText(pendingText, segmentText) // 竞态失败 → 保留
      showBanner('发送失败，识别文本已暂存', 'warn')
    }
  } else {
    pendingText = plan.nextBuffer
    if (!available) showBanner('发送通道未连接，识别文本已暂存，连接恢复后可发送', 'warn')
  }
  renderVoiceBar()
}

function handleManualSend(): void {
  const available = canSendToAgent()
  const files = collectSendableFiles()
  const hasText = pendingText.trim().length > 0
  if (!hasText && files.length === 0) {
    renderVoiceBar()
    return
  }
  if (attachedFiles.some((f) => f.status === 'uploading')) {
    showBanner('文件上传中，请稍候再发送', 'warn')
    return
  }
  if (attachedFiles.some((f) => f.status === 'error')) {
    showBanner('有文件上传失败，请移除后重试', 'warn')
    return
  }
  if (!available) {
    showBanner('发送通道未连接，内容已暂存', 'warn')
    renderVoiceBar()
    return
  }
  // 纯附件也可发送（对齐 web）；空文本时不带 content 负责走 files
  const content = hasText ? pendingText : ''
  if (trySend(content, files.length ? files : undefined)) {
    pendingText = ''
    attachedFiles = []
    composeOpen = false
    clearCompletion()
    document.querySelector<HTMLTextAreaElement>('#voice-text')?.blur()
  } else {
    showBanner('发送失败，内容已暂存', 'warn')
  }
  renderVoiceBar()
}

/** 发送通道恢复后，auto 模式补发暂存文本（G3/F15）。 */
function maybeResendBuffer(): void {
  if (!pendingText) return
  if (!config || !shouldAutoSend(config.sendMode)) return
  if (trySend(pendingText)) {
    pendingText = ''
    renderVoiceBar()
  }
}

/** 向选中 agent 发送打断（G3/F9-F11）：运行中/暂停可用，只作用于选中会话/agent。 */
function handleAbort(): void {
  const status = selectedAgentId ? agentStates[selectedAgentId] : undefined
  if (!canAbort(status)) return
  if (!selectedAgentId || !selectedSessionId) return
  const emitted = realtime.sendAbort({
    receiverId: selectedAgentId,
    subscription: selectedSessionId,
    senderId: clientId,
    onAckError: (m) => showBanner(`打断失败：${m}`, 'error'),
  })
  if (!emitted) {
    showBanner('打断失败：发送通道未连接', 'error')
    return
  }
  // 打断后对账：若 turn 其实早已结束（turn_end 丢失导致 UI 卡「运行中」），
  // abort 是空操作、不会再发 turn_end → 这里主动按 DB 权威把卡住的 running 清掉。
  setTimeout(() => void resyncAgents(true), 1000)
}

const VOICE_TEXT_MAX_HEIGHT = 64

/** 让 ASR 文本框按内容自动增高（自动换行后完整展示，超过上限再内部滚动）。 */
function autoGrowVoiceText(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, VOICE_TEXT_MAX_HEIGHT)}px`
}

function renderVoiceBar(): void {
  const bar = document.querySelector<HTMLElement>('#voice-bar')
  const textEl = document.querySelector<HTMLTextAreaElement>('#voice-text')
  if (!bar || !textEl) return
  // 仅在内容不同步时写入，避免用户在编辑时被重置光标/输入
  if (textEl.value !== pendingText) textEl.value = pendingText
  // 输入框聚焦 / 手动打开 / 有待发送文本或附件时保持可见，避免正在编辑或已选内容被隐藏
  const focused = document.activeElement === textEl
  const hasFiles = attachedFiles.length > 0
  const hidden = !pendingText && !focused && !composeOpen && !hasFiles
  bar.classList.toggle('hidden', hidden)
  // 手动输入框（composeOpen）显示上传按钮、隐藏清除；ASR 文本预览（非 compose）隐藏上传、显示清除
  document.querySelector<HTMLElement>('#voice-attach')?.classList.toggle('hidden', !composeOpen)
  document.querySelector<HTMLElement>('#voice-clear')?.classList.toggle('hidden', composeOpen)
  // 先显示再量高（隐藏态 scrollHeight 为 0）
  if (!hidden) autoGrowVoiceText(textEl)
  renderVoiceFiles()
  renderCompletion()
}

// ---------- 输入框附件（上传 / 粘贴 / 选择）----------
function collectSendableFiles(): UserMessageFileRef[] {
  const out: UserMessageFileRef[] = []
  for (const f of attachedFiles) {
    if (f.status !== 'success' || !f.data) continue
    const d = f.data
    out.push({
      name: d.name,
      url: d.url,
      path: d.path,
      size: d.size,
      type: d.type,
      local_path: d.local_path,
      sha256: d.sha256,
      upload_time: d.upload_time,
    })
  }
  return out
}

async function uploadOneRecord(record: AttachedFile, file: File): Promise<void> {
  try {
    const data = await uploadFile(config.backend.restUrl, file)
    record.data = data
    record.status = 'success'
  } catch (e) {
    record.status = 'error'
    record.error = (e as Error).message
  }
  renderVoiceBar()
}

async function addFilesAndUpload(files: File[]): Promise<void> {
  if (files.length === 0) return
  for (const file of files) {
    const record: AttachedFile = {
      id: nextAttachedFileId++,
      name: file.name || `pasted-${Date.now()}`,
      status: 'uploading',
    }
    attachedFiles.push(record)
    void uploadOneRecord(record, file)
  }
  renderVoiceBar()
}

function renderVoiceFiles(): void {
  const wrap = document.querySelector<HTMLElement>('#voice-files')
  if (!wrap) return
  if (attachedFiles.length === 0) {
    wrap.classList.add('hidden')
    wrap.innerHTML = ''
    return
  }
  wrap.classList.remove('hidden')
  wrap.innerHTML = ''
  for (const f of attachedFiles) {
    const chip = document.createElement('span')
    chip.className = 'file-chip'
    if (f.status === 'uploading') chip.classList.add('uploading')
    if (f.status === 'error') chip.classList.add('error')
    const name = document.createElement('span')
    name.className = 'file-chip-name'
    name.textContent = f.name
    name.title = f.status === 'error' && f.error ? `${f.name}（${f.error}）` : f.name
    chip.appendChild(name)
    if (f.status === 'uploading') {
      const st = document.createElement('span')
      st.className = 'file-chip-state'
      st.textContent = '上传中…'
      chip.appendChild(st)
    } else if (f.status === 'error') {
      const st = document.createElement('span')
      st.className = 'file-chip-state'
      st.textContent = '失败'
      chip.appendChild(st)
    }
    const rm = document.createElement('button')
    rm.className = 'file-chip-remove'
    rm.textContent = '×'
    rm.title = '移除'
    rm.addEventListener('click', (e) => {
      e.stopPropagation()
      attachedFiles = attachedFiles.filter((x) => x.id !== f.id)
      renderVoiceBar()
    })
    chip.appendChild(rm)
    wrap.appendChild(chip)
  }
}

/** 粘贴文件/截图 → 自动上传（对齐 web ChatInput.onPaste）。纯文件剪贴板阻止默认插入。 */
async function handleVoicePaste(e: ClipboardEvent): Promise<void> {
  const items = e.clipboardData?.items
  if (!items || !items.length) return
  const files: File[] = []
  let hasStringItem = false
  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (!file) continue
      // 截图粘贴时名字常为空或固定 image.png → 用 pasted-<ts>.<ext> 避免覆盖
      if (!file.name || file.name === 'image.png') {
        const ext = file.type.split('/')[1] || 'png'
        files.push(new File([file], `pasted-${Date.now()}.${ext}`, { type: file.type }))
      } else {
        files.push(file)
      }
    } else if (item.kind === 'string') {
      hasStringItem = true
    }
  }
  if (files.length === 0) return
  if (!hasStringItem) e.preventDefault()
  composeOpen = true
  await addFilesAndUpload(files)
  renderVoiceBar()
}

// ---------- 输入框补全（/ 命令 · # 文件）----------
function currentSessionWorkspace(): string {
  if (!selectedSessionId) return ''
  const s = sessions.find((x) => x.session_id === selectedSessionId)
  return s?.workspace ?? ''
}

async function resolveFileCompletions(query: string): Promise<CompletionOption[]> {
  try {
    const list = await completeFiles(config.backend.restUrl, {
      base: currentSessionWorkspace(),
      prefix: query,
    })
    return list.map((f) => ({
      id: f.path,
      label: f.is_dir ? `${f.path}/` : f.path,
      description: f.name,
    }))
  } catch {
    return []
  }
}

async function resolveCommandCompletions(query: string): Promise<CompletionOption[]> {
  if (!commandsCache) {
    try {
      const cmds: CommandInfo[] = await fetchCommands(config.backend.restUrl)
      commandsCache = cmds.map((c) => ({
        id: c.name,
        label: c.name,
        description: c.short_description || c.description,
      }))
    } catch {
      commandsCache = []
    }
  }
  const needle = query.toLowerCase()
  return commandsCache.filter((c) => !query || c.label.toLowerCase().includes(needle))
}

const completionSources: CompletionSource[] = [
  { trigger: '#', resolve: (q) => resolveFileCompletions(q) },
  { trigger: '/', resolve: (q) => resolveCommandCompletions(q) },
]

async function onVoiceInput(): Promise<void> {
  const textEl = document.querySelector<HTMLTextAreaElement>('#voice-text')
  if (!textEl) return
  pendingText = textEl.value
  autoGrowVoiceText(textEl)
  const token = detectCompletionToken(textEl.value)
  completionToken = token
  if (!token) {
    completionOptions = []
    completionActiveIndex = -1
    renderCompletion()
    return
  }
  const seq = ++completionSeq
  const opts = await resolveOptions(completionSources, token)
  if (seq !== completionSeq) return // 过期响应（已切到别的 token）
  completionOptions = opts
  completionActiveIndex = opts.length > 0 ? 0 : -1
  renderCompletion()
}

function renderCompletion(): void {
  const list = document.querySelector<HTMLUListElement>('#voice-completion')
  if (!list) return
  if (!completionToken || completionOptions.length === 0) {
    list.classList.add('hidden')
    list.innerHTML = ''
    return
  }
  list.classList.remove('hidden')
  list.innerHTML = ''
  const trigger = completionToken.trigger
  completionOptions.forEach((opt, idx) => {
    const li = document.createElement('li')
    if (idx === completionActiveIndex) li.classList.add('active')
    const prefix = document.createElement('span')
    prefix.className = 'comp-prefix'
    prefix.textContent = trigger
    li.appendChild(prefix)
    const name = document.createElement('span')
    name.className = 'comp-name'
    name.textContent = opt.label
    li.appendChild(name)
    if (opt.description) {
      const desc = document.createElement('span')
      desc.className = 'comp-desc'
      desc.textContent = opt.description
      li.appendChild(desc)
    }
    // mousedown 阻止默认以保持输入框焦点，再选中
    li.addEventListener('mousedown', (e) => {
      e.preventDefault()
      void chooseCompletion(opt)
    })
    list.appendChild(li)
  })
}

function moveCompletion(delta: number): void {
  if (completionOptions.length === 0) return
  const count = completionOptions.length
  completionActiveIndex =
    completionActiveIndex < 0
      ? delta > 0
        ? 0
        : count - 1
      : (completionActiveIndex + delta + count) % count
  renderCompletion()
}

async function chooseCompletion(option: CompletionOption): Promise<void> {
  const textEl = document.querySelector<HTMLTextAreaElement>('#voice-text')
  if (!textEl || !completionToken) return
  const token = completionToken
  // 目录补全（label 以 / 结尾）：保留触发符与斜杠、不加空格 → 重新解析下一级目录
  if (option.label.endsWith('/')) {
    const next = `${textEl.value.slice(0, token.start)}${token.trigger}${option.label}`
    textEl.value = next
    pendingText = next
    autoGrowVoiceText(textEl)
    const found = detectCompletionToken(next)
    completionToken = found
    if (!found) {
      completionOptions = []
      completionActiveIndex = -1
      renderCompletion()
      return
    }
    const seq = ++completionSeq
    const opts = await resolveOptions(completionSources, found)
    if (seq !== completionSeq) return
    completionOptions = opts
    completionActiveIndex = opts.length > 0 ? 0 : -1
    renderCompletion()
    return
  }
  const next = applyCompletion(textEl.value, token, option)
  textEl.value = next
  pendingText = next
  autoGrowVoiceText(textEl)
  completionToken = null
  completionOptions = []
  completionActiveIndex = -1
  completionSeq++ // 丢弃在途解析
  renderCompletion()
  textEl.focus()
  const len = next.length
  textEl.setSelectionRange(len, len)
}

function clearCompletion(): void {
  completionToken = null
  completionOptions = []
  completionActiveIndex = -1
  completionSeq++
  renderCompletion()
}

/** 切换「手动输入框」：点击发送图标弹出并聚焦 voice-bar（空文本也保持可见）。 */
function toggleCompose(): void {
  composeOpen = !composeOpen
  if (composeOpen) {
    renderVoiceBar()
    document.querySelector<HTMLTextAreaElement>('#voice-text')?.focus()
  } else {
    clearCompletion()
    document.querySelector<HTMLTextAreaElement>('#voice-text')?.blur()
    renderVoiceBar()
  }
}

/** 输入框/ASR 文本预览是否当前可见。 */
function isVoiceBarVisible(): boolean {
  const bar = document.querySelector<HTMLElement>('#voice-bar')
  return !!bar && !bar.classList.contains('hidden')
}

/** 输入框失焦 / 点击外部时隐藏（有待发送文本或附件时保持可见，避免丢失草稿）。 */
function dismissCompose(): void {
  if (!composeOpen) return
  composeOpen = false
  // 主动移除焦点：点击悬浮球时 pointerdown 的 preventDefault 会阻止默认失焦，
  // 若不主动 blur，renderVoiceBar 仍会因 focused===true 而保持可见。
  const textEl = document.querySelector<HTMLTextAreaElement>('#voice-text')
  if (textEl && document.activeElement === textEl) textEl.blur()
  clearCompletion()
  renderVoiceBar()
}

// ---------- 实时消息（复用状态展示区徽标，只展示最新一个，覆盖式；Task 3.1）----------
function pushFeedMessage(raw: unknown): void {
  if (!shouldShowFeed(config.showMessages)) return
  const msg = raw as RawAgentMessage
  if (
    !belongsToSelection(msg, {
      sessionId: selectedSessionId,
      agentId: selectedAgentId,
    })
  )
    return
  const classified = classifyAgentMessage(msg)
  if (!classified) return
  // 展示策略：思考→「思考中」；工具调用→具体工具名；回复→不展示
  const text = feedDisplayText(classified)
  if (text === null) return
  // 只保留最新一条，覆盖上一条（不再累积成列表）
  latestFeedItem = {
    id: classified.id,
    kind: classified.kind,
    text: compactText(text),
    mergeKey: classified.mergeKey,
  }
  render()
}

function handleAgentMessage(raw: unknown): void {
  const msg = raw as RawAgentMessage
  // 新消息到来（属于当前选中会话/Agent）→ 若正在播报则立即停止（新消息抢占，非 barge-in）
  if (
    shouldStopTtsOnAgentMessage(
      msg,
      { sessionId: selectedSessionId, agentId: selectedAgentId },
      tts.isSpeaking,
    )
  ) {
    tts.stop()
    dismissReplyBubble()
  }
  // 新消息到来（属于当前选中会话/Agent）→ 自动关闭残留的错误横幅（恢复正常即收起报错）
  if (belongsToSelection(msg, { sessionId: selectedSessionId, agentId: selectedAgentId })) {
    hideErrorBannerIfShown()
  }
  pushFeedMessage(msg)
  collectTtsFragment(msg)
}

/** 取非空字符串字段（trim 后）。 */
function nonEmptyStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * 错误消息（server / agent 发出）→ 横幅展示（横幅带 × 可手动关闭）。
 * - 带会话字段的消息必须属于当前会话；server 直发（无会话字段）总是展示；
 * - server 错误（sender_id 为 'server'/空）总是展示；agent 错误只响应选中 agent。
 */
function handleErrorMessage(raw: unknown): void {
  const msg = raw as {
    sender_id?: string
    agent_id?: string
    subscription?: string
    room?: string
    data?: unknown
  }
  const sender = msg.sender_id
  const isServer = !sender || sender === 'server'
  const hasSession = typeof msg.subscription === 'string' || typeof msg.room === 'string'
  if (
    hasSession &&
    (!selectedSessionId ||
      (msg.subscription !== selectedSessionId && msg.room !== selectedSessionId))
  ) {
    return
  }
  if (
    !isServer &&
    (!selectedAgentId || (sender !== selectedAgentId && msg.agent_id !== selectedAgentId))
  ) {
    return
  }
  const data = (typeof msg.data === 'object' && msg.data !== null ? msg.data : {}) as Record<
    string,
    unknown
  >
  const content = nonEmptyStr(data.content) || nonEmptyStr(data.message) || '发生未知错误'
  const code = nonEmptyStr(data.error_code) || nonEmptyStr(data.code)
  // 属于当前选中会话/Agent（或被展示的 server）错误 → 停掉正在进行的播报，让用户关注错误横幅
  stopTtsIfSpeaking()
  dismissReplyBubble()
  showBanner(code ? `错误：${content}（${code}）` : `错误：${content}`, 'error')
}

/** 收集选中 agent 的 agent_response 分片（供 turn_end 时按 index 拼完整回复，Task 3.2.1）。 */
function collectTtsFragment(msg: RawAgentMessage): void {
  if (msg.message_type !== 'agent_response') return
  if (
    !belongsToSelection(msg, {
      sessionId: selectedSessionId,
      agentId: selectedAgentId,
    })
  )
    return
  const parsed = parseAgentResponseData(msg.data)
  if (!parsed) return
  turnFragments.push({
    message_id: typeof msg.message_id === 'string' ? msg.message_id : undefined,
    content: parsed.content,
    reasoning_content: parsed.reasoning_content,
    index: parsed.index,
  })
}

/**
 * turn_end 触发：取本轮最后一条回复文本——展示文本气泡 +（TTS 开启时）按句流水线朗读。
 *
 * 顺序：先 tts.speak（同步把 isSpeaking 置真）再 showReplyBubble，气泡据此决定
 * 「跟随 TTS 生命周期自动结束」还是「阅读时长兜底定时消失」（见 shared/replyBubble.ts）。
 */
function triggerReply(): void {
  const fragments = turnFragments
  turnFragments = []
  const text = pickLastReplyText(fragments)
  if (!text) return
  // TTS 开启且可朗读 → 先起播（只播报最终回复，句子级流水线，G5）
  if (shouldSpeak(config.tts.enabled)) {
    const speakable = toSpeakable(text)
    if (speakable) tts.speak(speakable, { voiceName: config.tts.voice })
  }
  // 展示最终回复文本（markdown 渲染）；无论 TTS 开关都展示
  showReplyBubble(text)
}

/** 展示最终回复文本气泡（markdown 渲染）；自动结束规则见 shared/replyBubble.ts。 */
function showReplyBubble(text: string): void {
  const el = document.querySelector<HTMLElement>('#reply-bubble')
  const content = document.querySelector<HTMLElement>('#reply-content')
  if (!el || !content) return
  content.innerHTML = renderMarkdown(text)
  el.classList.remove('hidden')
  replyBubbleVisible = true
  replyBubbleAwaitingAsr = false // 新气泡展示：清除上一轮遗留的「等 ASR 文本再收」标记
  // 清理上一个兜底定时器，按「当前是否正在朗读」重新决定是否设定时器
  if (replyBubbleTimer) {
    clearTimeout(replyBubbleTimer)
    replyBubbleTimer = null
  }
  const ms = replyAutoDismissMs(text, tts.isSpeaking)
  if (ms !== null) {
    replyBubbleTimer = setTimeout(() => dismissReplyBubble(), ms)
  }
}

/** 关闭最终回复文本气泡（手动点 × / TTS 播完或被中断 / 新 turn / 切换选中 等自动结束触发点）。 */
function dismissReplyBubble(): void {
  if (replyBubbleTimer) {
    clearTimeout(replyBubbleTimer)
    replyBubbleTimer = null
  }
  replyBubbleAwaitingAsr = false
  if (!replyBubbleVisible) return
  replyBubbleVisible = false
  document.querySelector<HTMLElement>('#reply-bubble')?.classList.add('hidden')
  const content = document.querySelector<HTMLElement>('#reply-content')
  if (content) content.innerHTML = ''
}

// 设备重新接入后恢复聆听（G3/F16）：devicechange 时若因掉线停了 VAD 则重试
function setupDeviceRecovery(): void {
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (deviceLostPending && !localVad.isRunning) {
      void startVad().then(() => {
        if (localVad.isRunning) {
          deviceLostPending = false
          showBanner('麦克风已恢复', 'warn')
        }
      })
    }
  })
}

// ---------- periodic refresh（paused / disconnected，G2/F8）----------
async function periodicRefresh(): Promise<void> {
  await resyncAgents(false)
}

// ---------- config change（广播订阅，G6/F1、G6/F5）----------
function onConfigChanged(next: VoiceConfig): void {
  const prev = config
  config = next
  if (prev.backend.socketUrl !== next.backend.socketUrl) {
    realtime.reconnectTo(next.backend.socketUrl)
  }
  if (prev.backend.restUrl !== next.backend.restUrl) {
    void loadSessions().then(() => {
      if (selectedSessionId) return selectSession(selectedSessionId)
    })
  }
  // VAD 配置（阈值/时长）即时生效（G3/F1）
  if (JSON.stringify(prev.vad) !== JSON.stringify(next.vad)) {
    localVad.updateOptions(next.vad)
  }
  // TTS 开关关闭 → 立即中止当前朗读（G5/F1）；回复文本气泡跟随收起
  if (prev.tts.enabled && !next.tts.enabled) {
    tts.stop()
    dismissReplyBubble()
  }
  render()
}

// ---------- config popup ----------
const CFG_FIELDS: Array<{
  path: string
  label: string
  type: 'text' | 'number' | 'bool' | 'select'
  options?: Array<string | VoiceOption>
}> = [
  { path: 'backend.restUrl', label: '后端 REST 地址', type: 'text' },
  { path: 'backend.socketUrl', label: '后端 Socket 地址', type: 'text' },
  { path: 'vad.minSilenceMs', label: 'VAD 静音阈值 (ms)', type: 'number' },
  { path: 'vad.minSpeechMs', label: 'VAD 最短语音 (ms)', type: 'number' },
  { path: 'vad.threshold', label: 'VAD 阈值 (0-1)', type: 'number' },
  { path: 'sendMode', label: '发送模式', type: 'select', options: ['auto', 'enter'] },
  { path: 'showMessages', label: '展示消息', type: 'bool' },
  { path: 'ballTimer', label: '运行计时显示', type: 'bool' },
  { path: 'tts.enabled', label: 'TTS 播报', type: 'bool' },
  { path: 'tts.voice', label: 'TTS 音色（Edge）', type: 'select' },
]

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], obj)
}
function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.')
  let cur = obj
  for (let i = 0; i < keys.length - 1; i++) {
    if (typeof cur[keys[i]] !== 'object' || cur[keys[i]] === null) cur[keys[i]] = {}
    cur = cur[keys[i]] as Record<string, unknown>
  }
  cur[keys[keys.length - 1]] = value
}

function buildConfigForm(cfg: VoiceConfig): void {
  const form = $('#config-form')
  form.innerHTML = ''
  for (const f of CFG_FIELDS) {
    const wrap = document.createElement('div')
    wrap.className = f.type === 'bool' ? 'field field-bool' : 'field'
    const label = document.createElement('label')
    label.textContent = f.label
    wrap.appendChild(label)
    const val = getPath(cfg, f.path)
    let input: HTMLElement
    if (f.type === 'bool') {
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = Boolean(val)
      cb.dataset.path = f.path
      cb.dataset.kind = 'bool'
      input = cb
    } else if (f.type === 'select') {
      const sel = document.createElement('select')
      const opts =
        f.path === 'tts.voice'
          ? voiceSelectOptions(typeof val === 'string' ? val : undefined)
          : normalizeVoiceOptions(f.options)
      const curVal = val === undefined ? '' : String(val)
      for (const opt of opts) {
        const o = document.createElement('option')
        o.value = opt.value
        o.textContent = opt.label
        if (curVal === opt.value) o.selected = true
        sel.appendChild(o)
      }
      sel.dataset.path = f.path
      sel.dataset.kind = 'select'
      input = sel
    } else {
      const inp = document.createElement('input')
      inp.type = 'text'
      inp.value = val === undefined ? '' : String(val)
      inp.dataset.path = f.path
      inp.dataset.kind = f.type
      input = inp
    }
    wrap.appendChild(input)
    form.appendChild(wrap)
  }
}

function readConfigForm(): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(config) as unknown as Record<string, unknown>
  const inputs = document.querySelectorAll<HTMLElement>('#config-form [data-path]')
  inputs.forEach((el) => {
    const path = el.dataset.path as string
    const kind = el.dataset.kind
    if (kind === 'bool') {
      setPath(out, path, (el as HTMLInputElement).checked)
    } else if (kind === 'select') {
      const value = (el as HTMLSelectElement).value
      if (path === 'tts.voice' && value === '') {
        // 选「默认」= 不指定音色
        const tts = out.tts as Record<string, unknown>
        delete tts.voice
      } else {
        setPath(out, path, value)
      }
    } else if (kind === 'number') {
      const raw = (el as HTMLInputElement).value.trim()
      const num = raw === '' ? Number.NaN : Number(raw)
      setPath(out, path, num)
    } else {
      const raw = (el as HTMLInputElement).value
      if (path === 'tts.voice' && raw.trim() === '') {
        // 置空 = 不指定音色
        const tts = out.tts as Record<string, unknown>
        delete tts.voice
      } else {
        setPath(out, path, raw)
      }
    }
  })
  return out
}

async function saveConfigFromPopup(): Promise<void> {
  const raw = readConfigForm()
  const ack = await window.voiceApi.saveConfig(raw)
  const errEl = $('#config-errors')
  if (!ack.ok) {
    errEl.textContent = ack.errors.join('\n')
    errEl.classList.remove('hidden')
    return
  }
  errEl.classList.add('hidden')
  config = ack.config
  closeConfigPopup()
  render()
}

function openConfigPopup(): void {
  buildConfigForm(config)
  $('#config-errors').classList.add('hidden')
  configPopupEl().classList.remove('hidden')
  selectionPanelEl().classList.add('hidden')
  createSessionPopupEl().classList.add('hidden')
  closeWorkspacePicker()
  resetAgentMenu()
}
function closeConfigPopup(): void {
  configPopupEl().classList.add('hidden')
}

// ---------- 创建会话弹窗 ----------
/** 渲染会话类型卡片式单选，并把选中态同步到 UI。 */
function renderCategoryOptions(): void {
  const wrap = document.querySelector<HTMLElement>('#cs-category')
  if (!wrap) return
  wrap.innerHTML = ''
  for (const opt of SESSION_CATEGORY_OPTIONS) {
    const label = document.createElement('label')
    label.className = 'category-option'
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'cs-category'
    radio.value = opt.value
    radio.checked = csForm.category === opt.value
    radio.addEventListener('change', () => {
      if (radio.checked) csForm.category = opt.value
      syncCategoryCards()
    })
    label.appendChild(radio)
    const text = document.createElement('span')
    text.className = 'cat-text'
    const title = document.createElement('span')
    title.className = 'cat-title'
    title.textContent = opt.label
    const hint = document.createElement('span')
    hint.className = 'cat-hint'
    hint.textContent = opt.hint
    text.appendChild(title)
    text.appendChild(hint)
    label.appendChild(text)
    wrap.appendChild(label)
  }
  syncCategoryCards()
}

function syncCategoryCards(): void {
  document.querySelectorAll<HTMLElement>('#cs-category .category-option').forEach((el) => {
    const input = el.querySelector<HTMLInputElement>('input[type="radio"]')
    el.classList.toggle('checked', Boolean(input?.checked))
  })
}

function populateProviderSelect(): void {
  const sel = document.querySelector<HTMLSelectElement>('#cs-provider')
  if (!sel) return
  sel.innerHTML = ''
  const def = document.createElement('option')
  def.value = ''
  def.textContent = '默认（不指定）'
  sel.appendChild(def)
  for (const p of createProviders) {
    const o = document.createElement('option')
    o.value = p.id
    o.textContent = p.name || p.id
    sel.appendChild(o)
  }
  sel.value = csForm.provider
}

function populateModelSelect(): void {
  const sel = document.querySelector<HTMLSelectElement>('#cs-model')
  if (!sel) return
  sel.innerHTML = ''
  const def = document.createElement('option')
  def.value = ''
  def.textContent = csForm.provider ? '提供商默认模型' : '请先选择提供商'
  sel.appendChild(def)
  for (const m of createModels) {
    const o = document.createElement('option')
    o.value = m.id
    o.textContent = m.name || m.id
    sel.appendChild(o)
  }
  sel.disabled = !csForm.provider
  sel.value = csForm.model
}

async function loadCreateProviders(): Promise<void> {
  try {
    createProviders = await fetchLLMProviders(config.backend.restUrl)
  } catch {
    createProviders = []
  }
  populateProviderSelect()
}

async function loadCreateModels(provider: string): Promise<void> {
  if (!provider) {
    createModels = []
    if (csForm.provider === '') populateModelSelect()
    return
  }
  let models: LlmModel[] = []
  try {
    models = await fetchLLMModels(config.backend.restUrl, provider)
  } catch {
    models = []
  }
  // 慢响应 / 已切到别的提供商 → 丢弃，避免覆盖新列表
  if (csForm.provider !== provider) return
  createModels = models
  // 只有一个可选模型时直接回填（对齐 web 版行为）
  if (models.length === 1) csForm.model = models[0].id
  populateModelSelect()
}

function onProviderChange(): void {
  const sel = document.querySelector<HTMLSelectElement>('#cs-provider')
  csForm.provider = sel?.value ?? ''
  csForm.model = ''
  createModels = []
  populateModelSelect()
  void loadCreateModels(csForm.provider)
}

function setCreateSubmitting(busy: boolean): void {
  createSubmitting = busy
  const btn = document.querySelector<HTMLButtonElement>('#cs-submit')
  if (btn) {
    btn.disabled = busy
    btn.textContent = busy ? '正在启动进程...' : '创建'
  }
}

function resetCreateSessionForm(): void {
  csForm = emptyCreateSessionForm()
  createProviders = []
  createModels = []
  const desc = document.querySelector<HTMLInputElement>('#cs-description')
  if (desc) desc.value = ''
  const ws = document.querySelector<HTMLInputElement>('#cs-workspace')
  if (ws) ws.value = ''
  renderCategoryOptions()
  populateProviderSelect()
  populateModelSelect()
  const errEl = document.querySelector<HTMLElement>('#cs-errors')
  if (errEl) {
    errEl.classList.add('hidden')
    errEl.textContent = ''
  }
  setCreateSubmitting(false)
}

function openCreateSessionPopup(): void {
  resetCreateSessionForm()
  selectionPanelEl().classList.add('hidden')
  configPopupEl().classList.add('hidden')
  resetAgentMenu()
  createSessionPopupEl().classList.remove('hidden')
  void loadCreateProviders()
}

function closeCreateSessionPopup(): void {
  createSessionPopupEl().classList.add('hidden')
  closeWorkspacePicker()
}

async function handleCreateSessionSubmit(): Promise<void> {
  if (createSubmitting) return
  const errEl = document.querySelector<HTMLElement>('#cs-errors')
  if (errEl) {
    errEl.classList.add('hidden')
    errEl.textContent = ''
  }
  // 从 DOM 读取最新输入（用户可能在弹窗里编辑过描述/工作目录）
  csForm.description = document.querySelector<HTMLInputElement>('#cs-description')?.value ?? ''
  csForm.workspace = document.querySelector<HTMLInputElement>('#cs-workspace')?.value ?? ''
  const params = buildCreateSessionParams(csForm)
  setCreateSubmitting(true)
  try {
    const created = await createSession(config.backend.restUrl, params)
    setCreateSubmitting(false)
    closeCreateSessionPopup()
    await loadSessions()
    // 普通会话创建成功后直接选中进入；Agent 编排会话停留在列表
    const id = created?.session_id
    if (typeof id === 'string' && id && (params.category ?? 'normal') === 'normal') {
      selectionPanelEl().classList.add('hidden')
      await selectSession(id)
    }
    // Runner 启动是异步的，稍后再刷一次拿稳态
    setTimeout(() => void loadSessions(), 1500)
  } catch (e) {
    setCreateSubmitting(false)
    if (errEl) {
      errEl.textContent = (e as Error).message
      errEl.classList.remove('hidden')
    }
  }
}

// ---------- 工作目录选择器 ----------
function closeWorkspacePicker(): void {
  workspacePickerEl().classList.add('hidden')
}

async function openWorkspacePicker(): Promise<void> {
  const wsVal = document.querySelector<HTMLInputElement>('#cs-workspace')?.value?.trim() ?? ''
  let start = wsVal
  if (!start) {
    try {
      start = await getHomeDirectory(config.backend.restUrl)
    } catch {
      start = ''
    }
  }
  workspacePickerEl().classList.remove('hidden')
  await loadWorkspaceDirs(start)
}

async function loadWorkspaceDirs(path: string): Promise<void> {
  const errEl = document.querySelector<HTMLElement>('#wp-error')
  if (errEl) {
    errEl.classList.add('hidden')
    errEl.textContent = ''
  }
  try {
    const res = await listFiles(config.backend.restUrl, path || undefined)
    wpCurrentPath = res.current_path
    wpParentPath = res.parent_path
    const cur = document.querySelector<HTMLElement>('#wp-current')
    if (cur) cur.textContent = res.current_path || '(未知路径)'
    const up = document.querySelector<HTMLButtonElement>('#wp-up')
    if (up) up.disabled = !res.parent_path
    renderWorkspacePicker(res.files)
  } catch (e) {
    if (errEl) {
      errEl.textContent = (e as Error).message
      errEl.classList.remove('hidden')
    }
  }
}

function renderWorkspacePicker(files: FileListEntry[]): void {
  const list = document.querySelector<HTMLUListElement>('#wp-list')
  if (!list) return
  list.innerHTML = ''
  const dirs = files.filter((f) => f.is_dir)
  if (dirs.length === 0) {
    const li = document.createElement('li')
    li.textContent = '（无子目录）'
    li.style.cursor = 'default'
    li.style.opacity = '0.6'
    list.appendChild(li)
    return
  }
  for (const d of dirs) {
    const li = document.createElement('li')
    const icon = document.createElement('span')
    icon.className = 'wp-icon'
    icon.textContent = '📁'
    li.appendChild(icon)
    const name = document.createElement('span')
    name.textContent = d.name
    name.title = d.path
    li.appendChild(name)
    li.addEventListener('click', () => void loadWorkspaceDirs(d.path))
    list.appendChild(li)
  }
}

// ---------- pointer passthrough ----------
function setupPointerPassthrough(): void {
  const sideEl = document.querySelector<HTMLElement>('#side')
  const rowEl = document.querySelector<HTMLElement>('#ball-row')
  const ctxEl = document.querySelector<HTMLElement>('#ball-context')
  const setHover = (on: boolean): void => {
    sideEl?.classList.toggle('hover', on)
  }
  const setContextHover = (on: boolean): void => {
    const show = on && ballContextAvailable
    ctxEl?.classList.toggle('show', show)
    ballContextShowing = show
    // 上下文展示时让位给运行计时（隐藏计时避免球心重叠）；收起后恢复计时显示
    if (show) document.querySelector<HTMLElement>('#ball-timer')?.classList.remove('show')
    else updateBallTimer()
  }
  window.addEventListener('mousemove', (e) => {
    if (ballDrag.dragging) return // 拖动中保持可交互、不切穿透/不抖动
    const el = document.elementFromPoint(e.clientX, e.clientY)
    const interactive = Boolean(el && el.closest('[data-hit]'))
    window.voiceApi.setIgnoreMouse(!interactive)
    // 鼠标 hover 到悬浮球 / 状态区 → 展示按钮行；移出 → 隐藏
    const r = rowEl?.getBoundingClientRect()
    const inRow = Boolean(
      r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
    )
    setHover(inRow)
    // 鼠标 hover 到悬浮球本体 → 展示目标 agent 上下文大小（数字模糊处理）
    const br = ballEl().getBoundingClientRect()
    const inBall = Boolean(
      br && e.clientX >= br.left && e.clientX <= br.right && e.clientY >= br.top && e.clientY <= br.bottom
    )
    setContextHover(inBall)
  })
  window.addEventListener('mouseleave', () => {
    if (ballDrag.dragging) return
    window.voiceApi.setIgnoreMouse(true)
    setHover(false)
    setContextHover(false)
  })
}

// ---------- 悬浮球拖动（手动实现，兼容指针穿透）----------
function setupBallDrag(): void {
  const ball = ballEl()

  const finishDrag = (pointerId?: number): void => {
    if (!ballDrag.dragging) return
    endDrag(ballDrag)
    if (pointerId !== undefined) {
      try {
        ball.releasePointerCapture(pointerId)
      } catch {
        /* ignore */
      }
    }
    ball.style.cursor = ''
  }

  ball.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    beginDrag(ballDrag, e.screenX, e.screenY)
    try {
      ball.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    ball.style.cursor = 'grabbing'
    window.voiceApi.setIgnoreMouse(false) // 拖动期间保持可交互
    e.preventDefault()
  })

  ball.addEventListener('pointermove', (e) => {
    const r = dragMove(ballDrag, e.screenX, e.screenY, e.buttons)
    // 左键已抬起（可能 pointerup 丢失）→ 立即收尾，杜绝「抬手后仍跟手」
    if (r.ended) {
      finishDrag(e.pointerId)
      return
    }
    if (r.apply) window.voiceApi.moveWindowBy(r.dx, r.dy)
  })

  // 兜底：pointerup / pointercancel 之外，捕获被系统回收（窗口移动时可能发生）
  // 也会结束拖动，避免 dragging 卡在 true。
  ball.addEventListener('pointerup', (e) => finishDrag(e.pointerId))
  ball.addEventListener('pointercancel', (e) => finishDrag(e.pointerId))
  ball.addEventListener('lostpointercapture', (e) => finishDrag(e.pointerId))
  // 窗口级兜底：捕获丢失后 pointerup 可能被投递到球之外的元素上
  window.addEventListener('pointerup', (e) => finishDrag(e.pointerId))
}

// ---------- wiring ----------
function wireEvents(): void {
  ballEl().addEventListener('click', () => {
    // 拖动结束后的 click 不当作点击（避免拖动后误触）
    if (ballDrag.moved > 4) {
      ballDrag.moved = 0
      return
    }
    // TTS 播报中：点击悬浮球停止播报
    if (tts.isSpeaking) {
      tts.stop()
      return
    }
    // 回复文本气泡可见：点击悬浮球收起它（等价于点 × / 点击外部）
    if (replyBubbleVisible) {
      dismissReplyBubble()
      return
    }
    // 输入框/ASR 文本预览可见：点击悬浮球收起它（等价于点击外部）
    if (isVoiceBarVisible()) {
      dismissCompose()
    }
    // 会话管理页只由「☰」按钮（#btn-select）打开，悬浮球点击不打开
  })
  $('#btn-select').addEventListener('click', () => toggleSelectionPanel())
  $('#sel-close').addEventListener('click', () => {
    selectionPanelEl().classList.add('hidden')
    resetAgentMenu()
  })
  $('#btn-config').addEventListener('click', () => openConfigPopup())
  $('#reply-close').addEventListener('click', () => dismissReplyBubble())
  $('#btn-abort').addEventListener('click', () => handleAbort())
  $('#btn-mic').addEventListener('click', () => void toggleMic())
  $('#btn-input').addEventListener('click', () => toggleCompose())
  // ASR 文本预览的「清除」按钮：清空待发送文本（手动输入框里该按钮隐藏）
  $('#voice-clear').addEventListener('click', () => {
    pendingText = clearText()
    clearCompletion()
    renderVoiceBar()
  })
  // 附件上传：点击 📎 打开文件选择器；选中后自动上传
  $('#voice-attach').addEventListener('click', () => {
    composeOpen = true
    renderVoiceBar()
    document.querySelector<HTMLInputElement>('#voice-file-input')?.click()
  })
  const voiceFileInput = document.querySelector<HTMLInputElement>('#voice-file-input')
  voiceFileInput?.addEventListener('change', () => {
    const files = Array.from(voiceFileInput.files ?? [])
    voiceFileInput.value = ''
    if (files.length) {
      composeOpen = true
      void addFilesAndUpload(files)
    }
  })
  // 拖拽文件到输入框 → 自动上传
  const voiceBarEl = document.querySelector<HTMLElement>('#voice-bar')
  // 输入框失去焦点（点击输入框之外 / 键盘 Tab 移出）→ 自动隐藏；
  // 焦点移到输入框内部（附件/补全项）或「发送」切换按钮时不隐藏，保证这些操作仍可用。
  voiceBarEl?.addEventListener('focusout', (e) => {
    const next = (e as FocusEvent).relatedTarget as Node | null
    const toggleBtn = document.querySelector('#btn-input')
    if (next && (voiceBarEl.contains(next) || next === toggleBtn)) return
    dismissCompose()
  })
  // 点击输入框外部 → 自动隐藏（window 级：悬浮球 pointerdown 的 preventDefault 会阻止 DOM 失焦，
  // 且点击穿透到桌面时 DOM 不会触发 focusout，因此需在 window 层监听 mousedown 兜底）。
  window.addEventListener('mousedown', (e) => {
    if (!composeOpen) return
    const target = e.target as Node | null
    const toggleBtn = document.querySelector('#btn-input')
    if (target && (voiceBarEl?.contains(target) || target === toggleBtn)) return
    // 点击悬浮球由球的 click 处理器统一处理（收起输入框 / 停止播报），此处不重复收起，
    // 否则会在 click 之前就把输入框隐藏掉，导致球的 click 误判为「打开会话选择」。
    if (target && (target as Element).closest?.('#ball')) return
    dismissCompose()
  })
  // 整个窗口失焦（切到其他应用 / 点击穿透到桌面）→ 自动隐藏。
  window.addEventListener('blur', () => dismissCompose())
  voiceBarEl?.addEventListener('dragover', (e) => e.preventDefault())
  voiceBarEl?.addEventListener('drop', (e) => {
    e.preventDefault()
    const files = Array.from((e as DragEvent).dataTransfer?.files ?? [])
    if (files.length) {
      composeOpen = true
      void addFilesAndUpload(files)
    }
  })
  // ask_user 弹窗：点「回答」或按 Enter 提交当前输入框文本
  const askInput = document.querySelector<HTMLInputElement>('#ask-input')
  $('#ask-send').addEventListener('click', () => answerAsk(askInput?.value ?? ''))
  askInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      answerAsk(askInput.value)
    }
  })
  // 输入框：编辑同步 + 补全解析 + 粘贴上传
  const voiceText = document.querySelector<HTMLTextAreaElement>('#voice-text')
  voiceText?.addEventListener('input', () => void onVoiceInput())
  voiceText?.addEventListener('paste', (e) => void handleVoicePaste(e))
  voiceText?.addEventListener('keydown', (e) => {
    // 补全列表优先接键（上/下选择、Tab/Enter 采用、Esc 关闭）
    if (completionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveCompletion(1)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveCompletion(-1)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        if (completionActiveIndex >= 0) void chooseCompletion(completionOptions[completionActiveIndex])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        clearCompletion()
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (completionActiveIndex >= 0) void chooseCompletion(completionOptions[completionActiveIndex])
        return
      }
    }
    // Enter 发送；Shift+Enter 换行（编辑多行）
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleManualSend()
      return
    }
    if (e.key === 'Escape' && composeOpen) {
      e.preventDefault()
      composeOpen = false
      voiceText.blur()
      renderVoiceBar()
    }
  })
  $('#cfg-close').addEventListener('click', () => closeConfigPopup())
  $('#cfg-cancel').addEventListener('click', () => closeConfigPopup())
  $('#cfg-save').addEventListener('click', () => void saveConfigFromPopup())

  $('#session-search-btn').addEventListener('click', () => {
    sessionsKeyword = $<HTMLInputElement>('#session-search').value.trim()
    sessionsSkip = 0
    void loadSessions()
  })
  $('#session-prev').addEventListener('click', () => {
    sessionsSkip = Math.max(0, sessionsSkip - sessionsLimit)
    void loadSessions()
  })
  $('#session-next').addEventListener('click', () => {
    sessionsSkip = nextSessionSkip(sessionsSkip, sessionsLimit)
    void loadSessions()
  })

  // 创建会话弹窗
  $('#session-create-open').addEventListener('click', () => openCreateSessionPopup())
  $('#cs-close').addEventListener('click', () => closeCreateSessionPopup())
  $('#cs-cancel').addEventListener('click', () => closeCreateSessionPopup())
  $('#cs-submit').addEventListener('click', () => void handleCreateSessionSubmit())
  $('#cs-provider').addEventListener('change', () => onProviderChange())
  $('#cs-browse').addEventListener('click', () => void openWorkspacePicker())
  // 工作目录选择器
  $('#wp-close').addEventListener('click', () => closeWorkspacePicker())
  $('#wp-up').addEventListener('click', () => {
    if (wpParentPath) void loadWorkspaceDirs(wpParentPath)
  })
  $('#wp-choose').addEventListener('click', () => {
    const ws = document.querySelector<HTMLInputElement>('#cs-workspace')
    if (ws && wpCurrentPath) ws.value = wpCurrentPath
    closeWorkspacePicker()
  })

  // 手动发送：按 Enter 发送整段待发送文本（enter 模式；G3）
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return
    e.preventDefault()
    handleManualSend()
  })
}

function toggleSelectionPanel(): void {
  selectionPanelEl().classList.toggle('hidden')
  configPopupEl().classList.add('hidden')
  createSessionPopupEl().classList.add('hidden')
  closeWorkspacePicker()
  const open = !selectionPanelEl().classList.contains('hidden')
  resetAgentMenu() // 切换面板时收起 agent 联动菜单，点击 session 后再展开
  render()
  if (open) void loadSessions()
}

/** VAD 自检（仅 BROCA_VAD_SELFTEST 时）：验证资产加载 + ORT + worklet + 首帧处理。 */
async function runVadSelfTest(): Promise<void> {
  const vad = new LocalVad()
  let done = false
  const finish = (msg: string): void => {
    if (done) return
    done = true
    console.log(`[vadselftest] ${msg}`)
    void vad.stop()
  }
  const timer = setTimeout(() => finish('TIMEOUT no frame within 15s'), 15000)
  await vad.start(getDefaultConfig().vad, {
    onSpeechRealStart: () => {},
    onSpeechEnd: () => {},
    onVadMisfire: () => {},
    onFrameProcessed: (rms) => {
      clearTimeout(timer)
      finish(`FRAME_OK rms=${rms.toFixed(4)}`)
    },
    onError: (e) => {
      clearTimeout(timer)
      finish(`ERROR ${e.message}`)
    },
    onDeviceLost: (e) => {
      clearTimeout(timer)
      finish(`DEVICE_LOST ${e.message}`)
    },
  })
}

async function init(): Promise<void> {
  // 自检模式：只验证 VAD 初始化（不连后端、不读配置）
  if (new URLSearchParams(window.location.search).get('vadselftest') === '1') {
    await runVadSelfTest()
    return
  }

  const initState = await window.voiceApi.getWindowInit()
  config = initState.config
  if (initState.warnings.length > 0) {
    showBanner(initState.warnings.join('\n'), 'warn')
  }
  wireEvents()
  setupPointerPassthrough()
  setupBallDrag()
  setupDeviceRecovery()

  window.voiceApi.onConfigChanged(onConfigChanged)
  window.voiceApi.onVisibilityChanged((visible) => void handleVisibilityChange(visible))
  realtime.connect(config.backend.socketUrl)

  // 恢复上次选择（G2）
  if (config.selection.sessionId) {
    await selectSession(config.selection.sessionId)
  }
  render()

  // 预加载会话列表：`#` 文件补全需要当前会话的 workspace（rest 列表里带出）
  void loadSessions()

  // 开始本地 VAD 聆听（Task 2.1）
  await startVad()

  // 周期刷新 paused/disconnected（G2/F8）
  setInterval(() => void periodicRefresh(), 5000)
  // 运行计时每秒刷新（仅运行中且有显示时才实际更新 DOM）
  setInterval(() => updateBallTimer(), 1000)
}

void init()
