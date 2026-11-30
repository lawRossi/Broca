/** VS Code webview feedback: all notifications stay in the webview via @broca/ui. */
import { confirm as confirmDialog, toast } from '@broca/ui'
import type { FeedbackPort } from '@broca/protocol'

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

/**
 * 所有级别都直接调用应用内 toast。早期版本把提示发到 legacy
 * `postLegacy('showMessage')`，但扩展宿主从来没有对应 case —— 保存失败等提示
 * 会静默丢失。反馈是纯前端关注点，不再经过 messenger。
 */
export function createFeedback(): FeedbackPort {
  return {
    success: (message) => toast.success(message),
    info: (message) => toast.info(message),
    warn: (message) => toast.warning(message),
    error: (message) => toast.error(message),
    async confirm(message) {
      if (inWebview()) return await confirmDialog(message, '确认')
      const native = globalThis.confirm
      return typeof native === 'function' ? native(message) : false
    },
  }
}
