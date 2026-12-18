/**
 * 回音消除保护纯逻辑（渲染进程安全，G5/F5）。
 *
 * 朗读声经扬声器回采进麦克风 → 本地 VAD 可能把它当用户语音（球乱闪蓝 / 把 agent 自己的话
 * 当用户消息发回，自问自答反馈环）。
 *
 * 关键事实：AEC 只能消掉「在它的远端参考信号里」的音频。Chromium 的 AEC 参考来自
 * （a）WebRTC 远端流，以及（b）(Electron 45 / Chromium 156 的 build 默认开启的) Chrome-wide AEC
 * ——它把整个输出设备上的所有播放混进参考。实测：渲染进程 <audio> 播 Edge TTS 音频，回采被压
 * ~10–20dB（见 tts.ts 的 echoCancelable=true）。而系统原生 TTS（Web Speech / macOS `say`）由
 * 别的进程发声、不经过 Chromium 音频服务，AEC 拿不到参考 → 消不掉。即便 `getUserMedia` 里请求了
 * echoCancellation:true、`getSettings()` 也回 true，那只是「约束被接受」，不保证回采被消掉。
 *
 * 判定：
 * - 仅当「AEC 生效 **且** TTS 播放处于 AEC 的远端参考路径内」时，回采才会被消掉 → 朗读期间
 *   保留 VAD（可 barge-in）；
 * - 否则朗读期间**静默 VAD**（半双工退化，此时不支持语音打断）。
 */
export interface PlaybackEchoState {
  /** TTS 当前正在朗读。 */
  ttsPlaying: boolean
  /** 采集链路的 AEC（echoCancellation）是否生效。 */
  aecEffective: boolean
  /**
   * TTS 播放是否处于 AEC 的远端参考路径内（回采能被 AEC 消掉）。
   * 系统原生合成（Web Speech / `say`）为 false；缺省按 false 处理（保守=安全）。
   */
  ttsEchoCancelable?: boolean
}

/** 朗读中且回采不会被 AEC 消掉 → 静默 VAD（半双工退化）。 */
export function shouldSuppressVad(state: PlaybackEchoState): boolean {
  if (state.ttsPlaying !== true) return false
  const echoWillBeCancelled = state.aecEffective === true && state.ttsEchoCancelable === true
  return !echoWillBeCancelled
}
