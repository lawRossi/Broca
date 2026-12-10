/**
 * 保存提示（成功 toast 的频率去重 + 时间格式化）。
 *
 * 为什么要去重：配置面板改成**自动保存**后，每次编辑停止 800ms 就会落一次盘。
 * 用户在「日志路径」这类字段里改几处、中间停顿超过 800ms，就会连弹好几条
 * 「已保存」—— 提示变成噪音。这里把「自动保存成功」的 toast 限流为 4s 一条；
 * 面板状态行里的「已保存 HH:mm:ss」不受限流（它每次都准确刷新），所以用户始终
 * 能确认「刚才那次存住了」。用户**显式点保存**时不做限流：那是主动操作，必须有反馈。
 */
import { usePlatform } from '@broca/protocol'

/** 自动保存成功提示的最小间隔（ms）。 */
export const SAVE_NOTICE_INTERVAL_MS = 4000

export interface SaveNotifier {
  /** 显式保存（按钮 / 快捷键）：每次都提示。 */
  announce(): void
  /** 自动保存：限流提示（状态行仍然每次都刷新）。 */
  announceThrottled(): void
  /** 保存失败：带原因，必须可见。 */
  notifyError(detail: string): void
}

export function createSaveNotifier(message: string): SaveNotifier {
  const platform = usePlatform()
  let lastAnnouncedAt = 0
  return {
    announce() {
      lastAnnouncedAt = Date.now()
      platform.feedback.info(message)
    },
    announceThrottled() {
      const now = Date.now()
      if (now - lastAnnouncedAt < SAVE_NOTICE_INTERVAL_MS) return
      lastAnnouncedAt = now
      platform.feedback.info(message)
    },
    notifyError(detail) {
      platform.feedback.error(`保存失败：${detail}`)
    },
  }
}

/** `已保存 12:03:45` 用的时间后缀（本地时区、24 小时制）。 */
export function formatSavedAt(at: Date | null): string {
  if (!at) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

/** 未知名异常 → 一行可读文案（面板状态行与 toast 共用）。 */
export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? '')
  return text || '未知错误'
}
