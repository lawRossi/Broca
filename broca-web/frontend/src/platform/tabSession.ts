/**
 * 标签页级会话记录（`sessionStorage`）。
 *
 * 为什么需要两层记录：
 * - 浏览器级（`localStorage`，见 `@broca/features` 的 `broca_last_session_id`）记录
 *   「上次访问的会话」，关掉标签页/重启浏览器后仍能回到它 → 新标签页打开 `/chat` 的兜底。
 * - 但同一个浏览器可能同时开着多个标签页，各自停在**不同**会话；如果只写浏览器级记录，
 *   A 标签页停在 s-1、B 标签页跳到 s-2 之后，A 标签页再去 `/chat` 就会被拽到 s-2。
 *   因此每个标签页再用 `sessionStorage` 记一份自己的当前会话，`/chat` 落点优先用它。
 *
 * `sessionStorage` 天然按标签页隔离（浏览器「复制标签页」会连它一起复制，符合预期），
 * 且在 Safari 无痕等场景下可能抛错，所以全部读写都做了降级。
 */
const TAB_SESSION_KEY = 'broca_tab_session_id'

/** 本标签页最近待过的会话；没有记录时返回空串。 */
export function readTabSessionId(): string {
  try {
    return (window.sessionStorage.getItem(TAB_SESSION_KEY) ?? '').trim()
  } catch {
    return ''
  }
}

/** 进入会话时记录；空 id 不写，避免把兜底跳转写成空记录。 */
export function writeTabSessionId(sessionId: string): void {
  const id = sessionId.trim()
  if (!id) return
  try {
    window.sessionStorage.setItem(TAB_SESSION_KEY, id)
  } catch {
    /* storage unavailable */
  }
}

/** 会话被删除 / 探测失效时清掉，落点回退到浏览器级记录或列表第一个。 */
export function clearTabSessionId(): void {
  try {
    window.sessionStorage.removeItem(TAB_SESSION_KEY)
  } catch {
    /* storage unavailable */
  }
}
