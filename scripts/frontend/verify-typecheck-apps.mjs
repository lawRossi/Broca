// App typecheck gate: both apps must compile with zero errors.
// (Phase 1–3 tracked a decreasing-only baseline; Phase 4.1 removed the last legacy
//  code and the baseline file was retired, so the contract is simply "0 errors".)
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const checks = [
  {
    name: 'Web (vue-tsc)',
    argv: ['--filter', 'frontend', 'exec', 'vue-tsc', '--noEmit', '-p', 'tsconfig.app.json'],
    command: 'pnpm --filter frontend exec vue-tsc --noEmit -p tsconfig.app.json',
  },
  {
    /**
     * `vue-tsc`（不是裸 `tsc`）：webview 的代码主体在 `.vue` 里，纯 `tsc` 只看得见
     * `.ts` —— 模板与 `<script setup>` 的类型错误会整个漏掉（`App.vue` 就曾藏着两条
     * `screen: string` → `WebviewScreen` 的错误，而两处门禁都报 0 error）。
     * `tsconfig.webview.json` 必须同时 include `*.vue`（有对应的 guard 自测）。
     */
    name: 'VS Code webview (vue-tsc)',
    argv: ['--filter', 'broca-chat', 'exec', 'vue-tsc', '--noEmit', '-p', 'tsconfig.webview.json'],
    command: 'pnpm --filter broca-chat exec vue-tsc --noEmit -p tsconfig.webview.json',
  },
]

const failures = []
for (const check of checks) {
  const result = spawnSync('pnpm', check.argv, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const count = (output.match(/error TS\d+:/g) ?? []).length
  console.log(`${check.name}: ${count} error(s)`)
  console.log(`  command: ${check.command}`)
  if (count > 0) failures.push(`${check.name}: ${count} type error(s)`)
}

if (failures.length) {
  console.error('verify:typecheck:apps FAILED')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('verify:typecheck:apps OK (0 errors in both apps)')
