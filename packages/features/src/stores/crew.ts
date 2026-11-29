import { defineStore } from 'pinia'
import { useRealtimeStore } from './realtime.ts'
import { createCrewSlice } from './crewSlice.ts'

export const useCrewStore = defineStore('crew', () => createCrewSlice(useRealtimeStore()))
