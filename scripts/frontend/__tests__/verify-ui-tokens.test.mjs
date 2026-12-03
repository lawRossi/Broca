/**
 * `verify-ui-tokens.mjs` self-tests.
 *
 * Two things are pinned here:
 *
 *  1. **The new value rules (D3)** — rule A `unknown-token`, rule B `fallback-drift`,
 *     rule C scan surface (`<style>` blocks + `.css`, `--broca-local-*` exemption,
 *     declaration-site exemption). Every probe runs against a throwaway fixture via
 *     `--root`, so a failure state is never left in the working tree
 *     (`.broca/AGENTS.md`: tests must not touch the real repo/production state).
 *  2. **The preserved structure assertions** — one case per previously-existing
 *     assertion, so a future refactor of the scanner cannot silently drop them.
 *
 * The success output is also asserted verbatim: `G4` judges Phase 1 by the literal
 * strings `unknown token references:` and `fallback drift:`.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const GUARD = join(ROOT, 'scripts/frontend/verify-ui-tokens.mjs')
const GEN = join(ROOT, 'scripts/frontend/gen-ui-theme-css.mjs')

const TOKENS_TS = `/** Semantic token names. */
export const TOKEN_NAMES = [
  'broca-color-surface',
  'broca-color-fg',
  'broca-focus-ring',
  'broca-touch-min',
] as const
`

// The `, #ffffff` inside `--broca-focus-ring` is deliberate: a **declaration site**
// may carry a fallback (D8), so this must stay green.
const TOKENS_CSS = `:root {
  color-scheme: light;
  --broca-color-surface: #ffffff;
  --broca-color-fg: #303133;
  --broca-focus-ring: 0 0 0 2px var(--broca-color-surface, #ffffff);
  --broca-touch-min: 32px;
}
`

const THEME_LIGHT = `:root[data-broca-theme='light'] {
  color-scheme: light;
  --broca-color-fg: #303133;
}
`
const THEME_DARK = `:root[data-broca-theme='dark'] {
  color-scheme: dark;
  --broca-color-fg: #e2e8f0;
}
`
const THEME_VSCODE = `:root[data-broca-theme='vscode-follow'] {
  color-scheme: dark;
  --broca-color-fg: var(--vscode-editor-foreground, #cccccc);
}
`
const WEB_INDEX = `:root {
  color-scheme: light;
}
`
const WEB_BASE = `:where([data-broca-ui]) button {
  min-height: var(--broca-touch-min);
}
`

let fixture

const put = (relative, text) => {
  const target = join(fixture, relative)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text)
}

const run = (...args) =>
  spawnSync(process.execPath, [GUARD, '--root', fixture, ...args], { cwd: ROOT, encoding: 'utf8' })

const output = (result) => `${result.stdout ?? ''}${result.stderr ?? ''}`

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-ui-tokens-guard-'))
  put('packages/ui/src/tokens/tokens.ts', TOKENS_TS)
  put('packages/ui/src/tokens/tokens.css', TOKENS_CSS)
  put('packages/ui/src/themes/light.css', THEME_LIGHT)
  put('packages/ui/src/themes/dark.css', THEME_DARK)
  put('packages/ui/src/themes/vscode-follow.css', THEME_VSCODE)
  put('broca-web/frontend/src/styles/index.css', WEB_INDEX)
  put('broca-web/frontend/src/styles/web-base.css', WEB_BASE)
  // Generate the fixture's `theme-css.generated.ts` with the real generator, so the
  // drift check (`gen-ui-theme-css --check`) starts in sync.
  const generated = spawnSync(process.execPath, [GEN, '--root', fixture], { cwd: ROOT, encoding: 'utf8' })
  expect(generated.status, output(generated)).toBe(0)
})

afterEach(() => rmSync(fixture, { recursive: true, force: true }))

describe('verify-ui-tokens: success output contract', () => {
  it('prints the exact counters G4 / Phase 1 depend on', () => {
    const result = run()
    expect(result.status, output(result)).toBe(0)
    expect(result.stdout).toContain('unknown token references: 0')
    expect(result.stdout).toContain('fallback drift: 0')
    expect(result.stdout).toContain('(4 tokens, 3 themes)')
  })
})

