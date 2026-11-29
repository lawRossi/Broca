import { defineStore } from 'pinia'
import { createSessionSlice } from './sessionSlice.ts'

export const useSessionStore = defineStore('session', () => createSessionSlice())
