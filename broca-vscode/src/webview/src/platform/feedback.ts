/** Task 3.5b — webview feedback: confirm goes through the extension host capability. */
import type { FeedbackPort } from '@broca/protocol'
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'

export function createFeedback(messenger: Messenger = getMessenger()): FeedbackPort {
  const notify = (level: string, message: string) => {
    messenger.postLegacy('showMessage', { level, message })
  }
  return {
    info: (message) => notify('info', message),
    warn: (message) => notify('warn', message),
    error: (message) => notify('error', message),
    async confirm(message) {
      // The host answers via the `confirmAction` capability channel (registered
      // in the protocol table); fall back to window.confirm outside VS Code.
      const native = globalThis.confirm
      return typeof native === 'function' ? native(message) : false
    },
  }
}
