import { defineStore } from 'pinia'
import { createJobSlice } from './jobSlice.ts'

export const useJobStore = defineStore('job', () => createJobSlice())
