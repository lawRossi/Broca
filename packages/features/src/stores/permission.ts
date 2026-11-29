import { defineStore } from 'pinia'
import { useChatStore } from './chat.ts'

/** Permission dialog state is shared with the chat store (single source of truth). */
export const usePermissionStore = defineStore('permission', () => {
  const chat = useChatStore()
  return {
    permissionDialog: chat.permissionDialog,
    agentQueryDialog: chat.agentQueryDialog,
    onRequestResolved: chat.onRequestResolved,
    onPermissionRequest: chat.onPermissionRequest,
    onAgentQuery: chat.onAgentQuery,
    closeDialogsForRequest: chat.closeDialogsForRequest,
    closeDialogsForTurn: chat.closeDialogsForTurn,
    respondPermission: chat.respondPermission,
    respondUserAnswer: chat.respondUserAnswer,
    registerCallback: chat.registerCallback,
  }
})

export type { PermissionDialog, AgentQueryDialog } from './permissionSlice.ts'
