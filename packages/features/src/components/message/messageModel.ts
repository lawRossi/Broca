import type { Message, MessageType, MessageFileRef } from '@broca/protocol'

/** Five visual message families shared by Web and VS Code (C02). */
export type MessageKind = 'user' | 'agent' | 'tool' | 'system' | 'error'

/** Per-family leading glyph, matching the pre-refactor `getIcon` message affordance. */
export const KIND_ICONS: Record<MessageKind, string> = {
  user: '👤',
  agent: '🤖',
  tool: '🔧',
  system: '💬',
  error: '⚠️',
}
export function kindIcon(kind: MessageKind): string {
  return KIND_ICONS[kind] ?? '💬'
}

/** Tool glyph carries its call state, matching main's detail-mode rendering. */
export function messageIcon(kind: MessageKind, status?: ToolCallStatus): string {
  if (kind !== 'tool') return kindIcon(kind)
  if (status === 'running') return '🔧⏳'
  if (status === 'success') return '🔧✅'
  if (status === 'error') return '🔧❌'
  return '🔧'
}

export const LONG_MESSAGE_CHARS = 20_000

/** Default user-input fold threshold used by both legacy front ends. */
export const LONG_USER_CHARS = 300
/** Default final-response fold threshold (25 lines in legacy front ends). */
export const LONG_RESPONSE_LINES = 25
/** Default number of tool diff lines rendered before an explicit expansion. */
export const DIFF_PREVIEW_LINES = 40
/** User-message visual clamp height (≈3 lines), matching main's `.user-msg-collapsed`. */
export const USER_CLAMP_EM = 4.5

/** `HH:mm:ss` today, `MM-DD HH:mm` this year, otherwise `YYYY-MM-DD HH:mm` (main parity). */
export function formatMessageTime(
  timestamp: string | number | Date | null | undefined,
  now: Date = new Date(),
): string {
  if (timestamp === null || timestamp === undefined || timestamp === '') return ''
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => value.toString().padStart(2, '0')
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())
  const ss = pad(date.getSeconds())
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) return `${hh}:${mm}:${ss}`
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  if (date.getFullYear() === now.getFullYear()) return `${monthDay} ${hh}:${mm}`
  return `${date.getFullYear()}-${monthDay} ${hh}:${mm}`
}

export interface SenderLabelOptions {
  /** `agent_id → display name` map (host-provided). */
  agentNames?: Record<string, string>
  /** Current target agent; user messages addressed elsewhere render as `You → @name`. */
  currentAgentId?: string
}

/** Sender label parity with main (`You` / `You → @agent` / `@agent - Tool` / `System` …). */
export function senderLabel(message: Message, kind: MessageKind, options: SenderLabelOptions = {}): string {
  const names = options.agentNames ?? {}
  const nameOf = (id: string | undefined) => (id ? names[id] || id : '')
  const source = isAgentUserMessage(message) ? agentMessageSource(messageText(message)) : null

  if (kind === 'user') {
    // Agent-sourced turns (inter-agent request/delegate, orchestration, scheduler) are
    // persisted as user messages with `from_agent=true`; label the real author instead
    // of claiming the human typed it. System components (process_manager / scheduler)
    // are not agents — label them by name, not as "Agent".
    if (isAgentUserMessage(message)) {
      if (source && isSystemSource(source)) return source
      return `Agent${source ? ` · ${source}` : ''}`
    }
    const target = message.receiver_id || message.agent_id
    if (target && target !== options.currentAgentId) return `You → @${nameOf(target)}`
    return 'You'
  }
  if (kind === 'error') return 'Error'
  if (kind === 'tool') {
    const sender = message.sender_id || message.agent_id
    return sender && names[sender] ? `@${names[sender]} - Tool` : ''
  }
  if (kind === 'system') return 'System'
  const id = message.sender_id || message.agent_id
  return id && names[id] ? `@${names[id]}` : id || 'Assistant'
}

/** Error severity carried on `data.severity` (warning / critical), else null. */
export function errorSeverity(message: Message): 'warning' | 'critical' | null {
  const severity = message.data?.severity
  return severity === 'warning' || severity === 'critical' ? severity : null
}

