/** Semantic token names. Must stay in sync with tokens.css (checked by verify-ui-tokens.mjs). */
export const TOKEN_NAMES = [
  'broca-color-bg',
  'broca-color-surface',
  'broca-color-surface-raised',
  'broca-color-fg',
  'broca-color-fg-muted',
  'broca-color-border',
  'broca-color-focus',
  'broca-color-overlay',
  'broca-color-code-bg',
  'broca-color-primary',
  'broca-color-primary-strong',
  'broca-color-primary-soft',
  'broca-color-primary-contrast',
  'broca-color-success',
  'broca-color-warning',
  'broca-color-danger',
  'broca-color-info',
  'broca-font-sans',
  'broca-font-mono',
  'broca-text-xs',
  'broca-text-sm',
  'broca-text-base',
  'broca-text-lg',
  'broca-text-xl',
  'broca-font-normal',
  'broca-font-medium',
  'broca-font-semibold',
  'broca-space-1',
  'broca-space-2',
  'broca-space-3',
  'broca-space-4',
  'broca-space-6',
  'broca-space-8',
  'broca-radius-sm',
  'broca-radius-md',
  'broca-radius-lg',
  'broca-radius-full',
  'broca-touch-min',
  'broca-focus-ring',
  'broca-shadow-sm',
  'broca-shadow-md',
  'broca-shadow-lg',
  'broca-transition-fast',
  'broca-transition-normal',
] as const

export type TokenName = (typeof TOKEN_NAMES)[number]
export type CssTokenName = `--${TokenName}`

const TOKEN_SET: ReadonlySet<string> = new Set(TOKEN_NAMES)

export function isTokenName(value: string): value is TokenName {
  return TOKEN_SET.has(value)
}

export function tokenVar(name: TokenName): `var(--${TokenName})` {
  return `var(--${name})`
}
