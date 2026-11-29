// App lint gate: both apps must lint with zero errors.
// (Phase 1–3 tracked a decreasing-only baseline; Phase 4.1 removed the last legacy
//  Element Plus call sites and that baseline file was retired, so the contract is
//  simply "0 error-level messages".)
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const apps = [
  { name: 'web', dir: path.join(ROOT, 'broca-web/frontend') },
  { name: 'vscode', dir: path.join(ROOT, 'broca-vscode') },
]
const eslintBin = path.join(ROOT, 'node_modules/.bin/eslint')
let failed = false
for (const app of apps) {
  let output = ''
  try {
    output = execFileSync(eslintBin, ['.', '--format', 'json'], {
      cwd: app.dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024,
    })
  } catch (error) {
    output = error.stdout || ''
  }
  let results
  try {
    results = JSON.parse(output.slice(0, output.lastIndexOf(']') + 1))
  } catch {
    console.error(`verify-lint-apps FAILED: ${app.name}: eslint output is not JSON`)
    process.exit(1)
  }
  const count = results.reduce((sum, file) => sum + file.messages.filter((m) => m.severity === 2).length, 0)
  if (count > 0) {
    console.error(`verify-lint-apps FAILED: ${app.name} has ${count} lint error(s)`)
    failed = true
  } else {
    console.log(`verify-lint-apps ${app.name}: 0 errors`)
  }
}
if (failed) process.exit(1)
