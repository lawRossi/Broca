#!/usr/bin/env node
// Task 2.4: real Playwright visual + axe comparison (replaces the 1.1 no-op slot).
//
// Two tiers, one entry point (R4 layering):
//
//   --tier smoke    (default) **blocking** gate. Real-page smoke + axe + token
//                   assertions. No pixel baselines are involved, so it is cheap,
//                   deterministic and platform independent: safe to require on
//                   every `pnpm verify:all`.
//   --tier matrix   **on demand**. Harness screenshot matrix (75) + VS Code proxy
//                   screenshots (15). Needs a baseline set -- see below.
//   --tier all      Both tiers (the pre-split behaviour of this script).
//
// Baselines are not versioned: `scripts/visual/snapshots/` is gitignored, because
// PNGs depend on OS fonts and the Chromium build. CI regenerates a full Linux set
// from the base ref (`--tier matrix --update-snapshots`) and the verify job
// compares HEAD against it, which keeps the pixel gate differential and immune to
// cross-platform noise. A local darwin set is scratch state; refresh it with
// `--tier matrix --update-snapshots` after any *intentional* visual change, and
// never treat "local baseline matches" as proof that the rendering is correct.
//
// All other CLI flags (notably `--update-snapshots`) are passed through to
// Playwright unchanged.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const TIERS = ['smoke', 'matrix', 'all']
const SMOKE_TITLE_PREFIX = 'smoke:'

const root = fileURLToPath(new URL('../../', import.meta.url))
const snapshotsDir = join(root, 'scripts/visual/snapshots')

/** Split `--tier` out of argv; everything else belongs to Playwright. */
const argv = process.argv.slice(2)
const passthrough = []
let tier = 'smoke'
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--tier') {
    tier = argv[index + 1] ?? ''
    index += 1
    continue
  }
  if (arg.startsWith('--tier=')) {
    tier = arg.slice('--tier='.length)
    continue
  }
  // `pnpm <script> -- <args>` forwards the separator itself; Playwright would read
  // it as "end of options" and silently ignore every flag after it.
  if (arg === '--') continue
  passthrough.push(arg)
}
if (!TIERS.includes(tier)) {
  console.error(`[verify-visual-web] unknown --tier "${tier}" (expected one of: ${TIERS.join(' | ')})`)
  process.exit(1)
}

const updating = passthrough.some((arg) => arg === '--update-snapshots' || arg.startsWith('--update-snapshots='))
const needsBaselines = tier !== 'smoke'
if (needsBaselines && !updating && !existsSync(snapshotsDir)) {
  console.error(`Visual snapshots are missing: ${snapshotsDir}`)
  console.error('Run with --tier matrix --update-snapshots, or restore the visual-baselines artifact into scripts/visual/snapshots/.')
  console.error('The blocking tier (`--tier smoke`) needs no baselines: pnpm verify:visual:web')
  process.exit(1)
}

/** `smoke.spec.ts` is behavioural; the screenshot specs are the matrix tier. */
const tierArgs =
  tier === 'smoke'
    ? ['--grep', SMOKE_TITLE_PREFIX]
    : tier === 'matrix'
      ? ['--grep-invert', SMOKE_TITLE_PREFIX]
      : []

const args = ['exec', 'playwright', 'test', '--config', 'scripts/visual/playwright.config.ts', ...tierArgs, ...passthrough]
console.log(`[verify-visual-web] tier=${tier}${tierArgs.length ? ` (${tierArgs.join(' ')})` : ''}`)
const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' })
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
if (result.status !== 0) process.exit(result.status ?? 1)

if (!needsBaselines) {
  console.log(`[verify-visual-web] OK (tier=smoke, no pixel comparison)`)
  process.exit(0)
}

// Review M-1: the capture matrix claims a different screenshot per state.
// Identical PNGs mean a state silently renders the same content; fail the gate.
const byHash = new Map()
for (const name of readdirSync(snapshotsDir).filter((item) => item.endsWith('.png'))) {
  const hash = createHash('sha256').update(readFileSync(join(snapshotsDir, name))).digest('hex')
  byHash.set(hash, [...(byHash.get(hash) ?? []), name])
}
const duplicates = [...byHash.values()].filter((names) => names.length > 1)
if (duplicates.length) {
  console.error('[verify-visual-web] duplicate snapshots (matrix states are not visually distinct):')
  for (const names of duplicates) console.error(`  - ${names.join(' == ')}`)
  process.exit(1)
}
console.log(`[verify-visual-web] OK (${byHash.size} distinct baselines)`)
