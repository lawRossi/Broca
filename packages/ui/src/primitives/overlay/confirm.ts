import { reactive } from 'vue'

export interface ConfirmOptions {
  title?: string
  confirmText?: string
  cancelText?: string
}

export interface ConfirmRequest extends Required<ConfirmOptions> {
  id: number
  message: string
  resolve(result: boolean): void
}

let nextId = 1
export const confirmRequests = reactive<ConfirmRequest[]>([])

/** Promise-based replacement for ElMessageBox.confirm. */
export function confirm(message: string, title = '确认', options: ConfirmOptions = {}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    confirmRequests.push({
      id: nextId++,
      message,
      title,
      confirmText: options.confirmText ?? '确定',
      cancelText: options.cancelText ?? '取消',
      resolve,
    })
  })
}

export function resolveConfirm(id: number, result: boolean): void {
  const index = confirmRequests.findIndex((request) => request.id === id)
  if (index < 0) return
  const [request] = confirmRequests.splice(index, 1)
  request?.resolve(result)
}
