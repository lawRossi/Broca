/**
 * 运行计时格式化（纯逻辑，渲染进程安全）。
 * 用于悬浮球在选中 agent「运行中」时展示已运行时长。
 */

/** 把已运行时长（ms）格式化为 `M:SS`（≥1 小时为 `H:MM:SS`）。非法/负值按 0 处理。 */
export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const s = totalSec % 60
  const m = Math.floor(totalSec / 60) % 60
  const h = Math.floor(totalSec / 3600)
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`
  return `${m}:${pad(s)}`
}
