import { defineStore } from 'pinia'
import { createUserSlice } from './userSlice.ts'

export const useUserStore = defineStore('user', () => createUserSlice())
