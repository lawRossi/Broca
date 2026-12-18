/**
 * VAD 门控纯逻辑（渲染进程安全，无 DOM/node 依赖）。
 *
 * 用途：Silero VAD（@ricky0123/vad-web）在 `onSpeechEnd` 里给出的语音段是 16kHz 单声道
 * Float32 PCM。这里提供两件与配置 `vad.minSpeechMs` 相关的纯判断，供 Task 2.1 的段入口
 * 兜底与单测使用（G3/F6：低于最短语音时长的短促噪声不触发蓝色、不产段）。
 */

/** ASR/VAD 统一采样率（与后端 `/api/asr/stream` 的 16k s16le 一致）。 */
export const VAD_SAMPLE_RATE = 16000

/** 采样点数 → 毫秒。 */
export function samplesToMs(samples: number, sampleRate: number = VAD_SAMPLE_RATE): number {
  if (sampleRate <= 0) return 0
  return (samples / sampleRate) * 1000
}

/** 毫秒 → 采样点数（向下取整，floor）。 */
export function msToSamples(ms: number, sampleRate: number = VAD_SAMPLE_RATE): number {
  return Math.floor((ms / 1000) * sampleRate)
}

/**
 * 该段语音是否达到最短语音时长（`vad.minSpeechMs`）。
 * 短于 minSpeechMs 的段判为噪声丢弃 —— 不应驱动蓝色说话态、也不应产生待发送文本。
 */
export function passesMinSpeech(
  samples: number,
  minSpeechMs: number,
  sampleRate: number = VAD_SAMPLE_RATE,
): boolean {
  return samplesToMs(samples, sampleRate) >= minSpeechMs
}

/**
 * 由配置阈值推出 Silero 的双阈值：positive=阈值，negative=阈值-0.15（下限 0）。
 * 与 FrameProcessorOptions 的 `positiveSpeechThreshold` / `negativeSpeechThreshold` 对应。
 */
export function thresholdsFromConfig(threshold: number): {
  positiveSpeechThreshold: number
  negativeSpeechThreshold: number
} {
  const positive = Math.min(1, Math.max(0, threshold))
  const negative = Math.max(0, positive - 0.15)
  return { positiveSpeechThreshold: positive, negativeSpeechThreshold: negative }
}

/**
 * 把配置映射为 MicVAD 的 FrameProcessorOptions 里与端点/时长相关的字段。
 * - `vad.minSilenceMs` → redemptionMs（静音多久判定说完 —— G3 的「400ms 切断」）
 * - `vad.minSpeechMs` → minSpeechMs（最短语音，过滤噪声 —— G3/F6）
 * - `vad.threshold` → 双阈值（G3/F1 阈值消费）
 */
export function vadFrameOptions(cfg: {
  threshold: number
  minSilenceMs: number
  minSpeechMs: number
}): {
  positiveSpeechThreshold: number
  negativeSpeechThreshold: number
  redemptionMs: number
  minSpeechMs: number
} {
  const { positiveSpeechThreshold, negativeSpeechThreshold } = thresholdsFromConfig(cfg.threshold)
  return {
    positiveSpeechThreshold,
    negativeSpeechThreshold,
    redemptionMs: Math.max(0, cfg.minSilenceMs),
    minSpeechMs: Math.max(0, cfg.minSpeechMs),
  }
}
