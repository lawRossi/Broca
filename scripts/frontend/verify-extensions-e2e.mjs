#!/usr/bin/env node
// Task 5.3 —— 外部扩展端到端门禁（`pnpm test:extensions:e2e`）。
//
// 为什么单独一个入口，而不是塞进 `verify-visual:web`：
// `verify:visual:web` 的 smoke 档承诺「便宜、确定、平台无关」（无像素基线）。
// 这条用例要求一个额外的构建产物 + 往被服务目录里装一个扩展，成本更高，语义也不同：
// 它证明的是 **G3（第三方扩展）**，不是视觉回归。所以独立成一条命令，在 `verify:all`
// 里**串行**追加，本地开发可以不跑（文档见 `docs/extensions-development.md`）。
//
// 只做一件事：把参数原样转给 Playwright（独立 config）。退出码直接透传，
// 这样 CI 看到的就是 Playwright 的失败码。
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

// `pnpm <script> -- --grep x` 会把分隔符本身传下来；Playwright 会把它当「选项结束」，
// 后面的 flag 就全被忽略了。
const passthrough = process.argv.slice(2).filter((arg) => arg !== '--')

const args = ['exec', 'playwright', 'test', '--config', 'scripts/visual/playwright.extensions.config.ts', ...passthrough]
console.log(`[verify-extensions-e2e] ${args.join(' ')}`)
const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' })
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
if (result.status !== 0) {
  console.error('[verify-extensions-e2e] FAILED — 外部扩展的发现/注入/失败隔离出现回退')
  process.exit(result.status ?? 1)
}
console.log('[verify-extensions-e2e] OK (external extension loaded, isolated and removable)')
