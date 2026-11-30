/** Web feedback port backed by the shared @broca/ui primitives. */
import { confirm, toast } from '@broca/ui'
import type { FeedbackPort } from '@broca/protocol'
import { isSessionExpired } from './authSession'

/**
 * Swallow the failure burst of an expired session: `/chat` fires ~6 independent
 * requests (sessions / messages / turns / runner / socket), each reporting its own
 * generic error ("加载会话列表失败"、"连接失败"…), and none of them is actionable —
 * the transport has already logged the user out and is navigating to `/auth`.
 * `authSession` clears the window on the first successful response.
 */
function muted(): boolean {
  return isSessionExpired()
}

export const webFeedback: FeedbackPort = {
  success(message) {
    if (!muted()) toast.success(message)
  },
  info(message) {
    if (!muted()) toast.info(message)
  },
  warn(message) {
    if (!muted()) toast.warning(message)
  },
  error(message) {
    if (!muted()) toast.error(message)
  },
  async confirm(message) {
    return await confirm(message, '确认')
  },
}

export default webFeedback
