// Reserved pure helpers (Task 1.4). NOT YET WIRED into either app: keep them
// framework-free candidates for 3.x, and do not treat them as extracted
// production logic. Consumers must add explicit tests when wiring them in.
import type { Message } from '../types/index.ts'

export function concatenateChunks(messages: readonly Message[]): string {
  return messages
    .filter((m) => m.message_type === 'agent_response')
    .map((m) => (typeof m.data.content === 'string' ? m.data.content : ''))
    .join('')
}

export function filterMessages(messages: readonly Message[], predicate: (message: Message) => boolean): Message[] {
  return messages.filter(predicate)
}

export function sortMessagesBySequence(messages: readonly Message[]): Message[] {
  return [...messages].sort((a, b) => (a.sequence_number ?? 0) - (b.sequence_number ?? 0))
}

export function formatToolArguments(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export interface TurnSummary {
  userMessages: string[]
  finalResponse: string
  toolCallStats: Array<{ tool_name: string; count: number }>
}

export function summarizeTurn(messages: readonly Message[]): TurnSummary {
  const userMessages: string[] = []
  const tools = new Map<string, number>()
  let finalResponse = ''
  for (const message of messages) {
    if (message.message_type === 'user_message' && typeof message.data.raw_input === 'string') {
      userMessages.push(message.data.raw_input)
    }
    if (message.message_type === 'agent_response' && typeof message.data.content === 'string') {
      finalResponse = message.data.content
    }
    if (message.message_type === 'tool_call') {
      const name = typeof message.data.tool_name === 'string' ? message.data.tool_name : 'unknown'
      tools.set(name, (tools.get(name) ?? 0) + 1)
    }
  }
  return {
    userMessages,
    finalResponse,
    toolCallStats: [...tools].map(([tool_name, count]) => ({ tool_name, count })),
  }
}

export interface CommandResult {
  ok: boolean
  content: string
}

export function parseCommandResult(data: Record<string, unknown> | undefined): CommandResult {
  if (!data) return { ok: false, content: '' }
  const raw = data.content
  const content = typeof raw === 'string' ? raw : raw === undefined ? '' : String(raw)
  const ok = data.success === true || data.status === 'success'
  return { ok, content }
}

export function resolveFileReferences(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1])
    .filter((path): path is string => path !== undefined && (path.includes('/') || path.includes('.')))
}

export interface DiffSummary {
  added: number
  deleted: number
}

/** Line-count heuristic only; the apps' real diff view uses `diffLines()` from `diff`. */
export function parseUnifiedDiff(diff: string): DiffSummary {
  let added = 0
  let deleted = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) deleted += 1
  }
  return { added, deleted }
}
