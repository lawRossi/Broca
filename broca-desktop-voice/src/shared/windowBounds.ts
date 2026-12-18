/**
 * 悬浮球位置夹回可见区的纯逻辑（G1/F4）。
 *
 * 上次记住的位置可能落在外接屏已断开/分辨率变小后的可见区之外——启动时若球
 * 矩形不与任何屏幕工作区相交，则夹回某个可见屏幕的工作区内，保证球能看到也能拖回。
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

function intersects(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

function clamp(v: number, lo: number, hi: number): number {
  if (hi < lo) return lo
  return Math.min(Math.max(v, lo), hi)
}

/** 点到矩形的平方距离（用于挑选最近的屏幕）。 */
function distSqToRect(p: Point, r: Rect): number {
  const dx = p.x < r.x ? r.x - p.x : p.x > r.x + r.width ? p.x - (r.x + r.width) : 0
  const dy = p.y < r.y ? r.y - p.y : p.y > r.y + r.height ? p.y - (r.y + r.height) : 0
  return dx * dx + dy * dy
}

/**
 * 若球矩形与任一屏幕工作区相交 → 保留原位置；否则夹回距离最近的屏幕工作区内。
 * @param pos 保存的球左上角
 * @param size 球尺寸
 * @param workAreas 各屏幕工作区（不含系统菜单栏/Dock）
 */
export function clampToVisibleArea(pos: Point, size: { width: number; height: number }, workAreas: Rect[]): Point {
  if (workAreas.length === 0) return pos
  const ballRect: Rect = { x: pos.x, y: pos.y, width: size.width, height: size.height }
  if (workAreas.some((wa) => intersects(ballRect, wa))) return pos

  // 选距离最近的工作区作为夹回目标
  let target = workAreas[0]
  let best = Number.POSITIVE_INFINITY
  for (const wa of workAreas) {
    const d = distSqToRect({ x: pos.x + size.width / 2, y: pos.y + size.height / 2 }, wa)
    if (d < best) {
      best = d
      target = wa
    }
  }
  return {
    x: clamp(pos.x, target.x, target.x + target.width - size.width),
    y: clamp(pos.y, target.y, target.y + target.height - size.height),
  }
}
