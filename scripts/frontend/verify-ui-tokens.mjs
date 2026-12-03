#!/usr/bin/env node
/**
 * Frontend style-source guard.
 *
 * Two families of assertions live here:
 *
 *  A. **Structure** (pre-existing, must never be weakened) — TS token names ↔ CSS
 *     declarations, the theme contract (`data-broca-theme` / `color-scheme` /
 *     no `!important` / `--vscode-*` mapping), generated-CSS drift, the
 *     `web-base.css` `[data-broca-ui]` gate, and the inline `style="--` ban.
 *  B. **Value resolution** (Phase 1 of the style-contract plan, D3):
 *     - rule A `unknown-token`   — every `var(--broca-*)` name must be a registered
 *                                  token (`--broca-local-*` is exempt: see D2).
 *     - rule B `fallback-drift`  — component/app styles must not carry
 *                                  `var(--broca-X, <fallback>)`. Declaration sites
 *                                  (`tokens.css`, `themes/*`) are exempt: they are
 *                                  *where* values are defined (D8).
 *     - rule C `scan surface`    — `.vue` `<style>` blocks + `.css`, across the same
 *                                  roots as before plus `packages/features/src`.
 *
 * Why rule B exists: `packages/ui/src/index.ts → tokens/index.ts → import
 * './tokens.css'` guarantees every host has the declarations loaded, so a fallback
 * is **dead code** whose only effect is to hide a misspelled token name behind a
 * plausible-looking colour/size.
 *
 * Baseline: `scripts/frontend/style-baseline.json` (shared with
 * `verify-style-contract.mjs`). Only violations *outside* the baseline fail the
 * gate, so historical residue never keeps CI red; `--update-baseline` rewrites this
 * script's own rule ids and leaves every other rule's entries untouched.
 *
 * Success output is a contract (`G4` depends on these two counters literally):
 *   [verify-ui-tokens] OK — unknown token references: 0, fallback drift: 0 (51 tokens, 3 themes)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'


/**
 * `--root <dir>` runs every assertion against a fixture tree. The guard self-tests
 * (`scripts/frontend/__tests__/verify-ui-tokens.test.mjs`) need destructive probes
 * (unknown token / fallback / theme-contract breach) that must never be applied to
 * this repo — see `.broca/AGENTS.md` on test/production isolation.
 */
const rootFlag = process.argv.indexOf('--root')
const root =
  rootFlag >= 0 && process.argv[rootFlag + 1]
    ? resolve(process.argv[rootFlag + 1])
    : fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => readFileSync(join(root, p), 'utf8')
const failures = []
const fail = (msg) => failures.push(msg)

/* ─────────────────────────── A. structure assertions ─────────────────────────── */

