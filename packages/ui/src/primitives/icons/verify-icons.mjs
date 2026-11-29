#!/usr/bin/env node
/**
 * Coverage checker for the shared SVG icon set.
 *
 * - ICON_NAMES in ./names.ts is the single source of truth (parsed here).
 * - Icon names actually used are extracted from the web and VS Code app
 *   .vue/.ts sources: named imports from @element-plus/icons-vue and static
 *   `name` attributes on migrated <UiIcon> usages.
 * - Exits non-zero when either missing or extra names are found.
 *
 * Run: node packages/ui/src/primitives/icons/verify-icons.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', '.vite', 'coverage'])
const SOURCE_EXTENSIONS = /\.(?:vue|ts)$/
const IDENTIFIER = '[A-Za-z_$][\\w$]*'
const ICON_MODULE = '@element-plus/icons-vue'

export const ICON_NAMES_PATH = join(HERE, 'names.ts')
export const WORKSPACE_ROOT = resolve(HERE, '../../../../..')
export const APP_SOURCE_DIRS = ['broca-web/frontend/src', 'broca-vscode/src']

/** Read the declared names from the TS array literal; never duplicate the list here. */
export function readIconNames(sourcePath = ICON_NAMES_PATH) {
  const source = readFileSync(sourcePath, 'utf8')
  const declaration = source.match(/export\s+const\s+ICON_NAMES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/)
  if (!declaration) {
    throw new Error(`Could not find the ICON_NAMES array in ${sourcePath}`)
  }
  const names = [...declaration[1].matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1])
  if (names.length === 0 || new Set(names).size !== names.length) {
    throw new Error(`ICON_NAMES in ${sourcePath} is empty or contains duplicates`)
  }
  return names
}

/** Recursive, deterministic listing of all .vue/.ts files under an app source root. */
export function collectSourceFiles(root = WORKSPACE_ROOT) {
  const files = []
  const visit = (directory) => {
    if (!existsSync(directory)) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(path)
      } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
        files.push(path)
      }
    }
  }
  for (const relative of APP_SOURCE_DIRS) visit(join(root, relative))
  return files.sort()
}

/** Extract the semantic icon names referenced by both apps. */
export function collectUsedIconNames(root = WORKSPACE_ROOT) {
  const used = new Set()
  const importPattern = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
  const uiIconPattern = new RegExp(
    `<UiIcon\\b[^>]*?\\bname\\s*=\\s*(?:"(${IDENTIFIER})"|'(${IDENTIFIER})'|:"'(${IDENTIFIER})'")`,
    'g',
  )

  for (const file of collectSourceFiles(root)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(importPattern)) {
      if (match[2] !== ICON_MODULE) continue
      for (const specifier of match[1].split(',')) {
        const name = specifier
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]
          .trim()
        if (new RegExp(`^${IDENTIFIER}$`).test(name)) used.add(name)
      }
    }
    for (const match of source.matchAll(uiIconPattern)) {
      used.add(match[1] ?? match[2] ?? match[3])
    }
  }
  return [...used].sort()
}

export function compareIconNames(used, declared) {
  const declaredSet = new Set(declared)
  const usedSet = new Set(used)
  return {
    missing: [...declaredSet].filter((name) => !usedSet.has(name)).sort(),
    extra: [...used].filter((name) => !declaredSet.has(name)).sort(),
  }
}

export function verifyIconCoverage(root = WORKSPACE_ROOT) {
  const declared = readIconNames()
  const used = collectUsedIconNames(root)
  return { declared, used, ...compareIconNames(used, declared) }
}

function main() {
  const { declared, used, missing, extra } = verifyIconCoverage(resolve(process.argv[2] ?? WORKSPACE_ROOT))
  console.log(`declared=${declared.length} used=${used.length} missing=${missing.length} extra=${extra.length}`)
  if (missing.length) console.log(`missing: ${missing.join(', ')}`)
  if (extra.length) console.log(`extra: ${extra.join(', ')}`)
  if (missing.length || extra.length) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === join(HERE, 'verify-icons.mjs')) {
  main()
}
