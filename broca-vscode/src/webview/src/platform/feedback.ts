/** Task 3.5b — webview feedback: confirm goes through the extension host capability. */
import { confirm as confirmDialog } from '@broca/ui'
import type { FeedbackPort } from '@broca/protocol'
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'

/**
 * 是否运行在 VS Code webview 里（webview 沙箱注入了 `acquireVsCodeApi`）。
 *
 * 用来挑 confirm 的实现：webview 里 `window.confirm` 会被沙箱吞掉（不弹窗、返回
 * undefined，一律当作「取消」），破坏性操作就永久点不动；而宿主页外的浏览器环境
 * 没有 `UiConfirmHost`，内置对话框的 Promise 永远不 resolve。
 */
function inWebview(): boolean {
  return typeof (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi === 'function'
}

export function createFeedback(messenger: Messenger = getMessenger()): FeedbackPort {
  const notify = (level: string, message: string) => {
    messenger.postLegacy('showMessage', { level, message })
  }
  return {
    info: (message) => notify('info', message),
    warn: (message) => notify('warn', message),
    error: (message) => notify('error', message),
    async confirm(message) {
      // webview 里用内置对话框（App / CrewApp / ConfigApp 都挂了 `UiConfirmHost`）：
      // 沙箱会吞掉 `window.confirm`，删除会话、删除任务这类确认必须要能真正弹出来。
      if (inWebview()) return await confirmDialog(message, '确认')
      const native = globalThis.confirm
      return typeof native === 'function' ? native(message) : false
    },
  }
}
