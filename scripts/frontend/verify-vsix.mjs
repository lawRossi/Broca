#!/usr/bin/env node
// Post-package self-check for `broca-vscode` (runs at the tail of `pnpm package:vsix`).
//
// Why this exists: a broken .vsix fails *silently* on the user's side. VS Code has no error
// to show when the archive simply lacks the declared `main` — you click install, get neither
// a success toast nor an error, and nothing changes on disk (this actually happened:
// 2026-12-02, the installed build stayed a day old and no install entry ever reached VS
// Code's extension service). Cheap structural assertions turn that into a red script in the
// terminal that produced the package.
//
// What is checked, and what each check protects against:
//   1. required entries          — vsce ships whatever .vscodeignore left behind
//   2. `main` target inside zip  — VS Code cannot load the extension at all
//   3. contributes file refs     — activity-bar icon missing = no icon to click
//   4. webview html -> assets    — missing chunk = blank panel, no error anywhere
//   5. no src/node_modules/vsix  — self-embedded vsix grows each run; src ships sources
//   6. packaged bundle == dist   — packaging a stale `dist/` is invisible otherwise
//
// Overrides (used by the guard tests, never in real runs):
//   BROCA_VSIX=/abs/path.vsix   which archive to inspect (default: newest in broca-vscode/)
//   BROCA_BUNDLE=/abs/path.js   file check 6 compares against (default: broca-vscode/dist/...)
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const VSCODE_DIR = path.join(ROOT, 'broca-vscode')
const BUNDLE = 'dist/extension/activation.js'
const failures = []

function die(message) {
  console.error(`[verify-vsix] ${message}`)
  process.exit(1)
}

/** `unzip` is the only zip reader the repo already relies on (see verify-webview-css.mjs). */
function listEntries(archive) {
  return execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => name && !name.endsWith('/'))
}

function readEntry(archive, entry) {
  return execFileSync('unzip', ['-p', archive, entry], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function resolveArchive() {
  if (process.env.BROCA_VSIX) {
    const explicit = path.resolve(process.env.BROCA_VSIX)
    if (!fs.existsSync(explicit)) die(`BROCA_VSIX points at a missing file: ${explicit}`)
    return explicit
  }
  const candidates = fs.existsSync(VSCODE_DIR)
    ? fs
        .readdirSync(VSCODE_DIR)
        .filter((name) => name.endsWith('.vsix'))
        .map((name) => path.join(VSCODE_DIR, name))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    : []
  if (candidates.length === 0) die('no .vsix found in broca-vscode/; run pnpm package:vsix first')
  return candidates[0]
}

const archive = resolveArchive()
const entries = listEntries(archive)
const entrySet = new Set(entries)
const inside = (relative) => `extension/${relative.replace(/^\.?\//, '')}`

// 1. What VS Code needs just to *recognise* the package.
for (const required of ['extension.vsixmanifest', '[Content_Types].xml', 'extension/package.json']) {
  if (!entrySet.has(required)) failures.push(`missing required entry: ${required}`)
}

const manifest = entrySet.has('extension/package.json')
  ? JSON.parse(readEntry(archive, 'extension/package.json'))
  : null

const fileRefs = []
if (manifest) {
  // 2. `main` is what the extension host `require()`s; a wrong path is a dead extension.
  if (typeof manifest.main !== 'string' || manifest.main.length === 0) {
    failures.push('package.json declares no `main`')
  } else if (!entrySet.has(inside(manifest.main))) {
    failures.push(`package.json main points at ${manifest.main}, but ${inside(manifest.main)} is not in the .vsix`)
  }
  if (typeof manifest.engines?.vscode !== 'string') failures.push('package.json declares no `engines.vscode`')
  if (typeof manifest.publisher !== 'string' || typeof manifest.name !== 'string') {
    failures.push('package.json must declare both `publisher` and `name` (the install dir is derived from them)')
  }

  // 3. Contribution icon paths are read from the archive verbatim; `$(codicon)` values and
  //    URLs are not files.
  const collectRef = (value, where) => {
    if (typeof value !== 'string') return
    if (value.startsWith('$(') || /^(https?|data):/.test(value)) return
    fileRefs.push({ value, where })
  }
  for (const container of manifest.contributes?.viewsContainers?.activitybar ?? []) {
    collectRef(container.icon, 'viewsContainers.activitybar')
  }
  for (const command of manifest.contributes?.commands ?? []) collectRef(command.icon, `command ${command.command}`)
  collectRef(manifest.icon, 'package.json icon')
  for (const { value, where } of fileRefs) {
    if (!entrySet.has(inside(value))) failures.push(`${where} references ${value}, which is not in the .vsix`)
  }
}

// 4. Each webview html must have every local asset it references: a missing chunk renders an
//    empty panel, and nothing anywhere reports it.
const htmls = entries.filter((name) => /^extension\/dist\/webview\/[^/]+\.html$/.test(name))
if (htmls.length === 0) failures.push('no extension/dist/webview/*.html in the .vsix')
for (const html of htmls) {
  const dir = path.posix.dirname(html)
  for (const [, ref] of readEntry(archive, html).matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^(https?|data):/.test(ref) || ref.startsWith('#')) continue
    const target = path.posix.normalize(path.posix.join(dir, ref))
    if (!entrySet.has(target)) failures.push(`${html} references ${ref}, but ${target} is not in the .vsix`)
  }
}

// 5. Contents that must never ship. The self-embedded .vsix is the insidious one: every
//    package is bigger than the last and nothing looks wrong.
for (const forbidden of [
  { label: 'node_modules', test: (name) => name.includes('node_modules/') },
  { label: 'sources (extension/src/**)', test: (name) => name.startsWith('extension/src/') },
  { label: 'a nested .vsix', test: (name) => name.endsWith('.vsix') },
  { label: 'lockfiles', test: (name) => /\/(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/.test(name) },
]) {
  const hits = entries.filter(forbidden.test)
  if (hits.length > 0) failures.push(`.vsix contains ${forbidden.label}: ${hits.slice(0, 3).join(', ')}`)
}

// 6. `vsce package` runs `vscode:prepublish` (which rebuilds) — but if that build was skipped
//    or served a warm cache, the archive ships yesterday's code and nobody notices: the
//    extension keeps working, just not the new behaviour.
const diskBundle = process.env.BROCA_BUNDLE ? path.resolve(process.env.BROCA_BUNDLE) : path.join(VSCODE_DIR, BUNDLE)
if (entrySet.has(inside(BUNDLE))) {
  if (!fs.existsSync(diskBundle)) {
    failures.push(`cannot verify bundle freshness: ${diskBundle} does not exist`)
  } else {
    const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')
    const packaged = sha(execFileSync('unzip', ['-p', archive, inside(BUNDLE)], { maxBuffer: 64 * 1024 * 1024 }))
    const onDisk = sha(fs.readFileSync(diskBundle))
    if (packaged !== onDisk) {
      failures.push(
        `packaged ${BUNDLE} (${packaged.slice(0, 12)}) differs from the one on disk (${onDisk.slice(0, 12)}); run pnpm build`,
      )
    }
  }
}

if (failures.length > 0) {
  console.error(`[verify-vsix] FAILED — ${path.basename(archive)} cannot be installed safely:`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
const size = (fs.statSync(archive).size / 1024 / 1024).toFixed(1)
console.log(
  `[verify-vsix] OK — ${path.basename(archive)} (${size} MB, ${entries.length} files): ` +
    `main + ${fileRefs.length} contribution icon(s) + ${htmls.length} webview entry html + bundle freshness`,
)
