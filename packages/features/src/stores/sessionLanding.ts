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

export interface ResolveSessionLandingInput {
  /** 上次会话 id（可能来自本标签页 / 浏览器级 / 宿主 globalState 的多层记录）。 */
  readonly lastSessionId?: string
  /** 会话列表第一个（最新）的 id；列表为空时为空串。 */
  readonly firstSessionId?: string
  /**
   * 探测「上次会话」是否仍存在。Web 走 getSession；VS Code 的 webview 也复用同一平台 API。
   * 不传时按存在处理（纯前端场景不额外发请求）。
   */
  readonly probeSession?: (sessionId: string) => Promise<boolean>
  /** 探测失效时清掉宿主记录；宿主可以在这里同时清标签页级 + 浏览器级两层。 */
  readonly clearLastSessionId?: (sessionId: string) => void
}

/**
 * 带「上次会话」有效性探测的落点解析。
 *
 * Web 首次进 `/chat` 与两端「删除当前会话后换到哪个会话」共用这一份：
 * 记录可能指向已被删除的会话，必须先探测再交给 `decideSessionLanding`。
 */
export async function resolveSessionLanding(input: ResolveSessionLandingInput): Promise<SessionLanding> {
  const last = (input.lastSessionId ?? '').trim()
  let lastSessionValid = false
  if (last) {
    if (input.probeSession) {
      try {
        lastSessionValid = await input.probeSession(last)
      } catch {
        lastSessionValid = false
      }
    } else {
      lastSessionValid = true
    }
    if (!lastSessionValid) input.clearLastSessionId?.(last)
  }
  return decideSessionLanding({
    lastSessionId: last,
    lastSessionValid,
    firstSessionId: input.firstSessionId,
  })
}
