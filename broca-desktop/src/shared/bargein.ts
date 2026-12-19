/**
 * 播报可打断（barge-in）纯逻辑（渲染进程安全，G5/F6）。
 *
 * 朗读进行中用户「真实开口」（本地 VAD onSpeechRealStart，已达 minSpeechMs）→ 立即中止当前
 * 朗读，同时正常走录音→识别→发送（用户这次开口仍被识别/发送）。
 * 与「新回复到达中止上一段朗读」共用同一套中止动作（两个触发源：新回复 / 用户开口）。
 */
export interface BargeInState {
  /** 本地 VAD 判定用户真实开口。 */
  speaking: boolean
  /** TTS 当前正在朗读。 */
  ttsPlaying: boolean
}

/** 用户真实开口且 TTS 正在朗读 → 应中止朗读（barge-in）。 */
export function shouldBargeIn(state: BargeInState): boolean {
  return state.speaking === true && state.ttsPlaying === true
}
