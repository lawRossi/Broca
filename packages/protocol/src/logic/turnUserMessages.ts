/**
 * 简洁模式 TurnCard 的「用户消息聚合」纯逻辑（便于单测）。
 *
 * 背景（本次修复）：non-blocking 模式下，一个 turn 内可以出现多条 user_message：
 *  - 首条在 turn 开始时由 LifecycleBroadcastHook 广播；
 *  - 用户在 agent 执行途中继续输入时，engine 会在 step 之间 drain 出这些消息，
 *    以相同 turn_id 广播（_inject_user_message）。
 *
 * Web 端会把同一 turn 的每条 user_message 逐条追加到 turn.userMessages，并在
 * TurnCard 里堆叠展示。VS Code 端原来只保留第一条（`if (!turn.userMessage)`），
 * 也没有渲染 userMessages，导致 mid-turn 注入的用户消息在 turn card 里看不到。
 * 该文件把与 web 端一致的聚合逻辑抽成纯函数，供 store 调用并单测。
 */

export interface UserMessageFile {
  name: string
  url: string
  path: string
  size: number
  type: string
}

export interface UserMessagesTurn {
  userMessage: string | null
  userMessages?: string[]
  /**
   * Per-entry flag aligned with `userMessages`: `true` means the message was produced by
   * another agent (inter-agent request/delegate, orchestration prompt, scheduler, …)
   * instead of the human user typing it.
   */
  userMessageFromAgent?: boolean[]
  userFiles?: UserMessageFile[] | null
}

/** A user message plus who actually authored it. */
export interface UserMessageEntry {
  text: string
  fromAgent: boolean
}

/**
 * Whether a `user_message` payload was authored by an agent rather than the human user.
 *
 * The backend persists `data.from_agent` for agent-sourced turns (see
 * `LoopEngine._save_user_message`); live broadcasts from the human user never set it.
 */
export function isAgentSourcedUserMessage(data: Record<string, unknown> | undefined): boolean {
  return data?.from_agent === true
}

/**
 * 从一条 user_message 的 data 中提取要展示的纯文本。
 *
 * 优先 raw_input（后端下发的纯文本）；否则解析 JSON content 并取其中的 content 字段。
 * 与 web 端 `updateTurnSummaryOnMessage` 的文本提取保持一致。
 */
export function extractUserMessageText(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null
  // `null` / 空串都要视为「没有 raw_input」：后端某些真实场景（如 mid-turn 注入的
  // communicate 通知）会把 `raw_input` 序列化成 JSON `null`，若直接 String() 就会在
  // 前端显示成字面量 "null"（刷新走 DB 路径才会恢复成正确文本）。
  if (data.raw_input !== undefined && data.raw_input !== null) {
    const text = String(data.raw_input)
    if (text) return text
  }

  const raw = data.content
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    return parsed?.content ? String(parsed.content) : String(parsed)
  } catch {
    return String(raw)
  }
}

/**
 * 把一条 user_message 累积进 turn。
 *
 * - data.tool_injected=true 的内部消息（如 read_image 注入的 image message）跳过；
 * - 通过 seenIds 按 message_id 去重（mid-step 广播可能对同一条消息推送两次）；
 * - 文本追加到 turn.userMessages，turn.userMessage 始终保留第一条（向后兼容）；
 * - 附件跨多条消息累积到 turn.userFiles。
 *
 * @returns 是否真的追加了一条新消息（未跳过、未重复）
 */
export function accumulateUserMessage(
  turn: UserMessagesTurn,
  messageId: string,
  data: Record<string, unknown> | undefined,
  seenIds: Set<string>,
): boolean {
  if (data?.tool_injected) return false
  if (seenIds.has(messageId)) return false
  seenIds.add(messageId)

  const text = extractUserMessageText(data)
  if (text !== null) {
    if (!turn.userMessages) turn.userMessages = []
    turn.userMessages.push(text)
    if (!turn.userMessageFromAgent) turn.userMessageFromAgent = []
    turn.userMessageFromAgent.push(isAgentSourcedUserMessage(data))
    turn.userMessage = turn.userMessages[0] ?? null // backward compat
  }

  if (data?.files) {
    if (!turn.userFiles) turn.userFiles = []
    turn.userFiles.push(...(data.files as UserMessageFile[]))
  }

  return true
}

/**
 * 「来自 process_manager」的 user_message 前缀。
 *
 * 后台命令完成通知由 process_manager 经 AGENT_NOTIFY 通道投递，落库文本形如
 * `[Notify from process_manager]: [Background job finished] …`。它不是人类输入，
 * 也不是某个 Agent 的发言，属于**噪音**：一旦这一轮里已经有真人输入或 Agent
 * 消息，它就不再单独展示（机器人「收到」一样的完成回执会把卡片撑长）。
 */
const PROCESS_MANAGER_PATTERN = /^\[Notify from process_manager\]/

/** Whether a user message was produced by the process_manager system component. */
export function isProcessManagerUserMessage(text: string): boolean {
  return typeof text === 'string' && PROCESS_MANAGER_PATTERN.test(text.trimStart())
}

/** 原始（未过滤）消息文本列表：历史 API 回填数组优先，否则回退单条 userMessage。 */
function rawUserMessageTexts(turn: UserMessagesTurn): string[] {
  if (turn.userMessages?.length) return turn.userMessages
  if (turn.userMessage) return [turn.userMessage]
  return []
}

/**
 * TurnCard 实际要展示的 user 消息列表。
 *
 * 兼容两种数据源：历史 API 回填的 userMessages 数组、以及只有单条 userMessage 的
 * 旧数据（socket 首条消息 / 老版本后端）。与 web 端 displayUserMessages 一致。
 *
 * 过滤规则：**本轮存在其它消息（真人输入或 Agent 消息）时，process_manager 的
 * 完成通知不再展示**；若整轮只有 process_manager 通知（例如用户在等后台任务、
 * 没再输入），则保留它，避免卡片变成完全空白。TUI 侧
 * `broca_tui/core/turn_messages.py` 保持同一规则。
 */
export function getDisplayUserMessages(turn: UserMessagesTurn): string[] {
  return getDisplayUserMessageEntries(turn).map((entry) => entry.text)
}

/**
 * Like {@link getDisplayUserMessages} but keeps the author of every entry so the UI can
 * render human-authored and agent-authored user messages separately. Missing/短 flags
 * (old data, old backends) default to `false` (=human) to stay backward compatible.
 */
export function getDisplayUserMessageEntries(turn: UserMessagesTurn): UserMessageEntry[] {
  const flags = turn.userMessageFromAgent ?? []
  const entries = rawUserMessageTexts(turn).map((text, index) => ({
    text,
    fromAgent: flags[index] ?? false,
  }))
  const relevant = entries.filter((entry) => !isProcessManagerUserMessage(entry.text))
  return relevant.length > 0 ? relevant : entries
}
