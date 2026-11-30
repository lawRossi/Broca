#!/usr/bin/env node
// Task 2.5 AC#3: inspect CSS inside the packaged .vsix, not the source tree.
// Fails on @tailwind directives, --tw-* custom properties or generated utility classes.
// `box-sizing: border-box` etc. are legal reset selectors (legal in any stylesheet; the
// Web-only reset lives in `broca-web/frontend/src/styles/web-base.css`, never in the webview).
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const vsixDir = path.join(ROOT, 'broca-vscode')
const vsix = process.env.BROCA_VSIX ?? fs.readdirSync(vsixDir).find((name) => name.endsWith('.vsix'))
if (!vsix) {
  console.error('[verify-webview-css] no .vsix found; run pnpm package:vsix first')
  process.exit(1)
}
const archive = path.isAbsolute(vsix) ? vsix : path.join(vsixDir, vsix)

const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
  .split('\n')
  .filter((name) => /^extension\/dist\/webview\/assets\/.*\.css$/.test(name))
if (entries.length === 0) {
  console.error('[verify-webview-css] no webview CSS entries in .vsix')
  process.exit(1)
}

// Derive generated-class names from tailwind.config.js scales (plus core utilities).
const config = fs.readFileSync(path.join(ROOT, 'broca-web/frontend/tailwind.config.js'), 'utf8')
const scales = {}
for (const key of ['colors', 'spacing', 'fontSize', 'borderRadius', 'boxShadow', 'opacity', 'screens']) {
  const match = config.match(new RegExp(`${key}\\s*:\\s*\\{([\\s\\S]*?)\\n\\s*\\},?\\n`, 'm'))
  if (match) scales[key] = [...match[1].matchAll(/^\s*['"]?([\w-]+)['"]?\s*:/gm)].map((item) => item[1])
}
const prefixes = {
  'text-': [...(scales.fontSize ?? []), ...(scales.colors ?? [])],
  'bg-': scales.colors ?? [],
  'border-': scales.colors ?? [],
  'p-': scales.spacing ?? [],
  'm-': scales.spacing ?? [],
  'gap-': scales.spacing ?? [],
  'rounded-': scales.borderRadius ?? [],
  'shadow-': scales.boxShadow ?? [],
  'opacity-': scales.opacity ?? [],
}
const core = ['flex', 'hidden', 'block', 'grid', 'inline-flex', 'absolute', 'relative', 'container']
const custom = [...config.matchAll(/'\.([a-z][\w-]+)'\s*:/g)].map((match) => match[1])
const utilities = new Set([...core, ...custom])
for (const [prefix, values] of Object.entries(prefixes)) {
  for (const value of values) utilities.add(`${prefix}${value}`)
}
const selectorPattern = new RegExp(
  `\\.(${[...utilities].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])[^{}]*\\{`,
  'g',
)

const failures = []
let checked = 0
for (const entry of entries) {
  const css = execFileSync('unzip', ['-p', archive, entry], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  checked += 1
  if (/@tailwind\b/.test(css)) failures.push(`${entry}: @tailwind directive survived build`)
  if (/--tw-[\w-]+\s*:/.test(css)) failures.push(`${entry}: --tw-* custom property found`)
  for (const match of css.matchAll(selectorPattern)) {
    const before = css.slice(Math.max(0, match.index - 200), match.index)
    const selector = match[0].split('{')[0]
    if (selector.includes('[data-v-')) continue // app-local scoped class with the same name
    if (before.slice(-120).includes('[data-v-') && before.trimEnd().endsWith(',')) continue
    failures.push(`${entry}: Tailwind utility selector ${selector.trim()}`)
  }
}

if (failures.length) {
  console.error(`[verify-webview-css] FAILED (${failures.length})`)
  for (const failure of failures.slice(0, 30)) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`[verify-webview-css] OK (${checked} CSS files in ${vsix}; ${utilities.size} utility names checked; reset selectors ignored)`)
