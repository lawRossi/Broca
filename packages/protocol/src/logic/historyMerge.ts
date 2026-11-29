/**
 * 历史消息「整页重载」的合并策略（与 Web 端 `broca-web/frontend/src/stores/chat.ts`
 * 的 loadHistory 语义保持一致）。
 *
 * 背景（Bug：明细模式下撤销成功后页面不刷新）：
 *   撤销/重做/清空历史后，WebView 会调用 loadHistory(skip=0) 重新拉取消息。
 *   服务端 `/session/{id}/messages` 会过滤 `reverted=True`，被撤销的消息不再出现在
 *   响应里。若重载时仍以「旧列表」为 base 合并，这些消息会被当成 live 消息保留下来，
 *   导致撤销成功后列表看起来毫无变化。
 *
 * 约定（关键）：
 *   调用方 `loadHistory(skip=0)` **必须在发请求前清空 `messages`**。
 *   因此传进来的 `liveMessages` 只可能包含「请求往返期间 socket 新到」的消息，
 *   服务端返回的数据是唯一权威 base。
 *
 * 例外（`applyHistoryPageWithLive`）：从「精简模式」切到「明细模式」时，`messages`
 * 里已经累积了本浏览器打开会话以来收到的实时消息，历史却还没拉过。这时既要补拉
 * 第一页，又不能让还没落库的流式消息消失，所以保留「比第一页最新一条更新」的实时消息。
 */

export interface HasMessageId {
  message_id: string
}

export interface HasMessageIdAndTime extends HasMessageId {
  timestamp?: string
}

/** Parse an ISO-ish timestamp; null when absent/unparsable (treated as unordered). */
function toMillis(value: string | undefined | null): number | null {
  if (!value) return null
  // Naive server timestamps (`2026-01-01T00:00:00.000`) must be read as UTC.
  const hasZone = /(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(value)
  const ms = new Date(hasZone ? value : `${value}Z`).getTime()
  return Number.isNaN(ms) ? null : ms
}

export interface ApplyHistoryReloadParams<T extends HasMessageId> {
  /** 服务端返回（并已通过 processMessage 过滤）的消息，顺序即最终展示顺序 */
  apiMessages: T[]
  /** 请求往返期间新到的消息（调用方清空列表后、响应返回前 socket 推送的） */
  liveMessages: T[]
}

/**
 * 构造整页重载后的消息列表：服务端数据在前，请求期间新到的消息追加在后（按 id 去重）。
 */
export function applyHistoryReload<T extends HasMessageId>({
  apiMessages,
  liveMessages,
}: ApplyHistoryReloadParams<T>): T[] {
  if (liveMessages.length === 0) return apiMessages
  const apiIds = new Set(apiMessages.map((m) => m.message_id))
  const extras = liveMessages.filter((m) => !apiIds.has(m.message_id))
  return extras.length > 0 ? [...apiMessages, ...extras] : apiMessages
}

export interface ApplyHistoryPageWithLiveParams<T extends HasMessageIdAndTime> {
  /** 服务端第一页（最新的一页，按展示顺序升序） */
  apiMessages: T[]
  /** 拉取前列表里已有的实时消息（可能包含还没落库的流式消息） */
  liveMessages: T[]
}

/**
 * 模式切换（精简 → 明细）补拉第一页时的合并：
 *   - 服务端第一页是权威 base；
 *   - 已收到的实时消息只保留「比第一页最新一条更新」的（以及第一页为空时的全部），
 *     这些是尚未落库/刚刚落库的消息，不能让它们消失；
 *   - 更早的实时消息交给分页（Load more）重新取，避免把一屏之外的旧消息插到末尾。
 */
export function applyHistoryPageWithLive<T extends HasMessageIdAndTime>({
  apiMessages,
  liveMessages,
}: ApplyHistoryPageWithLiveParams<T>): T[] {
  if (liveMessages.length === 0) return apiMessages
  if (apiMessages.length === 0) return liveMessages
  const apiIds = new Set(apiMessages.map((m) => m.message_id))
  const newest = toMillis(apiMessages[apiMessages.length - 1]?.timestamp)
  const extras = liveMessages.filter((m) => {
    if (apiIds.has(m.message_id)) return false
    const at = toMillis(m.timestamp)
    // 无法比较时间时保守保留（宁可多留，也不能把正在流式输出的消息丢掉）。
    if (newest === null || at === null) return true
    return at >= newest
  })
  return extras.length > 0 ? [...apiMessages, ...extras] : apiMessages
}

export interface ApplyHistoryPrependParams<T extends HasMessageId> {
  /** 更早的一页（升序），会插到列表前面 */
  apiMessages: T[]
  /** 当前列表（保留已有对象，实时消息的流式内容不会被旧数据覆盖） */
  existing: T[]
}

/**
 * 翻页（Load more）合并：旧的按展示顺序插到前面，并去掉已经存在的 id
 * （翻页 offset 会因新消息到达而漂移，可能出现重叠行 → 重复 key）。
 */
export function applyHistoryPrepend<T extends HasMessageId>({
  apiMessages,
  existing,
}: ApplyHistoryPrependParams<T>): T[] {
  if (existing.length === 0) return apiMessages
  const seen = new Set(existing.map((m) => m.message_id))
  const older = apiMessages.filter((m) => !seen.has(m.message_id))
  return older.length > 0 ? [...older, ...existing] : existing
}
