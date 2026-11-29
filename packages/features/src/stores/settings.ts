import { defineStore } from 'pinia'
import { createSettingsSlice } from './settingsSlice.ts'

export const useSettingsStore = defineStore('settings', () => createSettingsSlice())
