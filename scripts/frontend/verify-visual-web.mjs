#!/usr/bin/env node
// Task 2.4: real Playwright visual + axe comparison (replaces the 1.1 no-op slot).
// All CLI flags (notably --update-snapshots) are passed through to Playwright
// unchanged; CI runs the read-only comparison with downloaded baselines.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const snapshotsDir = join(root, 'scripts/visual/snapshots')
if (!process.argv.includes('--update-snapshots') && !existsSync(snapshotsDir)) {
  console.error(`Visual snapshots are missing: ${snapshotsDir}`)
  console.error('Run with --update-snapshots, or restore the visual-baselines artifact into scripts/visual/snapshots/.')
  process.exit(1)
}
const args = ['exec', 'playwright', 'test', '--config', 'scripts/visual/playwright.config.ts', ...process.argv.slice(2)]
const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' })
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
if (result.status !== 0) process.exit(result.status ?? 1)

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
