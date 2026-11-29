// C04: permission / ask-user dialogs. `request_resolved` is a session-wide
// broadcast: close only the matching requestId and settle its callback once.
// Local timeout and turn_end fallbacks reuse the same idempotent resolver.
import { reactive } from 'vue'
import type { Message } from '@broca/protocol'
import { isRequestResolvedData, requestResolvedEvent } from '@broca/protocol'
import type { RealtimePort } from './realtimeSlice.ts'

export interface PermissionDialog {
  visible: boolean
  requestId: string | undefined
  senderId: string | undefined
  message: string
  requestType: string
  turnId: string | undefined
}
export interface AgentQueryDialog {
  visible: boolean
  requestId: string | undefined
  senderId: string | undefined
  question: string
  options: Array<{ name: string; description: string }>
  turnId: string | undefined
}

export interface PermissionSlice {
  permissionDialog: PermissionDialog
  agentQueryDialog: AgentQueryDialog
  onPermissionRequest(message: Message): void
  onAgentQuery(message: Message): void
  onRequestResolved(message: Message): void
  closeDialogsForRequest(requestId?: string): boolean
  closeDialogsForTurn(turnId?: string): void
  registerCallback(requestId: string, callback: () => void): () => void
  respondPermission(granted: boolean, sessionAction?: string): Promise<void>
  respondUserAnswer(answer: string): Promise<void>
  reset(): void
  readonly resolvedEventName: string
}

export function createPermissionSlice(opts: { realtime: RealtimePort; sessionId(): string }): PermissionSlice {
  const permissionDialog = reactive<PermissionDialog>({
    visible: false,
    requestId: undefined,
    senderId: undefined,
    message: '',
    requestType: 'general',
    turnId: undefined,
  })
  const agentQueryDialog = reactive<AgentQueryDialog>({
    visible: false,
    requestId: undefined,
    senderId: undefined,
    question: '',
    options: [],
    turnId: undefined,
  })
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const callbacks = new Map<string, Set<() => void>>()
  const resolved = new Set<string>()

  function clearTimer(requestId?: string): void {
    if (!requestId) return
    const timer = timers.get(requestId)
    if (timer) clearTimeout(timer)
    timers.delete(requestId)
  }

  function settle(requestId: string): void {
    clearTimer(requestId)
    const pending = callbacks.get(requestId)
    callbacks.delete(requestId)
    resolved.add(requestId)
    if (!pending) return
    for (const callback of [...pending]) callback()
  }

  function closeDialogsForRequest(requestId?: string): boolean {
    if (!requestId) return false
    let closed = false
    if (permissionDialog.visible && permissionDialog.requestId === requestId) {
      permissionDialog.visible = false
      permissionDialog.requestId = undefined
      permissionDialog.turnId = undefined
      closed = true
    }
    if (agentQueryDialog.visible && agentQueryDialog.requestId === requestId) {
      agentQueryDialog.visible = false
      agentQueryDialog.requestId = undefined
      agentQueryDialog.turnId = undefined
      closed = true
    }
    clearTimer(requestId)
    settle(requestId)
    return closed
  }

  function closeDialogsForTurn(turnId?: string): void {
    if (!turnId) return
    if (permissionDialog.visible && permissionDialog.turnId === turnId) {
      const id = permissionDialog.requestId
      permissionDialog.visible = false
      permissionDialog.requestId = undefined
      permissionDialog.turnId = undefined
      if (id) closeDialogsForRequest(id)
    }
    if (agentQueryDialog.visible && agentQueryDialog.turnId === turnId) {
      const id = agentQueryDialog.requestId
      agentQueryDialog.visible = false
      agentQueryDialog.requestId = undefined
      agentQueryDialog.turnId = undefined
      if (id) closeDialogsForRequest(id)
    }
  }

  function armTimer(requestId: string | undefined, timeoutSec: number | undefined): void {
    if (!requestId) return
    clearTimer(requestId)
    const seconds = typeof timeoutSec === 'number' && timeoutSec > 0 ? timeoutSec : 300
    timers.set(
      requestId,
      setTimeout(() => closeDialogsForRequest(requestId), (seconds + 5) * 1000),
    )
  }

  function onPermissionRequest(message: Message): void {
    permissionDialog.visible = true
    permissionDialog.requestId = message.data?.request_id
    permissionDialog.senderId = message.sender_id
    permissionDialog.message = message.data?.message || 'Permission required'
    permissionDialog.requestType = message.data?.request_type || 'general'
    permissionDialog.turnId = message.turn_id
    armTimer(permissionDialog.requestId, message.data?.timeout)
  }

  function onAgentQuery(message: Message): void {
    agentQueryDialog.visible = true
    agentQueryDialog.requestId = message.data?.request_id
    agentQueryDialog.senderId = message.sender_id
    agentQueryDialog.question = message.data?.question || message.data?.content || ''
    agentQueryDialog.options = message.data?.options || []
    agentQueryDialog.turnId = message.turn_id
    armTimer(agentQueryDialog.requestId, message.data?.timeout)
  }

  function onRequestResolved(message: Message): void {
    // Only a matching request_id may close the local dialog; duplicates are no-ops.
    if (isRequestResolvedData(message.data)) closeDialogsForRequest(message.data.request_id)
  }

  function registerCallback(requestId: string, callback: () => void): () => void {
    if (resolved.has(requestId)) return () => {}
    let set = callbacks.get(requestId)
    if (!set) {
      set = new Set()
      callbacks.set(requestId, set)
    }
    set.add(callback)
    return () => set?.delete(callback)
  }

  async function respondPermission(granted: boolean, sessionAction?: string): Promise<void> {
    const requestId = permissionDialog.requestId
    await opts.realtime.respondPermission({
      granted,
      session_action: sessionAction,
      requestId,
      receiverId: permissionDialog.senderId || '',
      subscription: opts.sessionId() || undefined,
    })
    if (requestId) settle(requestId)
    permissionDialog.visible = false
    permissionDialog.requestId = undefined
    permissionDialog.turnId = undefined
  }

  async function respondUserAnswer(answer: string): Promise<void> {
    const requestId = agentQueryDialog.requestId
    await opts.realtime.sendUserAnswer({
      answer,
      requestId,
      receiverId: agentQueryDialog.senderId || '',
      subscription: opts.sessionId() || undefined,
    })
    if (requestId) settle(requestId)
    agentQueryDialog.visible = false
    agentQueryDialog.requestId = undefined
    agentQueryDialog.turnId = undefined
  }

  function reset(): void {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    callbacks.clear()
    resolved.clear()
    permissionDialog.visible = false
    agentQueryDialog.visible = false
  }

  // Register the broadcast handler once for the lifetime of the store.
  // The subscription is owned by the store lifetime and released on cleanup.
  const unsubscribeResolved = opts.realtime.on(requestResolvedEvent.name, (payload) => {
    onRequestResolved(payload as Message)
  })
  void unsubscribeResolved

  return {
    permissionDialog,
    agentQueryDialog,
    onPermissionRequest,
    onAgentQuery,
    onRequestResolved,
    closeDialogsForRequest,
    closeDialogsForTurn,
    registerCallback,
    respondPermission,
    respondUserAnswer,
    reset,
    resolvedEventName: requestResolvedEvent.name,
  }
}
