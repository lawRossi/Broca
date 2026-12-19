/**
 * 麦克风采集错误 → 用户可读文案（渲染进程安全，纯映射）。
 *
 * 与 `extensions/voice-input/src/frontend/adapter.ts::toMicError` 逐条一致：
 * 权限被拒（NotAllowedError/SecurityError）与未找到设备（NotFoundError/OverconstrainedError）
 * 必须分成两套文案（G3/F7 + G3/F14）。
 */

export function toMicError(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new Error('麦克风权限被拒绝')
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return new Error('未找到麦克风设备')
  }
  return error instanceof Error ? error : new Error(String(error))
}

/** 设备在录音过程中被拔掉/切换时使用的提示文案（G3/F16）。 */
export function deviceLostError(): Error {
  return new Error('麦克风设备已断开')
}