/** Attachment glyph by MIME type / extension (main's `getFileIcon`). */
export function fileIcon(type?: string, name?: string): string {
  const mime = type?.toLowerCase() ?? ''
  const fileName = name?.toLowerCase() ?? ''
  if (mime.startsWith('image/') || /\.(jpg|jpeg|png|gif|bmp|svg|webp)$/.test(fileName)) return '🖼️'
  if (mime.startsWith('video/') || /\.(mp4|mov|avi|wmv|flv|mkv)$/.test(fileName)) return '📹'
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/.test(fileName)) return '🎵'
  if (mime.includes('pdf') || /\.pdf$/.test(fileName)) return '📄'
  if (mime.includes('word') || /\.(doc|docx)$/.test(fileName)) return '📝'
  if (mime.includes('excel') || /\.(xls|xlsx|csv)$/.test(fileName)) return '📊'
  if (mime.includes('text/') || /\.(txt|md|json|xml|html|css|js|ts)$/.test(fileName)) return '📃'
  if (mime.includes('zip') || /\.(zip|rar|7z|tar|gz)$/.test(fileName)) return '📦'
  return '📎'
}

/** Human-readable byte size (main's `formatFileSize`). */
export function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function messageKind(message: Message): MessageKind {
  const type: MessageType = message.message_type
  if (type === 'error' || type === 'agent_error' || type === 'task_error') return 'error'
  if (type === 'tool_call') return 'tool'
  if (message.role === 'user' || type === 'user_message') return 'user'
  // `agent_system_message` (context-compaction notices etc.) is a system notice, not an
  // agent answer — main renders it through the system branch (role `agent_system`).
  if (
    type === 'system_message' ||
    type === 'command_result' ||
    type === 'agent_system_message' ||
    message.role === 'system' ||
    message.role === 'agent_system'
  )
    return 'system'
  return 'agent'
}

/** Backend appends a `[附件文件]: ...` trailer to user content; it is rendered as chips. */
const ATTACHMENT_MARKER = '[附件文件]:'

function stripAttachmentTrailer(text: string): string {
  const index = text.indexOf(ATTACHMENT_MARKER)
  return index === -1 ? text : text.slice(0, index).trim()
}

/** Multi-modal content parts carry text in `{ type: 'text', text }` entries. */
function textFromParts(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  return value
    .filter((part): part is { type?: unknown; text?: unknown } => Boolean(part) && typeof part === 'object')
    .filter((part) => part.type === 'text')
    .map((part) => String(part.text ?? ''))
    .join('')
}

/** Some backends double-encode the text (`{"content":"{\"content\":\"…\"}"}`). */
function unwrapNestedJson(text: string): string {
  if (!text.startsWith('{')) return text
  try {
    const parsed: unknown = JSON.parse(text)
    const inner = (parsed as { content?: unknown } | null)?.content
    return typeof inner === 'string' ? inner : text
  } catch {
    return text
  }
}

/**
 * Text body of a message (main's `getContent` parity).
 *
 * Handles command results (`data.result` may be an object), `raw_input`, JSON-encoded
 * content (including multi-modal parts and double-encoded payloads), and the trailing
 * attachment marker on user messages.
 */
