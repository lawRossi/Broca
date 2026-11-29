import { describe, expect, it } from 'vitest'
import { formatSize } from './capture.ts'
import {
  DEFAULT_SCREENSHOT_HOTKEY,
  clampRect,
  computeContainFit,
  hasArea,
  isScreenshotHotkey,
  normalizeRect,
  selectionRect,
  sourceBounds,
  toSourceRect,
  type HotkeyEvent,
} from './geometry.ts'

function key(overrides: Partial<HotkeyEvent> = {}): HotkeyEvent {
  return { key: 'x', ctrlKey: true, shiftKey: true, ...overrides }
}

describe('isScreenshotHotkey', () => {
  it('matches Ctrl+Shift+X (and the macOS Cmd variant)', () => {
    expect(isScreenshotHotkey(key())).toBe(true)
    expect(isScreenshotHotkey(key({ ctrlKey: false, metaKey: true }))).toBe(true)
    expect(isScreenshotHotkey({ ...key(), key: 'X' })).toBe(true)
  })

  it('requires both the primary modifier and shift', () => {
    expect(isScreenshotHotkey(key({ shiftKey: false }))).toBe(false)
    expect(isScreenshotHotkey(key({ ctrlKey: false }))).toBe(false)
    expect(isScreenshotHotkey({ ...key(), key: 'y' })).toBe(false)
  })

  it('rejects alt unless the spec asks for it', () => {
    expect(isScreenshotHotkey(key({ altKey: true }))).toBe(false)
    expect(isScreenshotHotkey(key({ altKey: true }), { key: 'x', shift: true, alt: true })).toBe(true)
  })

  it('ignores IME composition and OS key repeat', () => {
    expect(isScreenshotHotkey(key({ isComposing: true }))).toBe(false)
    expect(isScreenshotHotkey(key({ repeat: true }))).toBe(false)
  })

  it('defaults to Ctrl/Cmd+Shift+X', () => {
    expect(DEFAULT_SCREENSHOT_HOTKEY).toEqual({ key: 'x', shift: true })
  })
})

describe('selection rectangles', () => {
  it('normalizes a drag performed in any direction', () => {
    expect(normalizeRect({ x: 300, y: 400 }, { x: 100, y: 200 })).toEqual({
      left: 100,
      top: 200,
      width: 200,
      height: 200,
    })
    expect(normalizeRect({ x: 100, y: 200 }, { x: 300, y: 400 })).toEqual({
      left: 100,
      top: 200,
      width: 200,
      height: 200,
    })
  })

  it('clamps a drag that leaves the viewport', () => {
    expect(clampRect({ left: -50, top: 10, width: 200, height: 900 }, { width: 120, height: 100 })).toEqual({
      left: 0,
      top: 10,
      width: 120,
      height: 90,
    })
  })

  it('treats sub-threshold drags as clicks', () => {
    const rect = selectionRect({ x: 10, y: 10 }, { x: 12, y: 12 }, { width: 500, height: 500 })
    expect(hasArea(rect)).toBe(false)
    expect(hasArea({ left: 0, top: 0, width: 40, height: 40 })).toBe(true)
  })
})

describe('computeContainFit', () => {
  it('letterboxes a wide frame vertically', () => {
    const fit = computeContainFit({ width: 1000, height: 500 }, { width: 1024, height: 768 })
    expect(fit.left).toBe(0)
    expect(fit.top).toBeCloseTo(128)
    expect(fit.width).toBeCloseTo(1024)
    expect(fit.height).toBeCloseTo(512)
    expect(fit.scale).toBeCloseTo(1.024)
  })

  it('pillarboxes a tall frame horizontally', () => {
    const fit = computeContainFit({ width: 500, height: 1000 }, { width: 800, height: 800 })
    expect(fit.left).toBeCloseTo(200)
    expect(fit.top).toBe(0)
    expect(fit.scale).toBeCloseTo(0.8)
  })

  it('never divides by zero for a degenerate frame', () => {
    const fit = computeContainFit({ width: 0, height: 0 }, { width: 800, height: 600 })
    expect(fit.scale).toBeGreaterThan(0)
    expect(Number.isFinite(fit.width)).toBe(true)
  })
})

describe('toSourceRect', () => {
  const fit = computeContainFit({ width: 1000, height: 500 }, { width: 1024, height: 768 })
  const source = { width: 1000, height: 500 }

  it('maps a CSS selection onto source pixels (letterbox offset removed)', () => {
    const rect = toSourceRect({ left: 100, top: 200, width: 200, height: 200 }, fit, source)
    expect(rect).toEqual({ left: 98, top: 70, width: 195, height: 195 })
  })

  it('accounts for HiDPI frames (2x source for the same viewport)', () => {
    const hidpiFit = computeContainFit({ width: 2880, height: 1800 }, { width: 1440, height: 900 })
    const rect = toSourceRect({ left: 10, top: 10, width: 100, height: 50 }, hidpiFit, { width: 2880, height: 1800 })
    expect(rect).toEqual({ left: 20, top: 20, width: 200, height: 100 })
  })

  it('clamps a selection that starts in the letterbox and ends outside the frame', () => {
    const rect = toSourceRect({ left: 0, top: 0, width: 1024, height: 768 }, fit, source)
    expect(rect.left).toBe(0)
    expect(rect.top).toBe(0)
    expect(rect.width).toBe(1000)
    expect(rect.height).toBe(500)
  })

  it('never returns a zero-area crop', () => {
    const rect = toSourceRect({ left: 500, top: 300, width: 0, height: 0 }, fit, source)
    expect(rect.width).toBeGreaterThanOrEqual(1)
    expect(rect.height).toBeGreaterThanOrEqual(1)
  })
})

describe('sourceBounds / formatSize', () => {
  it('spans the whole frame', () => {
    expect(sourceBounds({ width: 1280, height: 720 })).toEqual({ left: 0, top: 0, width: 1280, height: 720 })
    expect(sourceBounds({ width: 0, height: 0 })).toEqual({ left: 0, top: 0, width: 1, height: 1 })
  })

  it('formats the crop size badge', () => {
    expect(formatSize({ width: 1234, height: 567.6 })).toBe('1234 × 568')
  })
})
