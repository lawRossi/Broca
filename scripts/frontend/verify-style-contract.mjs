#!/usr/bin/env node
/**
 * Frontend **style contract** gate (Phase 2 of the style-contract plan, D3/D4/D8).
 *
 * `verify-ui-tokens.mjs` guards *names* (`var(--broca-*)` must exist) and *dead
 * fallbacks*. This script guards the complementary half: **consumption sites must
 * not invent values**. A component that writes `padding: 8px` or `color: #abcdef`
 * is maintaining its own copy of the shape, which is exactly the coupling the plan
 * sets out to remove.
 *
 * Rules — all applied to consumption sites only:
 *
 *  - **R1 `bare-color`**   — `#rgb` / `#rrggbb` / `#rrggbbaa`, `rgb()`/`rgba()`/
 *                            `hsl()`/`hsla()` inside `color` / `background*` /
 *                            `border*` / `box-shadow` / `fill` / `stroke` /
 *                            `outline*` / `*-color`.
 *  - **R2 `bare-size`**    — a bare `<number>px|rem|em` in `font-size` / `padding*`
 *                            / `margin*` / `gap` / `row-gap` / `column-gap` /
 *                            `border-radius` / `*-border-radius` / `line-height`.
 *                            The **size component of the `font` shorthand** is held
 *                            to the same rule, and its family must be
 *                            `var(--broca-font-*)` (`bare-font-family`) — otherwise
 *                            the whole rule set is bypassable with one shorthand.
 *  - **R3 `inline-style`** — the same checks over `<template>` `style="…"` attributes.
 *                            (`style="--…"` stays forbidden by `verify-ui-tokens`.)
 *  - **R4 ratchet baseline** — `scripts/frontend/style-baseline.json`, shared with
 *                            `verify-ui-tokens.mjs`. Historical residue never keeps
 *                            CI red, and `--update-baseline` **refuses to grow**:
 *                            new violations are blocked; raising the ceiling needs an
 *                            explicit `--force` and is announced on stderr.
 *
 * White-listed (never violations): `var(--broca-*)`, `calc()`-derived values,
 * percentages, unitless `0`/`line-height` numbers, and the keywords
 * `transparent` / `currentColor` / `inherit` / `unset` / `initial` / `auto` / `none`.
 *
 * Declaration sites are excluded (D8): `packages/ui/src/tokens/` and
 * `packages/ui/src/themes/` are *where* values are defined, so literals there are the
 * point, not a smell.
 *
 * `--root <dir>` runs everything against a fixture tree; the guard self-tests
 * (`scripts/frontend/__tests__/verify-style-contract.test.mjs`) need destructive
 * probes that must never touch this repo — see `.broca/AGENTS.md`.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const rootFlag = process.argv.indexOf('--root')
const root =
  rootFlag >= 0 && process.argv[rootFlag + 1]
    ? resolve(process.argv[rootFlag + 1])
    : fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => readFileSync(join(root, p), 'utf8')

const UPDATE_BASELINE = process.argv.includes('--update-baseline')
const FORCE = process.argv.includes('--force')

const failures = []
const fail = (msg) => failures.push(msg)

/* ───────────────────────────── scan surface ───────────────────────────── */

/**
 * Same roots as `verify-ui-tokens.mjs` on purpose: one surface, one mental model.
 * `broca-web/frontend/e2e/visual/harness.html` is a synthetic fixture that lives
 * outside `broca-web/frontend/src`, so it is naturally out of scope.
 */
const SCAN_ROOTS = [
  'packages/ui/src',
  'packages/features/src',
  'broca-web/frontend/src',
  'broca-vscode/src/webview/src',
  'extensions',
]
const SKIP_DIRS = new Set(['node_modules', 'dist'])

/** Declaration sites define values — literals there are required, not forbidden (D8). */
const DECLARATION_SITE_PREFIXES = ['packages/ui/src/tokens/', 'packages/ui/src/themes/']

const isDeclarationSite = (file) => DECLARATION_SITE_PREFIXES.some((prefix) => file.startsWith(prefix))

const walk = (dir, out = []) => {
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP_DIRS.has(name)) continue
    const rel = `${dir}/${name}`
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out)
    else if (/\.(vue|css)$/.test(name)) out.push(rel)
  }
  return out
}

const allFiles = SCAN_ROOTS.flatMap((scanRoot) => (existsSync(join(root, scanRoot)) ? walk(scanRoot) : []))

/* ───────────────────────────── text helpers ───────────────────────────── */

/** Keep length identical so every index still maps to the same source offset. */
const maskComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))

