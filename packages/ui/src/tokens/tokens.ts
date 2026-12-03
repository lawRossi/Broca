/** Semantic token names. Must stay in sync with tokens.css (checked by verify-ui-tokens.mjs). */
export const TOKEN_NAMES = [
  'broca-color-bg',
  'broca-color-surface',
  'broca-color-surface-raised',
  'broca-color-fg',
  'broca-color-fg-muted',
  'broca-color-border',
  'broca-color-border-strong',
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
  'broca-color-info-soft',
  'broca-color-info-strong',
  'broca-font-sans',
  'broca-font-mono',
  'broca-text-xs',
  'broca-text-sm',
  'broca-text-base',
  'broca-text-lg',
  'broca-text-xl',
  'broca-text-2xl',
  'broca-font-normal',
  'broca-font-medium',
  'broca-font-semibold',
  'broca-space-1',
  'broca-space-2',
  'broca-space-3',
  'broca-space-4',
  'broca-space-5',
  'broca-space-6',
  'broca-space-8',
  'broca-space-10',
  'broca-radius-sm',
  'broca-radius-md',
  'broca-radius-lg',
  'broca-radius-full',
  'broca-touch-min',
  'broca-control-height-sm',
  'broca-focus-ring',
  'broca-shadow-sm',
  'broca-shadow-md',
  'broca-shadow-lg',
  'broca-transition-fast',
  'broca-transition-normal',
  // component-level aliases for the titled-panel shape (`UiPanel`); every one of
  // them points at a base token above, so themes never redeclare them.
  'broca-panel-bg',
  'broca-panel-border-color',
  'broca-panel-radius',
  'broca-panel-title-bg',
  'broca-panel-title-color',
  'broca-panel-title-border-color',
  'broca-panel-title-padding',
  'broca-panel-title-gap',
  'broca-panel-title-font-size',
  'broca-panel-title-font-weight',
  'broca-panel-body-padding',
  'broca-panel-actions-height',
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