const tokensTs = read('packages/ui/src/tokens/tokens.ts')
const block = tokensTs.match(/export const TOKEN_NAMES = \[([\s\S]*?)\] as const/)
if (!block) fail('tokens.ts: TOKEN_NAMES array not found')
const tsNames = block ? [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
if (new Set(tsNames).size !== tsNames.length) fail('tokens.ts: duplicate token names')
const tokenSet = new Set(tsNames.map((name) => `--${name}`))

const tokensCss = read('packages/ui/src/tokens/tokens.css')
const declared = [...tokensCss.matchAll(/(?:^|\n)\s*(--broca-[\w-]+)\s*:/g)].map((m) => m[1].slice(2))
const declaredSet = new Set(declared)
for (const name of tsNames) {
  if (!declaredSet.has(name)) fail(`tokens.css missing declaration for --${name}`)
}
for (const name of declared) {
  if (!tsNames.includes(name)) fail(`tokens.css has undeclared TS token --${name} (add to tokens.ts)`)
}

const themeIds = ['light', 'dark', 'vscode-follow']
for (const id of themeIds) {
  const path = `packages/ui/src/themes/${id}.css`
  if (!existsSync(join(root, path))) {
    fail(`missing ${path}`)
    continue
  }
  const css = read(path)
  if (!css.includes(`data-broca-theme='${id}'`)) fail(`${path}: missing theme selector`)
  if (!/color-scheme:\s*(light|dark)\s*;/.test(css)) fail(`${path}: missing color-scheme declaration`)
  if (/!important/.test(css)) fail(`${path}: !important is forbidden`)
  for (const [, name] of css.matchAll(/(?:^|\n)\s*(--broca-[\w-]+)\s*:/g)) {
    if (!tsNames.includes(name.slice(2))) fail(`${path}: unknown token ${name}`)
  }
}
const vscodeCss = read('packages/ui/src/themes/vscode-follow.css')
if (!/var\(--vscode-[\w-]+/.test(vscodeCss)) fail('vscode-follow.css must map --vscode-* workbench variables')

try {
  execFileSync(
    process.execPath,
    [
      rootFlag >= 0 ? join(fileURLToPath(new URL('../../', import.meta.url)), 'scripts/frontend/gen-ui-theme-css.mjs') : join(root, 'scripts/frontend/gen-ui-theme-css.mjs'),
      '--check',
      ...(rootFlag >= 0 ? ['--root', root] : []),
    ],
    { cwd: root, stdio: 'pipe' },
  )
} catch (error) {
  fail(error.stdout?.toString()?.trim() || error.message)
}

const webIndex = read('broca-web/frontend/src/styles/index.css')
if (/color-scheme:\s*light\s*!important/.test(webIndex)) {
  fail('Web index.css still forces color-scheme: light !important')
}

// Review M-3: the Web base layer must not restyle non-shared UI before createUIPlugin
// marks the root. Every rule therefore needs the data-broca-ui gate.
// （这份样式是 Web-only：`broca-web/frontend/src/styles/web-base.css`，webview 不加载它。）
const baseCss = read('broca-web/frontend/src/styles/web-base.css').replace(/\/\*[\s\S]*?\*\//g, '')
for (const ruleBlock of baseCss.split('}')) {
  const brace = ruleBlock.indexOf('{')
  if (brace < 0) continue
  const selectors = ruleBlock.slice(0, brace).trim()
  if (!selectors) continue
  for (const selector of selectors.split(',')) {
    if (!selector.includes(':where([data-broca-ui])')) {
      fail(`web-base.css rule is not gated on [data-broca-ui]: ${selector.trim()}`)
    }
  }
}
// Touch sizing is token-driven (compact 32px on desktop, 44px for coarse pointers),
// so the guard matches the token reference that theme.test.ts also asserts.
if (!/:where\(\[data-broca-ui\]\)[\s\S]*min-height:\s*var\(--broca-touch-min/.test(baseCss)) {
  fail('web-base.css lost the gated touch target rule (min-height: var(--broca-touch-min))')
}

/* ────────────────────── shared file walker + CSS value scanner ────────────────────── */

const SCAN_ROOTS = [
  'packages/ui/src',
  'packages/features/src',
  'broca-web/frontend/src',
  'broca-vscode/src/webview/src',
  'extensions',
]
const SKIP_DIRS = new Set(['node_modules', 'dist'])

/** Every source file under `dir`, minus build output and workspace symlinks. */
const walk = (dir, out = []) => {
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP_DIRS.has(name)) continue
    const rel = `${dir}/${name}`
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out)
    else if (/\.(ts|tsx|vue|js|mjs|css|html)$/.test(name)) out.push(rel)
  }
  return out
}

const allFiles = SCAN_ROOTS.flatMap((scanRoot) => (existsSync(join(root, scanRoot)) ? walk(scanRoot) : []))

// Existing assertion: inline CSS-variable injection is forbidden (it bypasses themes).
for (const file of allFiles) {
  if (read(file).includes('style="--')) fail(`${file}: inline style CSS variable injection is forbidden`)
}

/**
 * Replace `/* … *\/` with spaces (newlines kept) so comment text can never be
 * mistaken for a declaration, while every index still maps to the same line.
 */
const maskComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))