export function messageText(message: Message): string {
  const data = message.data ?? {}
  const kind = messageKind(message)

  if (message.message_type === 'tool_call') {
    const name = data.tool_name ?? data.name
    return typeof name === 'string' ? name : ''
  }
  if (message.message_type === 'command_result') {
    const result = data.result
    if (result && typeof result === 'object') {
      const { message: resultMessage, value } = result as { message?: unknown; value?: unknown }
      if (typeof resultMessage === 'string' && resultMessage) return resultMessage
      if (typeof value === 'string' && value) return value
      return formatJson(result)
    }
    if (typeof result === 'string' && result) return result
    return typeof data.message === 'string' ? data.message : ''
  }
  // 同 turnUserMessages.extractUserMessageText：`raw_input` 可能被广播成 JSON `null`
  // （communicate 通知等 Agent 注入消息），直接 String(null) 会渲染出字面量 "null"。
  if (data.raw_input !== undefined && data.raw_input !== null) {
    const rawInput = String(data.raw_input)
    if (rawInput) return rawInput
  }

  const raw = data.content || data.message || ''
  const parts = textFromParts(raw)
  if (parts !== null) return parts
  if (raw && typeof raw === 'object') {
    const inner = (raw as { content?: unknown }).content
    const innerParts = textFromParts(inner)
    if (innerParts !== null) return innerParts
    if (typeof inner === 'string') {
      const text = unwrapNestedJson(inner)
      return kind === 'user' ? stripAttachmentTrailer(text) : text
    }
    return formatJson(raw)
  }
  if (typeof raw !== 'string') return raw === undefined || raw === null ? '' : String(raw)

  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'content' in parsed) {
      const inner = (parsed as { content?: unknown }).content
      const innerParts = textFromParts(inner)
      if (innerParts !== null) return innerParts
      if (typeof inner === 'string') {
        const text = unwrapNestedJson(inner)
        return kind === 'user' ? stripAttachmentTrailer(text) : text
      }
      if (inner === null || inner === undefined) return ''
      return String(inner)
    }
    return formatJson(parsed)
  } catch {
    return kind === 'user' ? stripAttachmentTrailer(raw) : raw
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Task R2.2: reuse the single safe Markdown renderer from @broca/protocol
 * (marked + GFM + sanitisation). The old four-regex implementation dropped
 * lists, tables and links and was a parallel implementation of C02.
 */
import { renderMarkdown } from '@broca/protocol'

export function renderSafeMarkdown(value: string): string {
  return renderMarkdown(value)
}

export function formatJson(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return escapeHtml(value)
    }
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/* -------------------------------------------------------------------------- */
/* Task 4.3a: platform-neutral message-chain capabilities                     */
/* -------------------------------------------------------------------------- */

/** Actions offered by the built-in message menu; hosts may render their own via the `message-actions` slot. */
export interface MessageAction {
  id: string
  label: string
  disabled?: boolean
  danger?: boolean
}

export type CollapseMode = 'chars' | 'lines' | 'none'
export type ToolCallStatus = 'running' | 'success' | 'error' | 'idle'

/** Legacy per-tool exceptions, now expressed as data so platforms can override them via props. */
export interface ToolDisplayOptions {
  hideParameters?: readonly string[]
  hideResult?: readonly string[]
  expandParameters?: readonly string[]
  expandResult?: readonly string[]
}

export const DEFAULT_TOOL_DISPLAY: Required<ToolDisplayOptions> = {
  hideParameters: ['read_file'],
  hideResult: ['todo_management', 'edit_file', 'write_file'],
  expandParameters: ['todo_management', 'ask_user'],
  expandResult: ['ask_user'],
}

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged'
  content: string
}

export interface ToolDiff {
  path: string | null
  oldText: string
  newText: string
  lines: DiffLine[]
}

/**
 * Agent-generated user messages are persisted with a routing prefix so the receiving
 * agent knows who asked. Extract the source agent name for display (main has no such
 * separation, so this is a shared-only affordance).
 *
 * Formats: `[Request from @alice]: …` / `[Delegate task t-1 from bob]: …` /
 * `[Notify from process_manager]: …`
 */
const AGENT_MESSAGE_PATTERNS = [
  /^\[Request from ([^\]]+)\]/,
  /^\[Delegate task [^\]]*?from ([^\]]+)\]/,
  /^\[Notify from ([^\]]+)\]/,
]

export function agentMessageSource(text: string): string | null {
  for (const pattern of AGENT_MESSAGE_PATTERNS) {
    const match = pattern.exec(text.trimStart())
    if (match?.[1]) return match[1].trim()
  }
  return null
}

/**
 * 系统组件（非 Agent）来源。这些消息也走 AGENT_NOTIFY 通道、落库时同样带
 * `from_agent=true`（区别于真人输入），但作者不是任何 Agent——例如后台命令
 * 完成通知（process_manager）与 cron 提醒（scheduler）。UI 不应把它们标成
 * 「来自 Agent」。
 */
const SYSTEM_MESSAGE_SOURCES = new Set(['process_manager', 'scheduler'])

