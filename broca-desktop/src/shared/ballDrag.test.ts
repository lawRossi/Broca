import { describe, expect, it } from 'vitest'
import {
  beginDrag,
  dragMove,
  endDrag,
  initialDragState,
  LEFT_BUTTON_MASK,
} from './ballDrag'

describe('ballDrag 状态机', () => {
  it('未拖动时 pointermove 不产生任何移动', () => {
    const s = initialDragState()
    const r = dragMove(s, 100, 100, LEFT_BUTTON_MASK)
    expect(r).toEqual({ dx: 0, dy: 0, apply: false, ended: false })
  })

  it('按住左键拖动 → 输出屏幕增量并累计 moved', () => {
    const s = initialDragState()
    beginDrag(s, 10, 20)
    const r = dragMove(s, 15, 28, LEFT_BUTTON_MASK)
    expect(r).toEqual({ dx: 5, dy: 8, apply: true, ended: false })
    expect(s.moved).toBe(13)
    expect(s.lastScreenX).toBe(15)
    expect(s.lastScreenY).toBe(28)
  })

  it('回归：左键抬起后（buttons=0）的 pointermove 立即结束拖动且不移动窗口', () => {
    // 模拟 pointerup 丢失：dragging 仍为 true，但后续 pointermove 里左键已松开。
    // 修复前这里会继续 moveWindowBy → 球粘着鼠标跑；修复后必须 ended 且不 apply。
    const s = initialDragState()
    beginDrag(s, 0, 0)
    // 拖动中正常移动
    expect(dragMove(s, 10, 10, LEFT_BUTTON_MASK).apply).toBe(true)
    // pointerup 丢了，用户继续移动鼠标：buttons=0
    const r = dragMove(s, 40, 40, 0)
    expect(r).toEqual({ dx: 0, dy: 0, apply: false, ended: true })
    expect(s.dragging).toBe(false)
    // 结束后的后续 move 也不再移动
    expect(dragMove(s, 80, 80, 0).apply).toBe(false)
    expect(dragMove(s, 90, 90, LEFT_BUTTON_MASK).apply).toBe(false)
  })

  it('buttons 含其它位（如右键同时按下）仍视为左键按住', () => {
    const s = initialDragState()
    beginDrag(s, 0, 0)
    const r = dragMove(s, 3, 4, LEFT_BUTTON_MASK | 2)
    expect(r.apply).toBe(true)
    expect(r.dx).toBe(3)
    expect(r.dy).toBe(4)
  })

  it('零位移不触发移动、不累计 moved', () => {
    const s = initialDragState()
    beginDrag(s, 7, 7)
    const r = dragMove(s, 7, 7, LEFT_BUTTON_MASK)
    expect(r).toEqual({ dx: 0, dy: 0, apply: false, ended: false })
    expect(s.moved).toBe(0)
  })

  it('beginDrag 清零上一轮的 moved', () => {
    const s = initialDragState()
    beginDrag(s, 0, 0)
    dragMove(s, 100, 100, LEFT_BUTTON_MASK)
    expect(s.moved).toBe(200)
    beginDrag(s, 0, 0)
    expect(s.moved).toBe(0)
  })

  it('endDrag 幂等且清除 dragging', () => {
    const s = initialDragState()
    beginDrag(s, 0, 0)
    endDrag(s)
    expect(s.dragging).toBe(false)
    endDrag(s) // 再调用不报错
    expect(s.dragging).toBe(false)
  })
})
