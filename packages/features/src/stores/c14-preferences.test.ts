// C14: legacy display-mode preferences survive the upgrade. New canonical keys and
// legacy keys are double-written; legacy copies are never removed, so a 4.4 rollback
// can still read the pre-upgrade preference.
//
// 主题侧的 C14（broca_theme / legacy `theme` 等）由真实实现 `themes/theme.test.ts`
// 覆盖；旧 `preferences.readTheme/writeTheme` 副本已随 themeSlice 一起删除。
import { describe, expect, it } from 'vitest'
import { createTestPlatform } from './testPlatform.ts'
import { DISPLAY_MODE_KEY, displayModeLegacyKey, readDisplayMode, writeDisplayMode } from './preferences.ts'

describe('C14 persisted preference compatibility', () => {
  it('reads the legacy per-session display mode written by the old Web/VSC entry', () => {
    const ctx = createTestPlatform()
    ctx.storage.set(displayModeLegacyKey('session-1'), 'detail')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBeNull()
    expect(readDisplayMode(ctx, 'session-1')).toBe('detail')
    expect(readDisplayMode(ctx, 'session-2')).toBe('concise')
  })

  it('double-writes new + legacy display-mode keys and keeps the legacy copy for rollback', () => {
    const ctx = createTestPlatform()
    ctx.storage.set(displayModeLegacyKey('session-1'), 'detail')
    writeDisplayMode(ctx, 'session-1', 'concise')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('concise')
    expect(ctx.storage.get(displayModeLegacyKey('session-1'))).toBe('concise')
    expect(readDisplayMode(ctx, 'session-1')).toBe('concise')
    ctx.storage.remove(DISPLAY_MODE_KEY)
    expect(readDisplayMode(ctx, 'session-1')).toBe('concise') // rollback reads legacy
  })

  it('prefers the new key when both old and new preferences exist', () => {
    const ctx = createTestPlatform()
    ctx.storage.set(displayModeLegacyKey('session-1'), 'detail')
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')
    expect(readDisplayMode(ctx, 'session-1')).toBe('concise')
  })
})
