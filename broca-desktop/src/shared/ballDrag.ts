/**
 * 悬浮球拖拽状态机（纯逻辑，便于单测）。
 *
 * 背景 —— 拖动结束后悬浮球有时仍随鼠标移动：
 * 窗口是渲染进程通过 IPC 触发主进程 `setPosition` 程序化移动的。在这种持续移动
 * 窗口的场景下，`setPointerCapture` 的捕获可能丢失，`pointerup` / `pointercancel`
 * 未必能可靠投递到球元素上，于是 `dragging` 卡在 `true`。此后只要有 `pointermove`
 * 命中球（捕获未释放时哪怕鼠标已离开球也会命中），窗口就会继续 `moveWindowBy`，
 * 表现为「抬手后球还粘着鼠标跑」。
 *
 * 兜底：拖动/移动步骤一律用 PointerEvent 的 `buttons` 位掩码校验左键是否仍按下。
 * 左键已抬起（`buttons & 1 === 0`）即视为本次拖动结束，绝不继续移动窗口。
 * 这样即便 `pointerup` 丢失，第一个「无左键」的 `pointermove` 也会立刻收尾。
 */

/** PointerEvent.buttons / MouseEvent.buttons 中代表左键的位。 */
export const LEFT_BUTTON_MASK = 1

export interface DragState {
  dragging: boolean
  lastScreenX: number
  lastScreenY: number
  /** 本次拖动累计的位移量（用于区分点击 / 拖动，抑制误触点击）。 */
  moved: number
}

export function initialDragState(): DragState {
  return { dragging: false, lastScreenX: 0, lastScreenY: 0, moved: 0 }
}

/** 按下左键：开始一次拖动，记录起点并清零点击/拖动判定量。 */
export function beginDrag(state: DragState, screenX: number, screenY: number): void {
  state.dragging = true
  state.moved = 0
  state.lastScreenX = screenX
  state.lastScreenY = screenY
}

export interface DragMoveResult {
  /** 本次应移动窗口的屏幕像素增量。 */
  dx: number
  dy: number
  /** 是否应把增量传给窗口（为 false 时不要 moveWindowBy）。 */
  apply: boolean
  /** 左键已抬起，调用方应结束本次拖动（释放捕获等收尾）。 */
  ended: boolean
}

/**
 * 处理一次 pointermove。
 * @param state 拖动状态
 * @param screenX pointer event 的 screenX
 * @param screenY pointer event 的 screenY
 * @param buttons PointerEvent.buttons 位掩码
 */
export function dragMove(
  state: DragState,
  screenX: number,
  screenY: number,
  buttons: number,
): DragMoveResult {
  if (!state.dragging) return { dx: 0, dy: 0, apply: false, ended: false }

  // 左键已抬起：pointerup 可能已丢失 → 结束拖动，绝不继续跟手。
  if ((buttons & LEFT_BUTTON_MASK) === 0) {
    state.dragging = false
    return { dx: 0, dy: 0, apply: false, ended: true }
  }

  const dx = screenX - state.lastScreenX
  const dy = screenY - state.lastScreenY
  if (dx === 0 && dy === 0) return { dx: 0, dy: 0, apply: false, ended: false }

  state.lastScreenX = screenX
  state.lastScreenY = screenY
  state.moved += Math.abs(dx) + Math.abs(dy)
  return { dx, dy, apply: true, ended: false }
}

/** 结束拖动（幂等）。 */
export function endDrag(state: DragState): void {
  state.dragging = false
}
