import { defineStore } from 'pinia'
import { createRealtimeSlice } from './realtimeSlice.ts'

/** Shared socket/webview transport store (Web 与 webview 共用同一份实现). */
export const useRealtimeStore = defineStore('socket', () => createRealtimeSlice())