/** Whether a parsed source label refers to a system component rather than an agent. */
export function isSystemSource(source: string | null | undefined): boolean {
  return !!source && SYSTEM_MESSAGE_SOURCES.has(source)
}

/** Whether a `user_message` was authored by another agent instead of the human user. */
export function isAgentUserMessage(message: Message): boolean {
  return message.data?.from_agent === true
}

export function countLines(text: string): number {
  if (!text) return 0
  return text.split('\n').length
}

/** Chars mode truncates the string (as before); lines mode is clamped by CSS so markdown stays intact. */
export function foldText(
  text: string,
  limit: number,
  mode: CollapseMode = 'chars',
): {
  text: string
  truncated: boolean
} {
  if (mode === 'none' || limit <= 0 || text.length <= limit) return { text, truncated: false }
  if (mode === 'lines') return { text, truncated: countLines(text) > limit }
  return { text: `${text.slice(0, limit)}…`, truncated: true }
}

export function parseToolArgs(message: Message): Record<string, unknown> {
  const data = message.data ?? {}
  const raw = data.arguments ?? data.parameters ?? data.args
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

export function toolStatus(message: Message): ToolCallStatus {
  if (messageKind(message) !== 'tool') return 'idle'
  const status = message.data?.status
  if (status === false || status === 'error' || status === 'failed') return 'error'
  if (status === true || status === 'success') return 'success'
  if (message.data?.result !== undefined) return 'success'
  return 'running'
}

export function toolFilePath(message: Message): string | null {
  const path = parseToolArgs(message).path
  return typeof path === 'string' && path ? path : null
}

export function toolResultText(message: Message): string {
  const result = message.data?.result
  if (result === undefined || result === null) return ''
  if (typeof result === 'string') return result
  if (typeof result === 'object') {
    const text = (result as { message?: unknown; value?: unknown }).message ?? (result as { value?: unknown }).value
    if (typeof text === 'string') return text
  }
  return formatJson(result)
}

/**
 * Line diff used by the shared inline diff viewer. Bounded LCS avoids pulling a
 * platform-only `diff` dependency into @broca/features; oversized inputs fall
 * back to a whole-block replacement instead of blocking the UI.
 */
export function buildLineDiff(oldText: string, newText: string): DiffLine[] {
  const before = (oldText || '').split('\n')
  const after = (newText || '').split('\n')
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix++

  const oldMiddle = before.slice(prefix, before.length - suffix)
  const newMiddle = after.slice(prefix, after.length - suffix)
  const unchangedPrefix = before.slice(0, prefix).map((content) => ({ type: 'unchanged' as const, content }))
  const unchangedSuffix = before
    .slice(before.length - suffix)
    .map((content) => ({ type: 'unchanged' as const, content }))

  if (oldMiddle.length > 400 || newMiddle.length > 400 || oldMiddle.length * newMiddle.length > 40_000) {
    return [
      ...unchangedPrefix,
      ...oldMiddle.map((content) => ({ type: 'removed' as const, content })),
      ...newMiddle.map((content) => ({ type: 'added' as const, content })),
      ...unchangedSuffix,
    ]
  }

  // DP table holds the LCS length of before[i:]/after[j:] (only the middle parts).
  const rows = oldMiddle.length + 1
  const cols = newMiddle.length + 1
  const dp: Uint16Array[] = Array.from({ length: rows }, () => new Uint16Array(cols))
  for (let i = oldMiddle.length - 1; i >= 0; i--) {
    const row = dp[i]!
    const nextRow = dp[i + 1]!
    for (let j = newMiddle.length - 1; j >= 0; j--) {
      row[j] = oldMiddle[i] === newMiddle[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!)
    }
  }
  const middle: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < oldMiddle.length && j < newMiddle.length) {
    const oldLine = oldMiddle[i]!
    const newLine = newMiddle[j]!
    if (oldLine === newLine) {
      middle.push({ type: 'unchanged', content: oldLine })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      middle.push({ type: 'removed', content: oldLine })
      i++
    } else {
      middle.push({ type: 'added', content: newLine })
      j++
    }
  }
  while (i < oldMiddle.length) middle.push({ type: 'removed', content: oldMiddle[i++]! })
  while (j < newMiddle.length) middle.push({ type: 'added', content: newMiddle[j++]! })
  return [...unchangedPrefix, ...middle, ...unchangedSuffix]
}

