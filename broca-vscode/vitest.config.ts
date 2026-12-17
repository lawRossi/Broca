import { defineConfig } from 'vitest/config'
import rootConfig from '../vitest.config.ts'

/**
 * Package-local vitest config for developer ergonomics (`pnpm --filter broca-chat
 * test` / a bare `vitest` run from this directory, IDE test runners).
 *
 * `pnpm test:all` still uses the **root** `vitest.config.ts` (single entry for CI);
 * this file exists only so a standalone run doesn't fall back to vitest's default
 * Node environment and die with `document is not defined`. It reuses the root's
 * `vscode` project verbatim, so the jsdom environment, the virtual `vscode` stub
 * (`vscodeStubPlugin`) and the shared Vue alias are identical to the CI run —
 * no duplicated stub plugin to drift out of sync.
 */
const projects = (rootConfig as { test?: { projects?: Array<Record<string, unknown>> } }).test?.projects ?? []
const vscodeProject = projects.find(
  (project) => (project.test as { name?: string } | undefined)?.name === 'vscode',
)

if (!vscodeProject) {
  throw new Error('vitest.config.ts: 未在根配置里找到 `vscode` project（名字是否被改动？）')
}

const { test, plugins, resolve } = vscodeProject as {
  test: Record<string, unknown>
  plugins?: unknown[]
  resolve?: Record<string, unknown>
}

export default defineConfig({
  plugins: plugins as never,
  resolve: resolve as never,
  test: test as never,
})
