/**
 * 「悬浮球隐藏 → 自动停止录音；重新显示 → 自动恢复（仅隐藏前在录音才恢复）」纯逻辑（渲染进程安全）。
 *
 * 触发源：主进程在悬浮球窗口 `show` / `hide` 时经 IPC `window:visibility` 通知渲染进程。
 * 语义：
 * - 隐藏时若麦克风（本地 VAD）正在录音 → 停止，并记为「因隐藏而停」；若本来没录 → 不记，
 *   这样重新显示时不会擅自开始录音（尊重用户手动暂停 / 未授权等情形）。
 * - 显示时仅当「此前因隐藏而停」才恢复录音，并清掉标记。
 */

export interface VadVisibilityState {
  /** 是否因悬浮球隐藏而停止录音（决定重新显示时是否恢复）。 */
  pausedByHide: boolean
}

export interface VadVisibilityDecision {
  /** 是否应停止当前录音。 */
  stopVad: boolean
  /** 是否应恢复录音。 */
  resumeVad: boolean
  /** 更新后的状态（供调用方保存）。 */
  state: VadVisibilityState
}

/**
 * 依可见性变化 + 当前录音状态，决定该停止 / 恢复录音。
 * @param state     上一状态（是否因隐藏而停）
 * @param visible   悬浮球是否可见（true=显示 / false=隐藏）
 * @param vadRunning 当前麦克风是否在录音
 */
export function decideVadOnVisibility(
  state: VadVisibilityState,
  visible: boolean,
  vadRunning: boolean,
): VadVisibilityDecision {
  if (!visible) {
    // 隐藏：正在录音则停止并记为「因隐藏而停」；本来没录则不记
    return {
      stopVad: vadRunning,
      resumeVad: false,
      state: { pausedByHide: vadRunning },
    }
  }
  // 显示：仅当此前因隐藏而停才恢复
  return {
    stopVad: false,
    resumeVad: state.pausedByHide,
    state: { pausedByHide: false },
  }
}