describe('verify-ui-tokens: rule A (unknown token names)', () => {
  it('rejects an unregistered token reference with file:line', () => {
    put('packages/ui/src/probe/Probe.vue', `<template><p>x</p></template>\n<style scoped>\n.p { color: var(--broca-color-muted); }\n</style>\n`)
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('packages/ui/src/probe/Probe.vue:3')
    expect(text).toContain('unknown-token')
    expect(text).toContain('var(--broca-color-muted)')
  })

  it('accepts a well-formed --broca-local-* private variable', () => {
    put(
      'packages/ui/src/probe/Local.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { --broca-local-probe-height: 20px; height: var(--broca-local-probe-height); }\n</style>\n`,
    )
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })

  it('rejects a private variable that borrows the semantic prefix (D2)', () => {
    put(
      'packages/ui/src/probe/BadLocal.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { --broca-probe-height: 20px; height: var(--broca-probe-height); }\n</style>\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('unknown-token')
    expect(text).toContain('var(--broca-probe-height)')
  })

  it('rejects a malformed --broca-local-* name', () => {
    put(
      'packages/ui/src/probe/BadLocalName.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { height: var(--broca-local-BadName); }\n</style>\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('unknown-token')
    expect(text).toContain('bad local var name')
  })
})

describe('verify-ui-tokens: rule B (dead fallbacks)', () => {
  it('rejects var(--broca-X, <fallback>) in a component style', () => {
    put(
      'packages/ui/src/probe/Fallback.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { color: var(--broca-color-fg, #333); }\n</style>\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('packages/ui/src/probe/Fallback.vue:3')
    expect(text).toContain('fallback-drift')
    // The reviewer-facing explanation must spell out the ban.
    expect(text).toContain('组件样式禁止 fallback')
  })

  it('rejects fallbacks in plain .css consumption sites too', () => {
    put('broca-web/frontend/src/styles/app.css', `.x { padding: 0 var(--broca-touch-min, 32px); }\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('broca-web/frontend/src/styles/app.css:1')
  })

  it('leaves declaration sites (tokens.css / themes) alone', () => {
    // Both files already carry a fallback in the fixture (see TOKENS_CSS / THEME_VSCODE).
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })

  it('parses nested parens in a fallback without truncating it', () => {
    put(
      'packages/ui/src/probe/Nested.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p {\n  box-shadow: var(--broca-shadow-sm, 0 1px 2px 0 rgba(0, 0, 0, 0.08));\n}\n</style>\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    // A greedy regex would have stopped at `rgba(0, 0, 0, 0.08)`'s first `)`.
    expect(text).toContain('var(--broca-shadow-sm, 0 1px 2px 0 rgba(0, 0, 0, 0.08))')
    expect(text).toContain('unknown-token')
  })

  it('ignores var() text inside CSS comments', () => {
    put(
      'packages/ui/src/probe/Comment.vue',
      `<template><p>x</p></template>\n<style scoped>\n/* old: color: var(--broca-color-fg, #333); */\n.p { color: var(--broca-color-fg); }\n</style>\n`,
    )
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })
})

describe('verify-ui-tokens: ratchet baseline', () => {
  it('--update-baseline records violations and default mode then passes', () => {
    put(
      'packages/ui/src/probe/Known.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { color: var(--broca-color-fg, #111); }\n</style>\n`,
    )
    expect(run().status).toBe(1)
    const updated = run('--update-baseline')
    expect(updated.status, output(updated)).toBe(0)
    expect(updated.stdout).toContain('baseline updated: 1 entries')
    const baseline = JSON.parse(readFileSync(join(fixture, 'scripts/frontend/style-baseline.json'), 'utf8'))
    expect(baseline.entries).toHaveLength(1)
    expect(baseline.entries[0].rule).toBe('fallback-drift')
    // Once baselined, the same tree passes while *new* violations still fail.
    expect(run().status, output(run())).toBe(0)
    put(
      'packages/ui/src/probe/New.vue',
      `<template><p>x</p></template>\n<style scoped>\n.p { color: var(--broca-color-fg, #222); }\n</style>\n`,
    )
    expect(run().status).toBe(1)
  })

  it('keeps other scripts\u2019 baseline entries when rewriting', () => {
    put(
      'scripts/frontend/style-baseline.json',
      JSON.stringify(
        {
          version: 1,
          entries: [
            { file: 'packages/ui/src/x/Other.vue', line: 1, rule: 'bare-color', text: 'color: #fff' },
            { file: 'packages/ui/src/x/Stale.vue', line: 1, rule: 'fallback-drift', text: 'var(--broca-color-fg, #999)' },
          ],
        },
        null,
        2,
      ),
    )
    const updated = run('--update-baseline')
    expect(updated.status, output(updated)).toBe(0)
    const baseline = JSON.parse(readFileSync(join(fixture, 'scripts/frontend/style-baseline.json'), 'utf8'))
    const rules = baseline.entries.map((entry) => entry.rule)
    expect(rules).toContain('bare-color')
    // The stale fallback entry is gone: this script owns those rule ids.
    expect(rules).not.toContain('fallback-drift')
  })
})

describe('verify-ui-tokens: preserved structure assertions', () => {
  it('fails when tokens.css misses a TS token declaration', () => {
    put('packages/ui/src/tokens/tokens.css', TOKENS_CSS.replace('  --broca-color-fg: #303133;\n', ''))
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('tokens.css missing declaration for --broca-color-fg')
  })

  it('fails when tokens.css declares a token that is not in TOKEN_NAMES', () => {
    put('packages/ui/src/tokens/tokens.css', `${TOKENS_CSS}  \n:root {\n  --broca-extra: 1px;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('undeclared TS token --broca-extra')
  })

  it('fails when a theme misses its selector', () => {
    put('packages/ui/src/themes/dark.css', `:root {\n  color-scheme: dark;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('dark.css: missing theme selector')
  })

  it('fails when a theme forgets color-scheme', () => {
    put('packages/ui/src/themes/dark.css', `:root[data-broca-theme='dark'] {\n  --broca-color-fg: #e2e8f0;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('dark.css: missing color-scheme declaration')
  })

  it('fails when a theme uses !important', () => {
    put(
      'packages/ui/src/themes/dark.css',
      `:root[data-broca-theme='dark'] {\n  color-scheme: dark;\n  --broca-color-fg: #e2e8f0 !important;\n}\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('!important is forbidden')
  })

  it('fails when a theme overrides an unknown token', () => {
    put(
      'packages/ui/src/themes/dark.css',
      `:root[data-broca-theme='dark'] {\n  color-scheme: dark;\n  --broca-nope: 1px;\n}\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('unknown token --broca-nope')
  })

  it('fails when vscode-follow stops mapping --vscode-*', () => {
    put('packages/ui/src/themes/vscode-follow.css', `:root[data-broca-theme='vscode-follow'] {\n  color-scheme: dark;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('must map --vscode-* workbench variables')
  })

  it('fails when theme-css.generated.ts is stale', () => {
    put(
      'packages/ui/src/themes/theme-css.generated.ts',
      `export const THEME_CSS: Readonly<Record<string, string>> = {}\n`,
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('theme-css.generated.ts is stale')
  })

  it('fails when the Web index forces color-scheme: light !important', () => {
    put('broca-web/frontend/src/styles/index.css', `:root {\n  color-scheme: light !important;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('still forces color-scheme: light !important')
  })

  it('fails when a web-base.css rule is not gated on [data-broca-ui]', () => {
    put('broca-web/frontend/src/styles/web-base.css', `${WEB_BASE}\nbutton {\n  color: red;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('is not gated on [data-broca-ui]')
  })

  it('fails when web-base.css loses the token-driven touch target rule', () => {
    put('broca-web/frontend/src/styles/web-base.css', `:where([data-broca-ui]) button {\n  color: red;\n}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('lost the gated touch target rule')
  })

  it('fails when a source injects an inline CSS variable', () => {
    put('packages/ui/src/probe/Inline.vue', `<template><p style="--broca-color-fg: red">x</p></template>\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('inline style CSS variable injection is forbidden')
  })
})