const blockContents = (source, tag) => {
  const blocks = []
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi')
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
 * Blank out every balanced `<fn>( … )` call (helpers `var`, `calc`, `url`, …).
 * Balanced on purpose: `calc(var(--x) * 1.5)` and `rgba(0, 0, 0, .4)` both contain
 * nested parens, and a greedy regex would either truncate them or mis-slice the rest
 * of the declaration.
 */
const stripFunctions = (value, names) => {
  const pattern = new RegExp(`\\b(?:${names.join('|')})\\(`, 'g')
  let result = ''
  let cursor = 0
  let match
  while ((match = pattern.exec(value))) {
    const open = match.index + match[0].length - 1
    let depth = 0
    let end = open
    for (; end < value.length; end += 1) {
      if (value[end] === '(') depth += 1
      else if (value[end] === ')') {
        depth -= 1
        if (depth === 0) break
      }
    }
    if (depth !== 0) break
    result += `${value.slice(cursor, match.index)} `
    cursor = end + 1
    pattern.lastIndex = cursor
  }
  return result + value.slice(cursor)
}

/** Split on top-level whitespace (paren-aware), so `calc(a b)` stays one part. */
const splitTopLevel = (value) => {
  const parts = []
  let buffer = ''
  let depth = 0
  for (const char of value) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (depth === 0 && /\s/.test(char)) {
      if (buffer) parts.push(buffer)
      buffer = ''
      continue
    }
    buffer += char
  }
  if (buffer) parts.push(buffer)
  return parts
}

/* ───────────────────────────── rule definitions ───────────────────────────── */

const CSS_WIDE_KEYWORDS = new Set(['inherit', 'unset', 'initial', 'revert', 'revert-layer'])

const COLOR_PROP = /^(?:color|fill|stroke|box-shadow|background(?:-.+)?|border(?:-.+)?|outline(?:-.+)?|text-decoration-color|caret-color|accent-color|column-rule(?:-.+)?)$/
const SIZE_PROP =
  /^(?:font-size|padding|padding-(?:top|right|bottom|left|block|inline|block-start|block-end|inline-start|inline-end)|margin|margin-(?:top|right|bottom|left|block|inline|block-start|block-end|inline-start|inline-end)|gap|row-gap|column-gap|border-radius|border-(?:top|bottom|start|end)-(?:start|end|left|right)-radius|line-height)$/