/** `<style>` block contents of an SFC, with the offset of each block in the file. */
const styleBlocks = (source) => {
  const blocks = []
  const pattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
  let match
  while ((match = pattern.exec(source))) {
    blocks.push({ code: match[1], offset: match.index + match[0].indexOf('>') + 1 })
  }
  return blocks
}

const lineStarts = (text) => {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1)
  }
  return starts
}

const lineAt = (starts, index) => {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= index) low = mid
    else high = mid - 1
  }
  return low + 1
}

/**
 * Balanced-paren `var()` scanner — **no** regex fallback matching.
 *
 * A greedy regex would stop at the first `)` and silently truncate a fallback like
 * `var(--x, rgba(0, 0, 0, .4))` or `var(--x, calc(95vh - 200px))`, which is exactly
 * where a naive "delete the fallback" codemod corrupts the stylesheet.
 */
const findVarUsages = (css) => {
  const usages = []
  const pattern = /\bvar\(/g
  let match
  while ((match = pattern.exec(css))) {
    const open = match.index + match[0].length - 1
    let depth = 0
    let cursor = open
    for (; cursor < css.length; cursor += 1) {
      if (css[cursor] === '(') depth += 1
      else if (css[cursor] === ')') {
        depth -= 1
        if (depth === 0) break
      }
    }
    if (depth !== 0) {
      // Unbalanced: reporting beats guessing.
      usages.push({ index: match.index, name: '', hasFallback: false, text: 'var( (unbalanced)' })
      break
    }
    const inner = css.slice(open + 1, cursor)
    let nesting = 0
    let comma = -1
    for (let index = 0; index < inner.length; index += 1) {
      const char = inner[index]
      if (char === '(') nesting += 1
      else if (char === ')') nesting -= 1
      else if (char === ',' && nesting === 0) {
        comma = index
        break
      }
    }
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
    usages.push({
      index: match.index,
      name,
      hasFallback: comma !== -1,
      text: css.slice(match.index, cursor + 1),
    })
    pattern.lastIndex = cursor + 1
  }
  return usages
}

/* ─────────────────────── B. rule A / B / C violation collection ─────────────────────── */

/** Declaration sites define values, so they may legitimately carry literals (D8). */
const DECLARATION_SITES = new Set([
  'packages/ui/src/tokens/tokens.css',
  ...themeIds.map((id) => `packages/ui/src/themes/${id}.css`),
])

const LOCAL_VAR = /^--broca-local-[a-z0-9-]+$/
const violations = []
const addViolation = (file, line, rule, text) => violations.push({ file, line, rule, text })

for (const file of allFiles) {
  if (!/\.(vue|css)$/.test(file)) continue
  const source = read(file)
  const segments =
    file.endsWith('.vue')
      ? styleBlocks(source).map(({ code, offset }) => ({ code: maskComments(code), offset, starts: null, base: source }))
      : [{ code: maskComments(source), offset: 0, starts: null, base: source }]
  for (const segment of segments) {
    const starts = lineStarts(segment.base)
    for (const usage of findVarUsages(segment.code)) {
      const line = lineAt(starts, segment.offset + usage.index)
      const { name, hasFallback, text } = usage

      // rule A — the name must exist (D3). `--broca-local-*` only has to be well formed (D2).
      if (name.startsWith('--broca-local-')) {
        if (!LOCAL_VAR.test(name)) {
          addViolation(file, line, 'unknown-token', `${text} (bad local var name; expected --broca-local-<owner>-<name>)`)
        }
      } else if (name.startsWith('--broca-') && !tokenSet.has(name)) {
        addViolation(file, line, 'unknown-token', text)
      }

      // rule B — no dead fallbacks outside declaration sites.
      if (hasFallback && name.startsWith('--broca-') && !name.startsWith('--broca-local-')) {
        if (!DECLARATION_SITES.has(file)) addViolation(file, line, 'fallback-drift', text)
      }
    }
  }
}

/* ───────────────────────────── C. ratchet baseline ───────────────────────────── */

const BASELINE_PATH = 'scripts/frontend/style-baseline.json'
const OWN_RULES = new Set(['unknown-token', 'fallback-drift'])
/** Identity deliberately excludes `line`: a reformat must not resurface history. */
const key = (entry) => `${entry.file}\u0000${entry.rule}\u0000${entry.text}`

const readBaseline = () => {
  if (!existsSync(join(root, BASELINE_PATH))) return []
  try {
    const parsed = JSON.parse(read(BASELINE_PATH))
    return Array.isArray(parsed.entries) ? parsed.entries : []
  } catch (error) {
    fail(`${BASELINE_PATH}: unreadable (${error.message})`)
    return []
  }
}
const baselineEntries = readBaseline()

if (process.argv.includes('--update-baseline')) {
  const deduped = new Map()
  for (const entry of violations) if (!deduped.has(key(entry))) deduped.set(key(entry), entry)
  // Only rewrite this script's own rules; `verify-style-contract.mjs` owns the rest.
  const foreign = baselineEntries.filter((entry) => !OWN_RULES.has(entry.rule))
  const next = [...foreign, ...[...deduped.values()].map(({ file, line, rule, text }) => ({ file, line, rule, text }))]
  const sorted = next.sort((left, right) => key(left).localeCompare(key(right)))
  const baselineFile = join(root, BASELINE_PATH)
  mkdirSync(dirname(baselineFile), { recursive: true })
  writeFileSync(baselineFile, `${JSON.stringify({ version: 1, entries: sorted }, null, 2)}\n`, 'utf8')
  const unknownNow = violations.filter((entry) => entry.rule === 'unknown-token').length
  const fallbackNow = violations.filter((entry) => entry.rule === 'fallback-drift').length
  console.log(
    `[verify-ui-tokens] baseline updated: ${sorted.length} entries (unknown token references: ${unknownNow}, fallback drift: ${fallbackNow})`,
  )
  process.exit(failures.length ? 1 : 0)
}

const baselined = new Set(baselineEntries.map(key))
const active = violations.filter((entry) => !baselined.has(key(entry)))
const activeUnknown = active.filter((entry) => entry.rule === 'unknown-token')
const activeFallback = active.filter((entry) => entry.rule === 'fallback-drift')
const totalOf = (rule) => violations.filter((entry) => entry.rule === rule).length

if (failures.length || active.length) {
  const details = [...failures, ...active.map((entry) => `${entry.file}:${entry.line}  ${entry.rule}  ${entry.text}`)]
  console.error(`[verify-ui-tokens] FAILED (${details.length})`)
  for (const item of details) console.error(` - ${item}`)
  if (active.length) {
    console.error(
      `   unknown token references: ${activeUnknown.length}, fallback drift: ${activeFallback.length} ` +
        `(baseline holds ${baselineEntries.length} entries; total found unknown ${totalOf('unknown-token')} / fallback ${totalOf('fallback-drift')})`,
    )
  }
  if (activeFallback.length) {
    console.error(
      '   rule fallback-drift: component/app styles must not carry var(--broca-X, <fallback>) ' +
        '(组件样式禁止 fallback) — values are declared only in tokens.css / themes/*.',
    )
  }
  if (activeUnknown.length) {
    console.error(
      '   rule unknown-token: every var(--broca-*) name must exist in TOKEN_NAMES; ' +
        'private variables must use the --broca-local-<owner>-<name> prefix.',
    )
  }
  process.exit(1)
}

console.log(
  `[verify-ui-tokens] OK — unknown token references: ${activeUnknown.length}, ` +
    `fallback drift: ${activeFallback.length} (${tsNames.length} tokens, ${themeIds.length} themes)`,
)