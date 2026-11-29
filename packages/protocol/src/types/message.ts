// Canonical message types, aligned with broca/session/models.py (read-only fact source).

export type MessageType =
  | 'agent_system_message'
  | 'connect'
  | 'disconnect'
  | 'ping'
  | 'pong'
  | 'error'
  | 'user_message'
  | 'agent_response'
  | 'agent_error'
  | 'system_message'
  | 'tool_call'
  | 'task_start'
  | 'task_complete'
  | 'task_error'
  | 'turn_start'
  | 'turn_end'
  | 'step_start'
  | 'step_end'
  | 'reasoning_content'
  | 'subscribe'
  | 'unsubscribe'
  | 'broadcast'
  | 'command'
  | 'command_result'
  | 'permission_request'
  | 'permission_response'
  | 'agent_query'
  | 'user_answer'
  | 'agent_request'
  | 'agent_request_response'
  | 'agent_notify'
  | 'agent_delegate'
  | 'request_resolved'

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool' | 'agent_system' | 'agent'

/** Payload shapes shared by both apps; unknown keys stay available via the index signature. */
export interface MessageFileRef {
  name: string
  url: string
  path: string
  size: number
  type: string
  storage_key?: string
  local_path?: string
  sha256?: string
}

export interface MessageChangedFiles {
  total_added?: number
  total_deleted?: number
  total_modified?: number
  files_added?: string[]
  files_deleted?: string[]
  files_modified?: string[]
}

export interface MessageCommandResult {
  code?: number
  message?: string
  value?: string
  [key: string]: unknown
}

export interface MessageAskUserOption {
  name: string
  description: string
}

/**
 * Typed `data` payload. The backend payload is open-ended, but the fields both
 * apps consume are declared here so consumers never have to cast to `any`.
 */
export interface MessageData extends Record<string, unknown> {
  content?: string
  reasoning_content?: string
  raw_input?: string
  arguments?: string
  parameters?: Record<string, unknown>
  turn_id?: string
  tool_name?: string
  tool_call_id?: string
  tool_injected?: boolean
  status?: string | boolean
  severity?: string
  recovery_hint?: string
  index?: number
  request_id?: string
  message?: string
  request_type?: string
  question?: string
  timeout?: number
  command?: string
  result?: MessageCommandResult | string
  options?: MessageAskUserOption[]
  files?: MessageFileRef[]
  changed_files?: MessageChangedFiles
  crew_event?: string
  payload?: unknown
}

export interface Message {
  message_id: string
  message_type: MessageType
  timestamp: string
  role: MessageRole
  data: MessageData
  sender_id?: string
  receiver_id?: string
  room?: string
  subscription?: string
  session_id?: string
  turn_id?: string
  agent_id?: string
  sequence_number?: number
}

/** Payload of the server broadcast emitted after a permission/agent_query answer. */
export interface RequestResolvedData extends Record<string, unknown> {
  request_id: string
  resolved_type: string
}

/** Crew events travel inside a system_message's data (see socket handlers on both apps). */
export interface CrewEventData extends Record<string, unknown> {
  crew_event: string
  payload?: unknown
}

export function isRequestResolvedData(data: MessageData): data is MessageData & RequestResolvedData {
  return typeof data.request_id === 'string' && typeof data.resolved_type === 'string'
}

export function isCrewEventData(data: MessageData): data is MessageData & CrewEventData {
  return typeof data.crew_event === 'string'
}
