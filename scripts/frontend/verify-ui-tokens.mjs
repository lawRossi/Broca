#!/usr/bin/env node
// Task 2.1 guard: TS token names <-> CSS declarations, theme contracts, no inline CSS var injection.
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => readFileSync(join(root, p), 'utf8')
const failures = []
const fail = (msg) => failures.push(msg)

const tokensTs = read('packages/ui/src/tokens/tokens.ts')
const block = tokensTs.match(/export const TOKEN_NAMES = \[([\s\S]*?)\] as const/)
if (!block) fail('tokens.ts: TOKEN_NAMES array not found')
const tsNames = block ? [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
if (new Set(tsNames).size !== tsNames.length) fail('tokens.ts: duplicate token names')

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
    if (!tsNames.includes(name.slice(2))) fail(`${path}: unknown token --${name}`)
  }
}
const vscodeCss = read('packages/ui/src/themes/vscode-follow.css')
if (!/var\(--vscode-[\w-]+/.test(vscodeCss)) fail('vscode-follow.css must map --vscode-* workbench variables')

try {
  execFileSync(process.execPath, [join(root, 'scripts/frontend/gen-ui-theme-css.mjs'), '--check'], {
    cwd: root,
    stdio: 'pipe',
  })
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
for (const block of baseCss.split('}')) {
  const brace = block.indexOf('{')
  if (brace < 0) continue
  const selectors = block.slice(0, brace).trim()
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
  fail('web-base.css lost the gated touch target rule (min-height: var(--broca-touch-min, 44px))')
}

const scanRoots = ['packages/ui/src', 'broca-web/frontend/src', 'broca-vscode/src/webview/src', 'extensions']
const { readdirSync, statSync } = await import('node:fs')
const walk = (dir, out = []) => {
  for (const name of readdirSync(join(root, dir))) {
    // Task 3.1: 扩展包里有 node_modules（workspace 软链）和 dist（构建产物），
    // 不跳过就会走进软链、把产物里的 inline 变量也当成源码报错。
    if (name === 'node_modules' || name === 'dist') continue
    const rel = `${dir}/${name}`
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out)
    else if (/\.(ts|tsx|vue|js|mjs|css|html)$/.test(name)) out.push(rel)
  }
  return out
}
for (const scanRoot of scanRoots) {
  if (!existsSync(join(root, scanRoot))) continue
  for (const file of walk(scanRoot)) {
    const source = read(file)
    if (source.includes('style="--')) fail(`${file}: inline style CSS variable injection is forbidden`)
  }
}

if (failures.length) {
  console.error(`[verify-ui-tokens] FAILED (${failures.length})`)
  for (const item of failures) console.error(` - ${item}`)
  process.exit(1)
}
console.log(`[verify-ui-tokens] OK (${tsNames.length} tokens, ${themeIds.length} themes, inline-var scan clean)`)
