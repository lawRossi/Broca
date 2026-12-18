/**
 * 实时消息简略展示纯逻辑（渲染进程安全，G4）。
 *
 * 消息契约（对齐后端 MessageProtocol）：
 * - `tool_call`：`data.tool_call_id` / `data.tool_name`（同一次工具调用会被广播多条，
 *   如 start + result，都共用同一个 `tool_call_id` → 合并为一条，G4/F1）。
 * - `agent_response`：`data.content` 是一个 JSON 字符串 `{content, reasoning_content, index}`
 *   （后端 `create_agent_response` 把这三个字段 json.dumps 进 data.content）。
 *   `reasoning_content` 非空 = 思考；`content` 非空 = 回复（两者互斥，见 engine `_do_flush`）。
 *   **后端从不发独立 `message_type='reasoning_content'`**，勿按消息类型枚举分派思考。
 * - 按选中 agent（sender_id/agent_id）+ 会话（subscription/room）过滤，不串台（G4/F3）。
 * - 只挂一条投递路径 + 按 message_id 去重，一条消息不重复显示（G4/F4）。
 */
export type FeedItemKind = 'tool_call' | 'thinking' | 'reply'

export interface FeedItem {
  /** 去重键（message_id 或退化的合成 id）。 */
  id: string
  kind: FeedItemKind
  /** 面板展示文本（已按 compactText 截断）。 */
  text: string
  /** 同一次工具调用多条增量的合并键（`tool:<tool_call_id>`）。 */
  mergeKey?: string
}

export interface RawAgentMessage {
  message_id?: string
  message_type?: string
  sender_id?: string
  subscription?: string
  room?: string
  agent_id?: string
  data?: unknown
}

export interface ClassifiedMessage {
  kind: FeedItemKind
  id: string
  text: string
  mergeKey?: string
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}

/** 解析 `agent_response` 的 `data.content`（JSON 字符串）为结构化字段。 */
export function parseAgentResponseData(
  data: unknown,
): { content: string; reasoning_content: string; index: number } | null {
  const rec = asRecord(data)
  let inner: unknown = rec.content
  if (typeof inner === 'string') {
    try {
      inner = JSON.parse(inner)
    } catch {
      return null
    }
  }
  if (typeof inner !== 'object' || inner === null) return null
  const obj = inner as Record<string, unknown>
  return {
    content: typeof obj.content === 'string' ? obj.content : '',
    reasoning_content: typeof obj.reasoning_content === 'string' ? obj.reasoning_content : '',
    index: typeof obj.index === 'number' ? obj.index : 0,
  }
}

/**
 * 把一条实时消息分类为面板条目；非展示类型（或空内容）返回 null。
 * - `tool_call` → kind='tool_call'，文本为工具名，mergeKey 用 tool_call_id。
 * - `agent_response` → reasoning_content 非空=思考，content 非空=回复。
 */
export function classifyAgentMessage(msg: RawAgentMessage): ClassifiedMessage | null {
  const type = msg.message_type
  const data = asRecord(msg.data)

  if (type === 'tool_call') {
    const toolName = typeof data.tool_name === 'string' ? data.tool_name : ''
    const toolCallId = typeof data.tool_call_id === 'string' ? data.tool_call_id : ''
    if (!toolName && !toolCallId) return null
    const mergeKey = toolCallId ? `tool:${toolCallId}` : undefined
    return {
      kind: 'tool_call',
      id: msg.message_id || mergeKey || `tool:${toolName}`,
      text: toolName ? `🔧 ${toolName}` : '🔧 工具调用',
      mergeKey,
    }
  }

  if (type === 'agent_response') {
    const parsed = parseAgentResponseData(data)
    if (!parsed) return null
    if (parsed.reasoning_content.trim() !== '') {
      return {
        kind: 'thinking',
        id: msg.message_id || `think:${parsed.index}`,
        text: parsed.reasoning_content,
      }
    }
    if (parsed.content.trim() !== '') {
      return {
        kind: 'reply',
        id: msg.message_id || `reply:${parsed.index}`,
        text: parsed.content,
      }
    }
    return null
  }

  return null
}

export interface Selection {
  sessionId?: string | null
  agentId?: string | null
}

/** 只保留选中 agent + 会话的消息（G4/F3，串台过滤）。 */
export function belongsToSelection(msg: RawAgentMessage, sel: Selection): boolean {
  if (!sel.sessionId || !sel.agentId) return false
  const agentMatch = msg.sender_id === sel.agentId || msg.agent_id === sel.agentId
  const sessionMatch = msg.subscription === sel.sessionId || msg.room === sel.sessionId
  return agentMatch && sessionMatch
}

/** 折叠空白并截断到 maxLen（超出加省略号），保持单条简略（G4/F1）。 */
export function compactText(text: string, maxLen = 60): string {
  const single = text.replace(/\s+/g, ' ').trim()
  if (single.length <= maxLen) return single
  return single.slice(0, maxLen - 1) + '…'
}

/** 按 message_id 去重：同一条消息只保留一条（双投递防护，G4/F4）。 */
export function dedupeByMessageId(items: FeedItem[]): FeedItem[] {
  const seen = new Set<string>()
  const out: FeedItem[] = []
  for (const it of items) {
    if (seen.has(it.id)) continue
    seen.add(it.id)
    out.push(it)
  }
  return out
}

/** 把同一次工具调用的多条增量合并为一条（按 mergeKey 就地更新文本，G4/F1）。 */
export function mergeToolCall(items: FeedItem[], incoming: FeedItem): FeedItem[] {
  if (!incoming.mergeKey) return items
  const idx = items.findIndex((it) => it.mergeKey === incoming.mergeKey)
  if (idx === -1) return items
  const out = items.slice()
  out[idx] = { ...items[idx], text: compactText(incoming.text) }
  return out
}

/**
 * 追加一条面板条目：
 * 1. 同 id → 忽略（去重，G4/F4）；2. 同 mergeKey 的工具调用 → 合并（G4/F1）；
 * 3. 否则追加并截断文本；4. 最多保留 maxItems 条（丢最旧，G4/F1）。
 */
export function appendItem(items: FeedItem[], incoming: FeedItem, maxItems = 5): FeedItem[] {
  if (items.some((it) => it.id === incoming.id)) return items
  if (incoming.mergeKey && items.some((it) => it.mergeKey === incoming.mergeKey)) {
    return mergeToolCall(items, incoming)
  }
  const compacted: FeedItem = { ...incoming, text: compactText(incoming.text) }
  const out = [...items, compacted]
  if (out.length > maxItems) out.splice(0, out.length - maxItems)
  return out
}

/** 面板是否应展示（showMessages 开关，G4/F2）。 */
export function shouldShowFeed(showMessages: boolean): boolean {
  return showMessages === true
}

/**
 * 状态展示区（只展示最新一条）的展示策略：
 * - 思考 → 固定文案「思考中」（不展示推理原文）；
 * - 工具调用 → 具体工具名（`🔧 <tool_name>`）；
 * - 回复 → 不展示（返回 null）。
 */
export function feedDisplayText(item: Pick<ClassifiedMessage, 'kind' | 'text'>): string | null {
  if (item.kind === 'thinking') return '思考中'
  if (item.kind === 'reply') return null
  return item.text
}
