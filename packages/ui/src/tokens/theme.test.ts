import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  applyTheme,
  currentTheme,
  getTheme,
  importTheme,
  listThemes,
  registerTheme,
  resetThemes,
  resolveThemeCss,
  unregisterTheme,
} from './theme.ts'
import { TOKEN_NAMES, isTokenName, tokenVar } from './tokens.ts'

// Vitest rewrites import.meta.url to http://; use the package cwd instead.
const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), 'utf8')

describe('semantic tokens', () => {
  it('keeps tokens.ts and tokens.css in sync in both directions', () => {
    const css = read('src/tokens/tokens.css')
    const declared = [...css.matchAll(/(?:^|\n)\s*(--broca-[\w-]+)\s*:/g)].map((m) => m[1].slice(2))
    expect(new Set(declared).size).toBe(declared.length)
    expect([...declared].sort()).toEqual([...TOKEN_NAMES].sort())
    expect(isTokenName(TOKEN_NAMES[0] ?? '')).toBe(true)
    expect(isTokenName('not-a-token')).toBe(false)
    expect(tokenVar('broca-color-bg')).toBe('var(--broca-color-bg)')
  })

  it('every theme overrides only known tokens and declares its own color-scheme', () => {
    for (const id of ['light', 'dark', 'vscode-follow']) {
      const css = read(`src/themes/${id}.css`)
      expect(css).toContain(`data-broca-theme='${id}'`)
      expect(css).toMatch(/color-scheme:\s*(light|dark)\s*;/)
      expect(css).not.toContain('!important')
      for (const [, name] of css.matchAll(/(?:^|\n)\s*(--broca-[\w-]+)\s*:/g)) {
        expect(TOKEN_NAMES).toContain(name.slice(2))
      }
    }
    expect(read('src/themes/vscode-follow.css')).toMatch(/var\(--vscode-[\w-]+/)
  })

  /**
   * 回归（VS Code 里 task/job 详情页「不像 web 的抽屉」）：
   * `--broca-color-overlay` 曾映射到 `--vscode-editorWidget-background` —— 那是**实色**，
   * 于是 `UiDrawer` / `UiDialog` 的 backdrop 完全不透明：抽屉一开，底层的任务/Job 列表
   * 被整块盖死；抽屉面板底色（`--vscode-sideBar-background`）又与 backdrop 近色，
   * 「右侧浮层抽屉」在 VS Code 里看起来像「整页换了一块面板」，与 Web 的
   * `rgba(15, 23, 42, 0.45)` 半透明遮罩观感不一致。所有主题的遮罩都必须半透明。
   */
  it('keeps every overlay scrim translucent (no opaque workbench color)', () => {
    const sources = [
      ['tokens.css (default)', read('src/tokens/tokens.css')],
      ...(['light', 'dark', 'vscode-follow'] as const).map(
        (id) => [`${id}.css`, read(`src/themes/${id}.css`)] as const,
      ),
    ]
    for (const [label, css] of sources) {
      const value = css.match(/--broca-color-overlay:\s*([^;]+);/)?.[1]?.trim()
      expect(value, `${label}: --broca-color-overlay missing`).toBeTruthy()
      expect(value, `${label}: overlay must not alias an opaque workbench color`).not.toMatch(/var\(--vscode-/)
      const alpha = Number(/rgba\([^)]*?([\d.]+)\s*\)/.exec(value ?? '')?.[1])
      expect(
        Number.isFinite(alpha) && alpha > 0 && alpha < 1,
        `${label}: overlay needs 0 < alpha < 1, got "${value}"`,
      ).toBe(true)
    }
  })
})

describe('CSS-driven themes', () => {
  beforeEach(() => resetThemes())

  it('lists the three built-in themes', () => {
    expect(listThemes().map((theme) => theme.id)).toEqual(['light', 'dark', 'vscode-follow'])
    expect(getTheme('dark')?.colorScheme).toBe('dark')
  })

  it('inherits unoverridden variables from the extended theme in computed style', () => {
    const darkPrimary = getTheme('dark')?.css.match(/--broca-color-primary:\s*([^;]+);/)?.[1]
    expect(darkPrimary).toBeTruthy()
    registerTheme({
      id: 'custom',
      label: 'C',
      extends: 'dark',
      colorScheme: 'dark',
      css: ":root[data-broca-theme='custom'] { --broca-color-primary: #123456; }",
    })
    applyTheme('custom')

    const style = window.getComputedStyle(document.documentElement)
    expect(style.getPropertyValue('--broca-color-primary').trim()).toBe('#123456')
    expect(style.getPropertyValue('--broca-color-bg').trim()).toBe('#0f172a')
    expect(resolveThemeCss('custom')).toContain('--broca-color-primary')
    expect(resolveThemeCss('custom').indexOf('dark')).toBeLessThan(resolveThemeCss('custom').lastIndexOf('custom'))
  })

  it('switches themes via the data attribute without inline style variables', () => {
    applyTheme('light')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('light')
    expect(currentTheme()).toBe('light')
    expect(document.documentElement.getAttribute('style')).toBeNull()
    applyTheme('dark')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('dark')
    expect(window.getComputedStyle(document.documentElement).getPropertyValue('--broca-color-bg').trim()).toBe(
      '#0f172a',
    )
  })

  it('does not leave invalid theme definitions in the registry', () => {
    // Regression: registerTheme used to set() before validating `extends`.
    expect(() =>
      registerTheme({ id: 'broken', label: 'B', css: ':root{}', extends: 'missing', colorScheme: 'light' }),
    ).toThrow(/unknown theme/)
    expect(getTheme('broken')).toBeUndefined()
    expect(listThemes().map((theme) => theme.id)).not.toContain('broken')

    expect(() =>
      registerTheme({ id: 'self', label: 'S', css: ':root{}', extends: 'self', colorScheme: 'light' }),
    ).toThrow(/cannot extend itself/)
    expect(getTheme('self')).toBeUndefined()
  })

  it('rejects unknown themes and inheritance cycles', () => {
    expect(() => applyTheme('missing')).toThrow(/unknown theme/)
    registerTheme({ id: 'a', label: 'A', css: ':root{}', colorScheme: 'light' })
    registerTheme({ id: 'b', label: 'B', css: ':root{}', extends: 'a', colorScheme: 'light' })
    registerTheme({ id: 'a2', label: 'A2', css: ':root{}', extends: 'b', colorScheme: 'light' })
    // replace a to close the cycle a -> b -> a2 -> a
    registerTheme({ id: 'a', label: 'A', css: ':root{}', extends: 'a2', colorScheme: 'light' })
    expect(() => resolveThemeCss('a')).toThrow(/cycle/)
  })

  it('loads a third-party theme module dynamically', async () => {
    const def = {
      id: 'plugin',
      label: 'Plugin',
      css: ":root[data-broca-theme='plugin'] { --broca-color-primary: #abcdef; }",
      colorScheme: 'light' as const,
    }
    const specifier = `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(def)}`)}`
    const loaded = await importTheme(specifier)
    expect(loaded.id).toBe('plugin')
    expect(listThemes().map((theme) => theme.id)).toContain('plugin')
  })
})

/**
 * Extension-provided themes are revocable: deactivating an extension must leave no
 * trace, including `[data-broca-theme]` pointing at a now-missing id.
 */
describe('unregisterTheme', () => {
  beforeEach(() => resetThemes())

  it('unregister_theme_in_use_falls_back_to_light', () => {
    registerTheme({
      id: 'ext-theme',
      label: 'Ext',
      css: ":root[data-broca-theme='ext-theme'] { --broca-color-primary: #010203; }",
      colorScheme: 'dark',
    })
    applyTheme('ext-theme')
    expect(currentTheme()).toBe('ext-theme')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('ext-theme')

    unregisterTheme('ext-theme')

    expect(currentTheme()).toBe('light')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('light')
    expect(getTheme('ext-theme')).toBeUndefined()
    expect(listThemes().map((theme) => theme.id)).not.toContain('ext-theme')
    // The fallback theme is really applied, not just recorded as an id.
    expect(document.documentElement.getAttribute('style')).toBeNull()
  })

  it('is idempotent and leaves an unrelated current theme untouched', () => {
    expect(() => unregisterTheme('missing')).not.toThrow()
    expect(() => unregisterTheme('missing')).not.toThrow()
    expect(listThemes().map((theme) => theme.id)).toEqual(['light', 'dark', 'vscode-follow'])

    registerTheme({ id: 'idle', label: 'Idle', css: ':root{}', colorScheme: 'light' })
    applyTheme('dark')
    unregisterTheme('idle')
    unregisterTheme('idle')
    expect(currentTheme()).toBe('dark')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('dark')
    expect(listThemes().map((theme) => theme.id)).not.toContain('idle')
  })

  it('clears the attribute when the active fallback theme itself is removed', () => {
    // No base theme is left to fall back to, so the document must not keep pointing
    // at a deleted id.
    applyTheme('light')
    unregisterTheme('light')
    expect(currentTheme()).toBeUndefined()
    expect(document.documentElement.hasAttribute('data-broca-theme')).toBe(false)
    expect(listThemes().map((theme) => theme.id)).not.toContain('light')
  })
})

/**
 * Regression (VS Code "主题 Reload 后变回修改前"): the module used to call
 * `resetThemes()` at import time, which **removes** `[data-broca-theme]` from
 * `<html>`. Both hosts inject that attribute before any script runs, so the wipe
 * silently discarded the persisted theme and every webview started at `light`.
 */
describe('module load must not touch the host-injected theme', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-broca-theme')
  })
  afterEach(() => {
    document.documentElement.removeAttribute('data-broca-theme')
  })

  it('keeps a first-frame attribute that was injected before the bundle ran', async () => {
    document.documentElement.setAttribute('data-broca-theme', 'dark')
    vi.resetModules()
    await import('./theme.ts')
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('dark')
  })
})
