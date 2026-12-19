import { describe, expect, it } from 'vitest'
import { decideVadOnVisibility, type VadVisibilityState } from './vadVisibility'

/**
 * 「悬浮球隐藏 → 停止录音；显示 → 按需恢复」纯逻辑单测。
 * 关键不变量：仅「隐藏前在录音」才会在重新显示时恢复；用户手动关麦/未授权（本来没录）不恢复。
 */
const initial: VadVisibilityState = { pausedByHide: false }

describe('vadVisibility（隐藏停录音 / 显示恢复 纯逻辑）', () => {
  it('隐藏时在录音 → 停止 + 记为因隐藏而停', () => {
    const d = decideVadOnVisibility(initial, false, true)
    expect(d.stopVad).toBe(true)
    expect(d.resumeVad).toBe(false)
    expect(d.state.pausedByHide).toBe(true)
  })

  it('隐藏时本来没在录音 → 什么都不做、不记标记', () => {
    const d = decideVadOnVisibility(initial, false, false)
    expect(d.stopVad).toBe(false)
    expect(d.resumeVad).toBe(false)
    expect(d.state.pausedByHide).toBe(false)
  })

  it('显示时此前因隐藏而停 → 恢复录音并清标记', () => {
    const d = decideVadOnVisibility({ pausedByHide: true }, true, false)
    expect(d.resumeVad).toBe(true)
    expect(d.stopVad).toBe(false)
    expect(d.state.pausedByHide).toBe(false)
  })

  it('显示时此前未因隐藏而停（用户手动关麦）→ 不恢复', () => {
    const d = decideVadOnVisibility(initial, true, false)
    expect(d.resumeVad).toBe(false)
    expect(d.stopVad).toBe(false)
    expect(d.state.pausedByHide).toBe(false)
  })

  it('完整来回：录音中隐藏→显示 应停一次再恢复一次', () => {
    let st = initial
    const hide = decideVadOnVisibility(st, false, true)
    expect(hide.stopVad).toBe(true)
    st = hide.state
    // 隐藏后麦克风确实停了（running=false）
    const show = decideVadOnVisibility(st, true, false)
    expect(show.resumeVad).toBe(true)
    st = show.state
    // 再次显示（已在录音）→ 不做任何事、不再恢复
    const showAgain = decideVadOnVisibility(st, true, true)
    expect(showAgain.resumeVad).toBe(false)
  })
})
