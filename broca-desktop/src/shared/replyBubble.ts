/**
 * 「最终回复文本气泡」纯逻辑（渲染进程安全）。
 *
 * 与 TTS 播报共用同一个触发点（选中 agent 的 `turn_end`）：
 * - 最终回复文本用 markdown 渲染进气泡并展示（TTS 关闭时也展示）；
 * - 自动结束逻辑：
 *   - 气泡不跟随 TTS 生命周期自动收起（自然播完 / barge-in 打断 / 手动停止播报都不自动关）；
 *   - 只由显式触发点收起：新 turn / 新消息 / 报错 / 切换选中 / 关开关 / 手动点 × 或点击悬浮球；
 *   - barge-in 打断播报后，等真正识别到 ASR 文本再收（见 recognizeSegment）；
 *   - TTS 未播报（关闭 / 无可朗读文本）→ 用 `estimateReadingMs` 估算的阅读时长兜底定时消失。
 * - 无论哪种情况，任何时候都可点 × 手动关闭（由渲染层接线）。
 */

/**
 * 估算纯文本的阅读/朗读时长（毫秒）：约 5 字/秒（按去空白后的字符数），
 * 下限 4s、上限 30s；空文本返回 0（调用方据此不设定时器）。
 */
export function estimateReadingMs(text: string): number {
  const len = (text ?? '').replace(/\s+/g, '').length
  if (len <= 0) return 0
  return Math.max(4000, Math.min(30000, Math.ceil(len / 5) * 1000))
}

/**
 * 文本气泡的兜底自动消失时长（毫秒）；返回 null 表示不设定时器：
 * - TTS 正在播报 → 交给 TTS 生命周期（播完 / 被打断时消失），不另设定时器；
 * - TTS 未播报 → 用阅读时长兜底（空文本 / 无字符 → null）。
 */
export function replyAutoDismissMs(text: string, ttsSpeaking: boolean): number | null {
  if (ttsSpeaking) return null
  const ms = estimateReadingMs(text)
  return ms > 0 ? ms : null
}
