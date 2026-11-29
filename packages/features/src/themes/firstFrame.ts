/** CSP-safe first-frame theme helper shared by Web (4.1) and VS Code (3.5a). */
export const THEME_ATTRIBUTE = 'data-broca-theme'

export function resolveInitialTheme(
  stored: string | null | undefined,
  legacy: string | null | undefined,
  systemDark: boolean,
): string {
  const value = stored || legacy
  if (value === 'light' || value === 'dark') return value
  return systemDark ? 'dark' : 'light'
}

export function firstFrameThemeAttribute(theme: string): string {
  const safe = theme.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `${THEME_ATTRIBUTE}="${safe}"`
}
