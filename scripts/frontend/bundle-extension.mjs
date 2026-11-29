// Bundle the Extension Host entry so the .vsix needs no node_modules at runtime.
// The output path matches the existing tsc output (dist/extension/activation.js).
//
// Usage:
//   node scripts/frontend/bundle-extension.mjs           # one-shot bundle (build:extension)
//   node scripts/frontend/bundle-extension.mjs --watch   # incremental rebuild (dev:extension)
//
// Both modes share OPTIONS, so the dev artifact and the build artifact are the same
// file produced by the same options (esbuild output is byte-stable per options).
import { build, context } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

const OPTIONS = {
  absWorkingDir: ROOT,
  entryPoints: ['broca-vscode/src/extension/activation.ts'],
  outfile: 'broca-vscode/dist/extension/activation.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  logLevel: 'info',
}

const OUT_FILE = path.join(ROOT, OPTIONS.outfile)
const WATCH = process.argv.includes('--watch')

if (WATCH) {
  const ctx = await context(OPTIONS)
  await ctx.watch()
  console.log(`watching: ${OUT_FILE}`)

  let closing = false
  const shutdown = async (signal) => {
    if (closing) return
    closing = true
    console.log(`\n${signal} received, stopping esbuild watcher...`)
    await ctx.dispose()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
} else {
  await build(OPTIONS)
  console.log(`bundled: ${OUT_FILE}`)
}
