/**
 * `verify-style-contract.mjs` self-tests (Phase 2, D3/D4).
 *
 * Every probe runs against a throwaway fixture via `--root` — the destructive cases
 * (bare colour, bare size, `font` shorthand, inline `style`, baseline growth) must
 * never be applied to the real working tree (`.broca/AGENTS.md`).
 *
 * What is pinned:
 *  - R1 bare colour literals are caught, and the allowed forms are not.
 *  - R2 bare size literals are caught, `var()`/`calc()` derivations and percentages are not.
 *  - R2's `font` shorthand size component is caught, and a weight alias in front of
 *    the size must not be mistaken for the size.
 *  - R3 `<template style="…">` bare values are caught, `style="--…"` is left to
 *    `verify-ui-tokens`.
 *  - D8: declaration sites (`tokens/`, `themes/`) are exempt.
 *  - R4: a baselined violation is silent, and `--update-baseline` **refuses to grow**
 *    unless `--force` is passed.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const GUARD = join(ROOT, 'scripts/frontend/verify-style-contract.mjs')
const BASELINE_PATH = 'scripts/frontend/style-baseline.json'

/** A consumption-site SFC with the given `<style>` body and optional template. */
const sfc = (styleBody, { template = '<template><p>x</p></template>', scoped = true } = {}) =>
  `${template}\n<style${scoped ? ' scoped' : ''}>\n${styleBody}\n</style>\n`

let fixture

const put = (relative, text) => {
  const target = join(fixture, relative)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text)
}

const run = (...args) =>
  spawnSync(process.execPath, [GUARD, '--root', fixture, ...args], { cwd: ROOT, encoding: 'utf8' })

const output = (result) => `${result.stdout ?? ''}${result.stderr ?? ''}`

const readBaseline = () => JSON.parse(readFileSync(join(fixture, BASELINE_PATH), 'utf8')).entries

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-style-contract-gate-'))
  // Declaration sites: literals are the whole point here (D8).
  put('packages/ui/src/tokens/tokens.css', ':root {\n  --broca-color-fg: #303133;\n  --broca-space-2: 8px;\n}\n')
  put('packages/ui/src/themes/light.css', ":root[data-broca-theme='light'] {\n  --broca-color-fg: #303133;\n}\n")
})

afterEach(() => rmSync(fixture, { recursive: true, force: true }))

describe('verify-style-contract: success output contract', () => {
  it('reports zero findings on a token-only tree', () => {
    put('packages/features/src/Ok.vue', sfc('.p {\n  padding: var(--broca-space-2);\n  color: var(--broca-color-fg);\n}'))
    const result = run()
    expect(result.status, output(result)).toBe(0)
    expect(result.stdout).toContain('[verify-style-contract] OK')
    expect(result.stdout).toContain('bare color literals: 0')
    expect(result.stdout).toContain('bare size literals: 0')
    expect(result.stdout).toContain('inline styles: 0')
  })
})

