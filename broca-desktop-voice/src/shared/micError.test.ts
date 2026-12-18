import { describe, expect, it } from 'vitest'
import { deviceLostError, toMicError } from './micError'

function domError(name: string): unknown {
  const e = new Error(name)
  e.name = name
  return e
}

describe('micError（麦克风错误文案映射）', () => {
  it('toMicError maps NotAllowedError and NotFoundError to distinct messages', () => {
    expect(toMicError(domError('NotAllowedError')).message).toBe('麦克风权限被拒绝')
    expect(toMicError(domError('SecurityError')).message).toBe('麦克风权限被拒绝')
    expect(toMicError(domError('NotFoundError')).message).toBe('未找到麦克风设备')
    expect(toMicError(domError('OverconstrainedError')).message).toBe('未找到麦克风设备')
    // 两类文案必须不同（G3/F14）
    expect(toMicError(domError('NotAllowedError')).message).not.toBe(
      toMicError(domError('NotFoundError')).message,
    )
  })

  it('toMicError passes through unknown errors', () => {
    expect(toMicError(new Error('boom')).message).toBe('boom')
    expect(toMicError('nope').message).toBe('nope')
  })

  it('deviceLostError has the device-lost message', () => {
    expect(deviceLostError().message).toBe('麦克风设备已断开')
  })
})
