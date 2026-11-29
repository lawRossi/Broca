import { defineStore } from 'pinia'
import { createAgentSlice } from './agentSlice.ts'

export const useAgentStore = defineStore('agent', () => createAgentSlice())
export type { Agent, AgentConfig, AgentStatus, FetchAgentsOptions } from './agentSlice.ts'
