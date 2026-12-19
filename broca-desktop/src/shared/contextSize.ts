/**
 * 悬浮球 hover 展示的「目标 agent 上下文大小」格式化（纯逻辑，便于单测）。
 *
 * 数值来自后端 `Agent.last_context_length`（最后一次 LLM 调用的上下文长度，
 * token 数）。空 / 非法值返回空串，UI 据此不展示。
 */

/** 将上下文 token 数压缩为紧凑展示：<1000 原样，千位用 k，百万位用 m。 */
export function formatContextSize(n?: number | null): string {
  if (n === undefined || n === null || !Number.isFinite(n) || n < 0) return ''
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}m`
}
