import { defineStore } from 'pinia'
import { createTaskSlice } from './taskSlice.ts'

export const useTaskStore = defineStore('task', () => createTaskSlice())