const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/
const FUNCTION_COLOR = /\b(?:rgba?|hsla?)\s*\(/i
const BARE_SIZE = /(?:^|[^\w.-])\d+(?:\.\d+)?(?:px|rem|em)\b/i
const BARE_SIZE_ANYWHERE = /\d+(?:\.\d+)?(?:px|rem|em)\b/i

/** Value with every `var()`/`calc()`/`url()` call blanked out — what a human would call "hard-coded". */
const literalPart = (value) => stripFunctions(value, ['var', 'calc', 'url', 'clamp', 'min', 'max'])

const hasBareColor = (value) => {
  const literal = literalPart(value)
  if (CSS_WIDE_KEYWORDS.has(literal.trim().toLowerCase())) return false
  return HEX_COLOR.test(literal) || FUNCTION_COLOR.test(literal)
}

const hasBareSize = (value) => {
  const literal = literalPart(value)
  if (CSS_WIDE_KEYWORDS.has(literal.trim().toLowerCase())) return false
  return BARE_SIZE.test(literal)
}

/**
 * `font: [<weight>] <size>[/<line-height>] <family>`.
 * `/` is attached to its neighbours first because both `12px/1.4` and `12px / 1.4`
 * are valid CSS and only the attached form makes the size part discoverable.
 *
 * The size component is identified by *shape* rather than by position, because
 * `font: var(--broca-font-medium) var(--broca-text-sm)/1.4 var(--broca-font-sans)`
 * has a weight alias in front of it — "first `var()`" would misread the weight as
 * the size and then report the real size as a bare font family.
 */
const FONT_SIZE_PART = /^(?:\d+(?:\.\d+)?(?:px|rem|em|%)|var\(--broca-text[\w-]*\)|calc\()/i

const checkFontShorthand = (value) => {
  const normalized = value.replace(/\s*\/\s*/g, '/')
  const parts = splitTopLevel(normalized)
  if (!parts.length) return []
  if (parts.length === 1 && CSS_WIDE_KEYWORDS.has(parts[0].toLowerCase())) return []

  const sizeIndex = parts.findIndex((part) => FONT_SIZE_PART.test(part.split('/')[0]))
  if (sizeIndex === -1) return []

  const problems = []
  const [size] = parts[sizeIndex].split('/')
  if (BARE_SIZE_ANYWHERE.test(size) && !/\(/.test(size)) problems.push(['bare-size', `font: ${value.trim()}`])

  const family = parts.slice(sizeIndex + 1).join(' ')
  if (family && !/^var\(--broca-font-/.test(family)) problems.push(['bare-font-family', `font: ${value.trim()}`])
  return problems
}

/* ───────────────────────────── violation collection ───────────────────────────── */

const DECLARATION = /([a-zA-Z][a-zA-Z-]*)\s*:\s*([^;{}]*)/g
const violations = []
const addViolation = (file, line, rule, text) => violations.push({ file, line, rule, text })
/** One physical declaration may span lines (multi-shadow `box-shadow`); keep entries single-line. */
const normalizeText = (text) => text.trim().replace(/\s+/g, ' ')

/** Apply R1/R2 to one `prop: value` pair. `emit(text)` decides the reported payload. */
const inspectDeclaration = (prop, value, emit) => {
  const lower = prop.toLowerCase()
  if (COLOR_PROP.test(lower) && hasBareColor(value)) emit('bare-color', `${lower}: ${value}`)
  if (SIZE_PROP.test(lower) && hasBareSize(value)) emit('bare-size', `${lower}: ${value}`)
  if (lower === 'font') {
    for (const [rule, text] of checkFontShorthand(value)) emit(rule, text)
  }
}

/**
 * R5 `hover-without-media` — 每条 `:hover` 规则都必须待在 `@media (hover: hover)` 里。
 *
 * 触摸设备**没有** hover：iOS Safari / Android Chrome 会把最后一次 tap 当成"悬停"，
 * `:hover` 规则一直生效，直到用户点别的地方 —— 按钮点一次就永远停在按下/高亮态
 * （回归：移动端 chat 页按钮/图标点击后一直 hover）。JS 那一半（组件里的 `hovered`
 * 状态）由 `@broca/ui` 的 `isRealHover()` 收口，CSS 这一半必须靠媒体查询。
 *
 * 白名单：`::-webkit-scrollbar-*:hover`（滚动条滑块，不是页面上可点元素）。
 */
const HOVER_MEDIA = /^@media[^{]*\(\s*hover\s*:\s*hover\s*\)/i

const isHoverMedia = (header) => HOVER_MEDIA.test(header.trim())

/** 选择器列表里 `:hover` 全部挂在滚动条伪元素上 → 不算交互态 hover。 */
const isScrollbarHover = (selector) => {
  const parts = selector
    .replace(/\s+/g, ' ')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.includes(':hover'))
  return parts.length > 0 && parts.every((part) => part.includes('::-webkit-scrollbar'))
}

const scanHoverGuards = (code, lineOf, file) => {
  const ancestors = []
  let headerStart = 0
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index]
    if (char === '{') {
      const header = code.slice(headerStart, index)
      if (header.includes(':hover') && !ancestors.some(isHoverMedia) && !isScrollbarHover(header)) {
        const lead = header.search(/\S/)
        addViolation(file, lineOf(headerStart + Math.max(lead, 0)), 'hover-without-media', normalizeText(header))
      }
      ancestors.push(header)
      headerStart = index + 1
    } else if (char === '}') {
      ancestors.pop()
      headerStart = index + 1
    } else if (char === ';' && ancestors.length === 0) {
      // `@import …;` / `@tailwind …;` —— 没有块体的 at 规则
      headerStart = index + 1
    }
  }
}

const scanCss = (code, lineOf, file) => {
  for (const match of code.matchAll(DECLARATION)) {
    const prop = match[1]
    const value = match[2]
    // `--broca-local-*` and other custom properties define values locally; not our surface.
    if (prop.startsWith('-')) continue
    const line = lineOf(match.index)
    inspectDeclaration(prop, normalizeText(value), (rule, text) => addViolation(file, line, rule, text))
  }
}

const INLINE_STYLE = /\bstyle\s*=\s*(["'])([^"']*)\1/g

const scanInlineStyles = (templateCode, lineOf, file) => {
  for (const match of templateCode.matchAll(INLINE_STYLE)) {
    const value = match[2]
    // `style="--…"` is a different (already forbidden) hazard, owned by verify-ui-tokens.
    if (value.trim().startsWith('--')) continue
    const line = lineOf(match.index)
    for (const declaration of value.matchAll(DECLARATION)) {
      const prop = declaration[1]
      const declValue = declaration[2]
      if (prop.startsWith('-')) continue
      inspectDeclaration(prop, normalizeText(declValue), (rule, text) =>
        addViolation(file, line, 'inline-style', `style="${text}" (${rule})`),
      )
    }
  }
}

for (const file of allFiles) {
  if (isDeclarationSite(file)) continue
  const source = read(file)
  const starts = lineStarts(source)
  if (file.endsWith('.vue')) {
    for (const { code, offset } of blockContents(source, 'style')) {
      const masked = maskComments(code)
      scanCss(masked, (index) => lineAt(starts, offset + index), file)
      scanHoverGuards(masked, (index) => lineAt(starts, offset + index), file)
    }
    for (const { code, offset } of blockContents(source, 'template')) {
      scanInlineStyles(maskComments(code), (index) => lineAt(starts, offset + index), file)
    }
  } else {
    const masked = maskComments(source)
    scanCss(masked, (index) => lineAt(starts, index), file)
    scanHoverGuards(masked, (index) => lineAt(starts, index), file)
  }
}

/* ───────────────────────────── R4 ratchet baseline ───────────────────────────── */

const BASELINE_PATH = 'scripts/frontend/style-baseline.json'
const OWN_RULES = new Set(['bare-color', 'bare-size', 'bare-font-family', 'inline-style', 'hover-without-media'])
/** Identity excludes `line` on purpose: reformatting must not resurface history. */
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
const countOf = (entries, rule) => entries.filter((entry) => entry.rule === rule).length

const summarize = (entries) =>
  `bare color literals: ${countOf(entries, 'bare-color')}, ` +
  `bare size literals: ${countOf(entries, 'bare-size')}, ` +
  `bare font families: ${countOf(entries, 'bare-font-family')}, ` +
  `inline styles: ${countOf(entries, 'inline-style')}, ` +
  `unguarded :hover rules: ${countOf(entries, 'hover-without-media')}`

if (UPDATE_BASELINE) {
  const deduped = new Map()
  for (const entry of violations) if (!deduped.has(key(entry))) deduped.set(key(entry), entry)
  const own = [...deduped.values()]
  // Entries owned by `verify-ui-tokens.mjs` must survive untouched — one shared file.
  const foreign = baselineEntries.filter((entry) => !OWN_RULES.has(entry.rule))
  const previousOwn = baselineEntries.filter((entry) => OWN_RULES.has(entry.rule))
  // The baseline file is *shared*, so "file missing" is not a usable bootstrap signal
  // (Phase 1 legitimately creates it holding only `verify-ui-tokens` entries). What
  // distinguishes bootstrap is that this gate has never recorded anything yet.
  const bootstrap = previousOwn.length === 0

  if (own.length > previousOwn.length && !FORCE && !bootstrap) {
    const known = new Set(previousOwn.map(key))
    const added = [...deduped.keys()].filter((entryKey) => !known.has(entryKey))
    console.error(
      `[verify-style-contract] refusing to grow the baseline: ${previousOwn.length} → ${own.length} ` +
        `(+${added.length}). Pass --force to record the new violations.`,
    )
    for (const entryKey of added) console.error(` - + ${entryKey.split('\u0000').join('  ')}`)
    process.exit(1)
  }
  if (bootstrap && own.length) {
    console.log(`[verify-style-contract] initial adoption: recorded ${own.length} pre-existing violations (${summarize(own)})`)
  }
  if (own.length > previousOwn.length && FORCE) {
    console.error(
      `[verify-style-contract] WARNING — baseline grown with --force: ${previousOwn.length} → ${own.length}. ` +
        'This is debt, not a fix.',
    )
  }

  const next = [...foreign, ...own.map(({ file, line, rule, text }) => ({ file, line, rule, text }))]
  const sorted = next.sort((left, right) => key(left).localeCompare(key(right)))
  const baselineFile = join(root, BASELINE_PATH)
  mkdirSync(dirname(baselineFile), { recursive: true })
  writeFileSync(baselineFile, `${JSON.stringify({ version: 1, entries: sorted }, null, 2)}\n`, 'utf8')
  console.log(
    `[verify-style-contract] baseline updated: ${sorted.length} entries total (${own.length} owned by this gate — ${summarize(own)})`,
  )
  process.exit(failures.length ? 1 : 0)
}

const baselined = new Set(baselineEntries.map(key))
const active = violations.filter((entry) => !baselined.has(key(entry)))

if (failures.length || active.length) {
  const details = [...failures, ...active.map((entry) => `${entry.file}:${entry.line}  ${entry.rule}  ${entry.text}`)]
  console.error(`[verify-style-contract] FAILED (${details.length})`)
  for (const item of details) console.error(` - ${item}`)
  if (active.length) {
    console.error(
      `   ${summarize(active)} (baseline holds ${baselineEntries.length} shared entries; ` +
        `total found ${violations.length} violations)`,
    )
    console.error(
      '   Consumption sites must express shape through tokens: use var(--broca-*) from packages/ui/src/tokens, ' +
        '@broca/ui primitives for panels/dialogs, and --broca-local-<owner>-<name> for private variables. ' +
        'Values are declared only in tokens.css / themes/* (D8).',
    )
  }
  process.exit(1)
}

console.log(
  `[verify-style-contract] OK — ${summarize(active)} (${allFiles.length - allFiles.filter(isDeclarationSite).length} files scanned, ` +
    `baseline holds ${baselineEntries.length} shared entries)`,
)
