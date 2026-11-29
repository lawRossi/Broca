import { reactive } from 'vue'

export type ToastType = 'success' | 'warning' | 'error' | 'info'

export interface ToastOptions {
  message: string
  type?: ToastType
  duration?: number
}

export interface ToastItem extends Required<ToastOptions> {
  id: number
}

let nextId = 1
export const toastItems = reactive<ToastItem[]>([])

export function showToast(options: ToastOptions | string, type: ToastType = 'info'): number {
  const normalized: ToastOptions = typeof options === 'string' ? { message: options, type } : options
  const item: ToastItem = {
    id: nextId++,
    message: normalized.message,
    type: normalized.type ?? 'info',
    duration: normalized.duration ?? 3000,
  }
  toastItems.push(item)
  if (item.duration > 0) {
    setTimeout(() => dismissToast(item.id), item.duration)
  }
  return item.id
}

export function dismissToast(id: number): void {
  const index = toastItems.findIndex((item) => item.id === id)
  if (index >= 0) toastItems.splice(index, 1)
}

export const toast = {
  show: showToast,
  success: (message: string) => showToast(message, 'success'),
  warning: (message: string) => showToast(message, 'warning'),
  error: (message: string) => showToast(message, 'error'),
  info: (message: string) => showToast(message, 'info'),
}