describe('verify-style-contract: R1 bare colour literals', () => {
  it('rejects a bare hex colour with file:line', () => {
    put(
      'packages/features/src/Probe.vue',
      sfc('.p {\n  color: var(--broca-color-fg);\n  background: #abcdef;\n}'),
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('packages/features/src/Probe.vue:5')
    expect(text).toContain('bare-color')
    expect(text).toContain('background: #abcdef')
  })

  it.each([
    ['rgb()', 'color: rgb(1, 2, 3)'],
    ['rgba()', 'border-color: rgba(0, 0, 0, 0.2)'],
    ['hsl()', 'fill: hsl(210 40% 50%)'],
    ['3-digit hex', 'stroke: #abc'],
  ])('rejects %s', (_label, declaration) => {
    put('packages/features/src/Color.vue', sfc(`.p { ${declaration}; }`))
    expect(run().status).toBe(1)
  })

  it.each([
    ['transparent', 'background: transparent'],
    ['currentColor', 'border-color: currentColor'],
    ['inherit', 'color: inherit'],
    ['a var() reference', 'color: var(--broca-color-fg)'],
    ['a var() reference inside a gradient', 'background: linear-gradient(180deg, var(--broca-color-fg), transparent)'],
  ])('allows %s', (_label, declaration) => {
    put('packages/features/src/Allowed.vue', sfc(`.p { ${declaration}; }`))
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })
})

describe('verify-style-contract: R2 bare size literals', () => {
  it.each([
    ['font-size', 'font-size: 14px'],
    ['padding', 'padding: 8px'],
    ['padding-top', 'padding-top: 3rem'],
    ['margin-bottom', 'margin-bottom: 2px'],
    ['gap', 'gap: 4px'],
    ['border-radius', 'border-radius: 6px'],
  ])('rejects a bare size in %s', (_label, declaration) => {
    put('packages/features/src/Size.vue', sfc(`.p { ${declaration}; }`))
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('bare-size')
  })

  it.each([
    ['a calc() derivation of tokens', 'padding: calc(var(--broca-space-2) * 1.5)'],
    ['plain token references', 'padding: var(--broca-space-2) var(--broca-space-2) 0'],
    ['a percentage', 'border-radius: 50%'],
    ['unitless zero', 'padding: 0'],
    ['a unitless line-height', 'line-height: 1.5'],
    ['a keyword', 'margin: auto'],
  ])('allows %s', (_label, declaration) => {
    put('packages/features/src/Allowed.vue', sfc(`.p { ${declaration}; }`))
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })
})

describe('verify-style-contract: R2 font shorthand', () => {
  it('rejects a bare size inside the shorthand', () => {
    put('packages/features/src/Font.vue', sfc('.p { font: 600 12px/1.4 var(--broca-font-sans); }'))
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('bare-size')
    expect(output(result)).toContain('font: 600 12px/1.4 var(--broca-font-sans)')
  })

  it('rejects a bare font family', () => {
    put('packages/features/src/Family.vue', sfc('.p { font: 600 var(--broca-text-xs)/1.4 Arial; }'))
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('bare-font-family')
  })

  it('allows the repo pattern — a weight alias in front of the size must not be read as the size', () => {
    put(
      'packages/features/src/OkFont.vue',
      sfc('.p { font: var(--broca-font-semibold) var(--broca-text-sm) / 1.4 var(--broca-font-sans); }'),
    )
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })

  it('allows `font: inherit`', () => {
    put('packages/features/src/Inherit.vue', sfc('.p { font: inherit; }'))
    expect(run().status).toBe(0)
  })
})

describe('verify-style-contract: R3 inline template styles', () => {
  it('rejects a bare value in a template style attribute', () => {
    put(
      'packages/features/src/Inline.vue',
      sfc('.p { color: var(--broca-color-fg); }', {
        template: '<template>\n  <p style="padding: 8px">x</p>\n</template>',
      }),
    )
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('packages/features/src/Inline.vue:2')
    expect(text).toContain('inline-style')
    expect(text).toContain('padding: 8px')
  })

  it('leaves `style="--…"` to verify-ui-tokens', () => {
    put(
      'packages/features/src/InlineVar.vue',
      sfc('.p { color: var(--broca-color-fg); }', {
        template: '<template>\n  <p style="--x: 1">x</p>\n</template>',
      }),
    )
    expect(run().status).toBe(0)
  })
})

describe('verify-style-contract: R5 hover needs a hover-capable media query', () => {
  it('rejects a bare :hover rule with file:line', () => {
    put('packages/features/src/Hover.vue', sfc('.card:hover {\n  color: var(--broca-color-fg);\n}'))
    const result = run()
    expect(result.status).toBe(1)
    const text = output(result)
    expect(text).toContain('packages/features/src/Hover.vue:3')
    expect(text).toContain('hover-without-media')
    expect(text).toContain('.card:hover')
  })

  it('accepts :hover inside @media (hover: hover)', () => {
    put(
      'packages/features/src/Guarded.vue',
      sfc('@media (hover: hover) {\n  .card:hover {\n    color: var(--broca-color-fg);\n  }\n}'),
    )
    expect(run().status).toBe(0)
  })

  it('follows grouping: an :active branch does not smuggle a :hover through', () => {
    put(
      'packages/features/src/Grouped.vue',
      sfc('.card:hover,\n.card:active {\n  background: var(--broca-color-primary-soft);\n}'),
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(output(result)).toContain('hover-without-media')
  })

  it('leaves scrollbar pseudo-elements alone', () => {
    put(
      'packages/features/src/Scroll.vue',
      sfc('.list::-webkit-scrollbar-thumb:hover {\n  background: var(--broca-color-border);\n}'),
    )
    expect(run().status).toBe(0)
  })

  it('reports the count in the success line', () => {
    put('packages/features/src/Ok.vue', sfc('.p { color: var(--broca-color-fg); }'))
    expect(run().stdout).toContain('unguarded :hover rules: 0')
  })
})

describe('verify-style-contract: D8 declaration sites', () => {
  it('exempts tokens/ and themes/', () => {
    put('packages/ui/src/tokens/extra.css', '.x { padding: 8px; color: #abcdef; }\n')
    put('packages/ui/src/themes/extra.css', ".x { background: #abcdef; }\n")
    const result = run()
    expect(result.status, output(result)).toBe(0)
  })
})

describe('verify-style-contract: R4 ratchet baseline', () => {
  const VIOLATION = sfc('.p { padding: 8px; color: #abcdef; }')

  it('keeps a baselined violation silent', () => {
    put('packages/features/src/Legacy.vue', VIOLATION)
    const first = run('--update-baseline')
    expect(first.status, output(first)).toBe(0)
    expect(readBaseline()).toHaveLength(2)

    const second = run()
    expect(second.status, output(second)).toBe(0)
    expect(second.stdout).toContain('baseline holds 2 shared entries')
  })

  it('update-baseline refuses to grow', () => {
    put('packages/features/src/Legacy.vue', VIOLATION)
    expect(run('--update-baseline').status).toBe(0)
    const before = readBaseline().length

    put('packages/features/src/New.vue', sfc('.p { gap: 4px; }'))
    const refused = run('--update-baseline')
    expect(refused.status).toBe(1)
    expect(output(refused)).toContain('refusing to grow the baseline')
    expect(output(refused)).toContain('--force')
    expect(readBaseline()).toHaveLength(before)

    const forced = run('--update-baseline', '--force')
    expect(forced.status, output(forced)).toBe(0)
    expect(output(forced)).toContain('WARNING')
    expect(readBaseline()).toHaveLength(before + 1)
  })

  it('allows the baseline to shrink without --force', () => {
    put('packages/features/src/Legacy.vue', VIOLATION)
    expect(run('--update-baseline').status).toBe(0)
    put('packages/features/src/Legacy.vue', sfc('.p { padding: var(--broca-space-2); }'))
    const shrunk = run('--update-baseline')
    expect(shrunk.status, output(shrunk)).toBe(0)
    expect(readBaseline()).toHaveLength(0)
  })

  it('preserves entries owned by verify-ui-tokens', () => {
    put(BASELINE_PATH, `${JSON.stringify({ version: 1, entries: [{ file: 'a.vue', line: 1, rule: 'unknown-token', text: 'var(--broca-nope)' }] }, null, 2)}\n`)
    put('packages/features/src/Legacy.vue', VIOLATION)
    expect(run('--update-baseline').status).toBe(0)
    const rules = readBaseline().map((entry) => entry.rule)
    expect(rules).toContain('unknown-token')
    expect(rules).toContain('bare-size')
    expect(rules).toContain('bare-color')
  })
})
