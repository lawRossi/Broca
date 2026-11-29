/**
 * Web 首帧主题回归（Review R3.1 — 关闭 Phase 4 Critical #5）。
 *
 * 旧实现：`platform/theme-firstframe.ts` 只是 re-export，`main.ts` 未接线，
 * `createUIPlugin` 又兜底把根属性写成 light → 用户选了深色，刷新后回浅色。
 * 这里逐条断言「存储偏好 → 根属性 → 主题注册表」的链路。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { currentTheme } from '@broca/ui'
import type { StoragePort } from '@broca/protocol'
import {
  applyWebFirstFrameTheme,
  resolveWebInitialTheme,
  THEME_ATTRIBUTE,
  THEME_STORAGE_KEYS,
} from '@/platform/theme-firstframe'

function fakeStorage(entries: Record<string, string>): StoragePort {
  const data = new Map(Object.entries(entries))
  return {
    get<T>(key: string): T | null {
      const value = data.get(key)
      return value === undefined ? null : (value as T)
    },
    set<T>(key: string, value: T): void {
      data.set(key, String(value))
    },
    remove(key: string): void {
      data.delete(key)
    },
  }
}

function stubMatchMedia(dark: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: dark && query.includes('dark'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  })
}

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.removeAttribute(THEME_ATTRIBUTE)
  stubMatchMedia(false)
})

describe('Web 首帧主题（R3.1 / Phase 4 Critical #5）', () => {
  it('无任何偏好且系统为浅色 → light', () => {
    expect(resolveWebInitialTheme()).toBe('light')
    expect(applyWebFirstFrameTheme()).toBe('light')
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('light')
  })

  it('无任何偏好且系统为深色 → 跟随系统 dark', () => {
    stubMatchMedia(true)
    expect(applyWebFirstFrameTheme()).toBe('dark')
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark')
  })

  it('新键 broca_theme=dark → 挂载前写入根属性并注册主题（CSS 可用）', () => {
    window.localStorage.setItem(THEME_STORAGE_KEYS[0], 'dark')
    expect(applyWebFirstFrameTheme()).toBe('dark')
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark')
    expect(currentTheme()).toBe('dark')
  })

  it('仅存在旧版 legacy 键（theme=dark）也能恢复深色（C14 兼容）', () => {
    expect(resolveWebInitialTheme(fakeStorage({ theme: 'dark' }))).toBe('dark')
    expect(resolveWebInitialTheme(fakeStorage({ displayMode: 'dark' }))).toBe('dark')
  })

  it('回归：刷新后仍是 dark（模拟清空根属性后重新执行首帧逻辑）', () => {
    window.localStorage.setItem(THEME_STORAGE_KEYS[0], 'dark')
    applyWebFirstFrameTheme()
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark')

    // 模拟浏览器刷新：DOM 重建、属性丢失，存储保留
    document.documentElement.removeAttribute(THEME_ATTRIBUTE)
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBeNull()

    applyWebFirstFrameTheme()
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark')
  })

  it('存储值与系统相反时以存储为准（不覆盖用户显式选择）', () => {
    stubMatchMedia(true)
    window.localStorage.setItem(THEME_STORAGE_KEYS[0], 'light')
    expect(applyWebFirstFrameTheme()).toBe('light')
  })

  it('存储实现自身抛错时由调用方处理；默认 webStorage 已吞异常（隐私模式兜底）', () => {
    const broken: StoragePort = {
      get: () => {
        throw new Error('denied')
      },
      set: () => {
        throw new Error('denied')
      },
      remove: () => {
        throw new Error('denied')
      },
    }
    expect(() => resolveWebInitialTheme(broken)).toThrow()
    // 默认参数走真实 localStorage（内部 try/catch），不应抛错
    expect(() => applyWebFirstFrameTheme()).not.toThrow()
  })

  it('首帧 helper 只产出 CSP 安全的属性字符串（无 inline script/eval）', async () => {
    const { firstFrameThemeAttribute } = await import('@/platform/theme-firstframe')
    expect(firstFrameThemeAttribute('dark')).toBe('data-broca-theme="dark"')
    expect(firstFrameThemeAttribute('a"b')).not.toContain('"a"b"')
  })

  it('未知主题 id 时仍保留根属性（CSS-only 主题不崩）', () => {
    const spy = vi.spyOn(document.documentElement, 'setAttribute')
    const storage = fakeStorage({ broca_theme: 'vscode-follow' })
    const theme = applyWebFirstFrameTheme(storage)
    expect(theme).toBe('light') // resolveInitialTheme 只认 light/dark
    expect(spy).toHaveBeenCalledWith(THEME_ATTRIBUTE, 'light')
    spy.mockRestore()
  })
})
