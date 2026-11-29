// 「默认落点」：打开聊天页但 URL 里没有 session_id 时，应该进入哪个会话。
//
// 规则（产品确认）：
//   1. 有「上次访问的会话」记录，且该会话仍然存在 → 进它；
//   2. 没有记录（或记录已失效）→ 进会话列表第一个（列表按 created_at desc，即最新）；
//   3. 一个会话都没有 → 提示创建会话（宿主负责打开会话抽屉 + 创建弹窗）。
//
// 记录存在 StoragePort（Web: localStorage；VS Code: getState），因此同一设备上的
// 浏览器会记住自己的「上次会话」，不同用户/设备互不影响。
import type { PlatformContext } from '@broca/protocol'

export const LAST_SESSION_KEY = 'broca_last_session_id'

export type SessionLanding = { readonly type: 'session'; readonly sessionId: string } | { readonly type: 'create' }

/** 上次访问过的会话 id；没有记录时返回空串（不返回 null，方便直接取值比较）。 */
export function readLastSessionId(ctx: PlatformContext): string {
  const value = ctx.storage.get<unknown>(LAST_SESSION_KEY)
  return typeof value === 'string' ? value.trim() : ''
}

/** 进入会话时记录：空 id 不写，避免把兜底跳转写成空记录。 */
export function writeLastSessionId(ctx: PlatformContext, sessionId: string): void {
  const id = sessionId.trim()
  if (!id) return
  ctx.storage.set(LAST_SESSION_KEY, id)
}

/** 会话被删除 / 探测失效时清掉记录，下次落点回退到列表第一个。 */
export function clearLastSessionId(ctx: PlatformContext): void {
  ctx.storage.remove(LAST_SESSION_KEY)
}

export interface SessionLandingInput {
  /** 上次访问的会话 id（可能为空串）。 */
  readonly lastSessionId?: string
  /** 上次会话是否仍然可用（宿主探测结果）；未探测时按可用处理。 */
  readonly lastSessionValid?: boolean
  /** 会话列表第一个（最新）的 id；列表为空时为空串。 */
  readonly firstSessionId?: string
}

/** 纯函数：按「上次 → 第一个 → 提示创建」决定默认落点。 */
export function decideSessionLanding(input: SessionLandingInput = {}): SessionLanding {
  const last = (input.lastSessionId ?? '').trim()
  if (last && (input.lastSessionValid ?? true)) return { type: 'session', sessionId: last }
  const first = (input.firstSessionId ?? '').trim()
  if (first) return { type: 'session', sessionId: first }
  return { type: 'create' }
}
