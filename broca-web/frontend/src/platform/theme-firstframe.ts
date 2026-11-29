/**
 * Web first-frame theme (Task 4.1 / Review R3.1 — Phase 4 Critical #5).
 *
 * The shared helper (`@broca/features`) only resolves the theme id and formats an
 * HTML attribute string for the VS Code host. On Web nobody wrote the attribute
 * before mount, so a user with a persisted dark theme got a light first paint on
 * every reload. `applyWebFirstFrameTheme()` closes that gap:
 *
 *   storage (new key → legacy keys) → resolveInitialTheme → data-broca-theme
 *
 * It runs in `main.ts` before `createApp().mount()`, so the attribute is present
 * before the first render and no CSP relaxation / inline script is involved.
 */
import { applyTheme } from '@broca/ui'
import { firstFrameThemeAttribute, resolveInitialTheme, THEME_ATTRIBUTE } from '@broca/features'
import type { StoragePort } from '@broca/protocol'
import { webStorage } from './storage'

export { THEME_ATTRIBUTE, resolveInitialTheme, firstFrameThemeAttribute }

/** New key first, then the legacy keys written by the pre-upgrade clients (C14). */
export const THEME_STORAGE_KEYS = ['broca_theme', 'broca_display_mode', 'theme', 'displayMode'] as const

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** Read the persisted preference (new key wins) and fall back to the OS setting. */
export function resolveWebInitialTheme(storage: StoragePort = webStorage): string {
  const [stored, ...legacyKeys] = THEME_STORAGE_KEYS
  const legacy = legacyKeys.map((key) => storage.get<string>(key)).find((value) => value !== null)
  return resolveInitialTheme(storage.get<string>(stored), legacy ?? null, systemPrefersDark())
}

/**
 * Write the resolved theme onto `<html>` before the app mounts.
 * `applyTheme` also injects the theme CSS, so dark colours are actually available;
 * if the registry rejects the id we still keep the attribute (CSS-only themes).
 */
export function applyWebFirstFrameTheme(storage: StoragePort = webStorage): string {
  const theme = resolveWebInitialTheme(storage)
  if (typeof document === 'undefined') return theme
  document.documentElement.setAttribute(THEME_ATTRIBUTE, theme)
  try {
    applyTheme(theme)
  } catch {
    /* unknown theme id: the attribute alone is the contract */
  }
  return theme
}
