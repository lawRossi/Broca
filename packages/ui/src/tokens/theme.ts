import { THEME_CSS } from '../themes/theme-css.generated.ts'

export const BROCA_THEME_ATTRIBUTE = 'data-broca-theme'

export interface ThemeDefinition {
  readonly id: string
  readonly label: string
  /** Full CSS text for this theme. Scoped to `:root[data-broca-theme='<id>']` by convention. */
  readonly css: string
  readonly extends?: string
  readonly colorScheme: 'light' | 'dark'
}

export interface ThemeModule {
  readonly default?: ThemeDefinition
  readonly theme?: ThemeDefinition
}

const registry = new Map<string, ThemeDefinition>()
let currentThemeId: string | undefined
let injectedSheet: CSSStyleSheet | undefined

function validate(def: ThemeDefinition): void {
  if (!/^[a-zA-Z][\w-]*$/.test(def.id)) throw new Error(`[broca/ui] invalid theme id: ${def.id}`)
  if (!def.label) throw new Error('[broca/ui] theme label must not be empty')
  if (!def.css.trim()) throw new Error(`[broca/ui] theme ${def.id} has no CSS`)
  if (def.colorScheme !== 'light' && def.colorScheme !== 'dark') {
    throw new Error(`[broca/ui] theme ${def.id} has invalid colorScheme`)
  }
}

/** Resolve the inherited CSS chain (parent first, child last so child wins the cascade). */
export function resolveThemeCss(id: string): string {
  const seen = new Set<string>()
  const chain: string[] = []
  let cursor: string | undefined = id
  while (cursor) {
    if (seen.has(cursor)) throw new Error(`[broca/ui] theme inheritance cycle at ${cursor}`)
    seen.add(cursor)
    const def = registry.get(cursor)
    if (!def) throw new Error(`[broca/ui] unknown theme: ${cursor}`)
    // Re-scope inherited declarations to the active theme so the cascade applies.
    const scoped = def.css.replace(new RegExp(`data-broca-theme=["']${def.id}["']`, 'g'), `data-broca-theme='${id}'`)
    chain.unshift(scoped)
    cursor = def.extends
  }
  return chain.join('\n')
}

function writeThemeCss(css: string): void {
  if (typeof document === 'undefined') return
  const doc = document as Document & { adoptedStyleSheets?: CSSStyleSheet[] }
  const canUseSheet =
    typeof CSSStyleSheet !== 'undefined' &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
    Array.isArray(doc.adoptedStyleSheets)

  if (canUseSheet) {
    // Constructable stylesheets work under stricter CSP than inline <style> tags.
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    const sheets = (doc.adoptedStyleSheets ?? []).filter((item) => item !== injectedSheet)
    doc.adoptedStyleSheets = [...sheets, sheet]
    injectedSheet = sheet
    return
  }

  let element = doc.querySelector('style[data-broca-theme-style]')
  if (!element) {
    element = doc.createElement('style')
    element.setAttribute('data-broca-theme-style', '')
    doc.head.append(element)
  }
  element.textContent = css
}

/** Register (or replace) a theme. CSS is applied immediately when it is the active theme. */
export function registerTheme(def: ThemeDefinition): void {
  validate(def)
  // Validate before mutating the registry so a rejected definition can never be
  // returned by listThemes() or resolved by a later applyTheme().
  if (def.extends === def.id) {
    throw new Error(`[broca/ui] theme ${def.id} cannot extend itself`)
  }
  if (def.extends && !registry.has(def.extends)) {
    throw new Error(`[broca/ui] theme ${def.id} extends unknown theme ${def.extends}`)
  }
  registry.set(def.id, { ...def })
  if (currentThemeId === def.id) writeThemeCss(resolveThemeCss(def.id))
}

export function getTheme(id: string): ThemeDefinition | undefined {
  return registry.get(id)
}

export function listThemes(): readonly ThemeDefinition[] {
  return [...registry.values()]
}

/** Activate a theme by writing `data-broca-theme` on the document root — never inline style vars. */
export function applyTheme(id: string): void {
  const def = registry.get(id)
  if (!def) throw new Error(`[broca/ui] unknown theme: ${id}`)
  currentThemeId = id
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute(BROCA_THEME_ATTRIBUTE, id)
    writeThemeCss(resolveThemeCss(id))
  }
}

export function currentTheme(): string | undefined {
  return currentThemeId
}

/** Built-in base theme every document can fall back to. */
const FALLBACK_THEME_ID = 'light'

/**
 * Remove a registered theme (revocation path for extension-provided themes).
 *
 * A theme that is currently active is deactivated first, so `[data-broca-theme]`
 * never keeps pointing at a deleted id: the document falls back to `light`. Removing
 * `light` itself while it is active clears the attribute instead (nothing left to
 * fall back to). Unknown ids are a silent no-op, which makes `dispose()` idempotent.
 */
export function unregisterTheme(id: string): void {
  if (!registry.has(id)) return
  if (currentThemeId === id) {
    if (id === FALLBACK_THEME_ID) {
      currentThemeId = undefined
      if (typeof document !== 'undefined') document.documentElement.removeAttribute(BROCA_THEME_ATTRIBUTE)
    } else {
      applyTheme(FALLBACK_THEME_ID)
    }
  }
  registry.delete(id)
}

/** Load a third-party theme module on demand (Vite/Node ESM). */
export async function importTheme(specifier: string): Promise<ThemeDefinition> {
  const loaded = (await import(/* @vite-ignore */ specifier)) as ThemeModule
  const def = loaded.default ?? loaded.theme
  if (!def) throw new Error(`[broca/ui] theme module ${specifier} has no default/theme export`)
  registerTheme(def)
  return def
}

/** Populate the registry with the three built-in themes (no DOM side effects). */
function seedBuiltinThemes(): void {
  for (const [id, css] of Object.entries(THEME_CSS)) {
    const colorScheme = id === 'light' ? 'light' : 'dark'
    registry.set(id, { id, label: id, css, colorScheme })
  }
}

/**
 * Test helper: restore the three built-in themes and clear injected CSS.
 *
 * Document cleanup lives here **only**; module load must not touch
 * `[data-broca-theme]`. Both hosts inject that attribute before any script runs
 * (VS Code: `extension/theme.ts` first-frame injection, Web: the HTML shell), and
 * wiping it on import made every webview start at `light` no matter what the user
 * had persisted — the visible symptom was "theme reverts after Reload Window".
 */
export function resetThemes(): void {
  registry.clear()
  currentThemeId = undefined
  const previousSheet = injectedSheet
  injectedSheet = undefined
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute(BROCA_THEME_ATTRIBUTE)
    document.querySelector('style[data-broca-theme-style]')?.remove()
    const doc = document as Document & { adoptedStyleSheets?: CSSStyleSheet[] }
    if (Array.isArray(doc.adoptedStyleSheets) && previousSheet) {
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((item) => item !== previousSheet)
    }
  }
  seedBuiltinThemes()
}

seedBuiltinThemes()