export function toolDiff(message: Message): ToolDiff | null {
  if (messageKind(message) !== 'tool') return null
  const args = parseToolArgs(message)
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = args[key]
      if (typeof value === 'string') return value
    }
    return null
  }
  const oldText = pick('old_text', 'oldText', 'old_string', 'oldString') ?? ''
  const newText = pick('new_text', 'newText', 'new_string', 'newString') ?? ''
  if (!oldText && !newText) return null
  return { path: toolFilePath(message), oldText, newText, lines: buildLineDiff(oldText, newText) }
}

/* -------------------------------------------------------------------------- */
/* Task 4.3a (parity with pre-refactor ChatMessageItem): extra payload access */
/* -------------------------------------------------------------------------- */

/**
 * Reasoning/thinking text for an agent response. The backend either carries it on
 * `data.reasoning_content` or embeds it in the JSON-encoded `data.content`, so both
 * are checked (the turn slice only tracks the JSON-encoded form during streaming).
 */
export function reasoningText(message: Message): string {
  const data = message.data ?? {}
  if (typeof data.reasoning_content === 'string' && data.reasoning_content) return data.reasoning_content
  const content = data.content
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content) as { reasoning_content?: unknown }
      if (typeof parsed.reasoning_content === 'string') return parsed.reasoning_content
    } catch {
      /* plain text response has no reasoning */
    }
  }
  return ''
}

/** File attachments carried by a user message (rendered as chips; click previews). */
export function userFiles(message: Message): MessageFileRef[] {
  const files = message.data?.files
  return Array.isArray(files) ? files : []
}

export interface TodoEntry {
  name: string
  status: string
}

/** Parsed `todos` list for a `todo_management` tool call (status checklist). */
export function todoItems(message: Message): TodoEntry[] {
  if (messageKind(message) !== 'tool') return []
  const raw = parseToolArgs(message).todos
  if (!Array.isArray(raw)) return []
  return raw
    .filter((t): t is { name?: unknown; status?: unknown } => Boolean(t) && typeof t === 'object')
    .map((t) => ({ name: String(t.name ?? ''), status: String(t.status ?? 'pending') }))
}

export interface AskUserPayload {
  question: string
  options: Array<{ name: string; description?: string }>
  /** The user's answer, carried by the tool result — empty while pending or on error. */
  answer: string
}

/**
 * Question + options + answer for an `ask_user` tool call.
 *
 * The backend stores the answer as the tool result (`data.result`); a separate
 * `user_answer` message is persisted for the LLM but filtered out of the chat
 * list, so the tool call is the only place where the user can see their reply.
 */
export function askUser(message: Message): AskUserPayload | null {
  if (messageKind(message) !== 'tool') return null
  const data = message.data ?? {}
  const args = parseToolArgs(message)
  const pickQuestion = (): string => {
    if (typeof data.question === 'string' && data.question) return data.question
    if (typeof args.question === 'string' && args.question) return args.question
    if (typeof data.content === 'string') return data.content
    return ''
  }
  const rawOptions = data.options ?? args.options
  const options = Array.isArray(rawOptions)
    ? (rawOptions as Array<Record<string, unknown>>)
        .filter((o) => o && typeof o === 'object')
        .map((o) => ({
          name: String(o.name ?? ''),
          description: typeof o.description === 'string' ? o.description : undefined,
        }))
    : []
  const question = pickQuestion()
  // Error results are timeout / delivery failures ("No answer received from user."),
  // not answers — never present them as if the user had replied.
  const answer = toolStatus(message) === 'success' ? toolResultText(message) : ''
  if (!question && !options.length && !answer) return null
  return { question, options, answer }
}

/** File body for a `write_file` tool call (args.content / args.file_content). */
export function writeFileContent(message: Message): string {
  if (messageKind(message) !== 'tool') return ''
  const args = parseToolArgs(message)
  for (const key of ['content', 'file_content', 'content_str']) {
    const value = args[key]
    if (typeof value === 'string') return value
  }
  return ''
}
