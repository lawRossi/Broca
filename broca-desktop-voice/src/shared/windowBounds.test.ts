import { describe, expect, it } from 'vitest'
import { clampToVisibleArea } from './windowBounds'

const size = { width: 120, height: 120 }
const primary = { x: 0, y: 25, width: 1440, height: 875 }

describe('clampToVisibleArea（G1/F4）', () => {
  it('位置在可见区内 → 保留原位置', () => {
    expect(clampToVisibleArea({ x: 500, y: 300 }, size, [primary])).toEqual({ x: 500, y: 300 })
  })

  it('位置越界（外接屏已断）→ 夹回最近屏幕工作区', () => {
    const got = clampToVisibleArea({ x: 99999, y: 99999 }, size, [primary])
    expect(got.x).toBe(primary.x + primary.width - size.width)
    expect(got.y).toBe(primary.y + primary.height - size.height)
  })

  it('负坐标越界 → 夹回可见区左上', () => {
    const got = clampToVisibleArea({ x: -500, y: -500 }, size, [primary])
    // 球中心在 primary 之外、距 primary 最近 → 夹回 primary
    expect(got.x).toBeGreaterThanOrEqual(primary.x)
    expect(got.y).toBeGreaterThanOrEqual(primary.y)
  })

  it('多屏：位置落在第二块屏内 → 保留', () => {
    const secondary = { x: 1440, y: 0, width: 1920, height: 1080 }
    expect(clampToVisibleArea({ x: 1600, y: 200 }, size, [primary, secondary])).toEqual({ x: 1600, y: 200 })
  })
})
