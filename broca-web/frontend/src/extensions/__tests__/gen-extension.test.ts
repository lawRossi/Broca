/**
 * Task 5.3 — 扩展脚手架 `scripts/frontend/gen-extension.mjs`。
 *
 * 脚手架最容易错的地方不是「生成了什么」，而是三件**静默**的事：
 * 1. 后端占位放错目录（`src/backend/`）：在生产部署被 rsync `--exclude 'src'` 排掉后
 *    后端路由全 404，而 dev/pytest 全绿 —— 所以这里显式断言它在 `backend/extension.py`。
 * 2. `extension.json` 过不了宿主的校验：宿主按 `parseExtensionManifest` 解析，
 *    这里就用同一个校验器验（不是「长得像 JSON」）。
 * 3. 重复生成覆盖已有目录：那是丢代码。第二次必须 exit 1 且一个字节都不改。
 *
 * 为什么放在 `web`（frontend）project 而不是 `guards`：guards 是 node 环境、
 * 没装 `@vitejs/plugin-vue`，无法 import `@broca/features` 的校验器（它经由
 * `@broca/ui` barral 会拉到 `.vue` 文件）。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseExtensionManifest } from '@broca/features'

/**
 * 仓库根：jsdom 环境下 `import.meta.url` 不是 `file:` 协议（`fileURLToPath` 会抛），
 * 所以从 `process.cwd()`（`pnpm test:all` 在仓库根、`--filter` 在包目录）向上找
 * `pnpm-workspace.yaml`。两种调用方式都能定位到同一个脚本。
 */
const REPO_ROOT = (() => {
  let dir = process.cwd()
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
    dir = dirname(dir)
  }
  throw new Error(`cannot locate pnpm-workspace.yaml from ${process.cwd()}`)
})()
const SCRIPT = join(REPO_ROOT, 'scripts/frontend/gen-extension.mjs')

/** 脚手架契约（builtin）：12 个文件，一个都不能少、也不许改名。 */
const EXPECTED_FILES = [
  'extension.json',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.config.ts',
  'README.md',
  'src/frontend/env.d.ts',
  'src/frontend/index.ts',
  'src/frontend/activate.ts',
  'src/frontend/activate.test.ts',
  'src/frontend/EntryButton.vue',
  'backend/extension.py',
]

/** 外部扩展的产物是自包含 iife：`.vue` 会 import Vue 渲染辅助函数，只能少这一个文件。 */
const EXTERNAL_EXCLUDED_FILE = 'src/frontend/EntryButton.vue'

interface RunResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

function run(args: readonly string[]): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO_ROOT })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

let fixture: string

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-gen-ext-'))
})

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true })
})

describe('gen-extension', () => {
  it('generates the twelve files of a builtin extension the host accepts', () => {
    const result = run(['demo', '--name', '示例', `--root=${fixture}`])

    expect(result.status).toBe(0)
    const dir = join(fixture, 'demo')
    for (const file of EXPECTED_FILES) {
      expect(existsSync(join(dir, file)), `missing ${file}`).toBe(true)
    }
    // 后端占位**不在** `src/` 下（生产 rsync 排除 src/）。
    expect(existsSync(join(dir, 'src/backend/extension.py'))).toBe(false)

    // 清单被宿主的真实校验器接受（id 必须等于目录名）。
    const manifest = parseExtensionManifest(JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8')))
    expect(manifest).toMatchObject({ id: 'demo', name: '示例', loading: 'builtin', apiVersion: 1 })
    expect(manifest.backend?.entry).toBe('backend/extension.py')

    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string
      scripts: Record<string, string>
      exports: Record<string, string>
    }
    expect(pkg.name).toBe('@broca/ext-demo')
    expect(pkg.scripts.build).toContain('vite build')
    expect(pkg.scripts.test).toContain('vitest run')
    // 宿主静态 import 源码：`exports` 必须指向 `src/frontend/index.ts`。
    expect(pkg.exports['.']).toBe('./src/frontend/index.ts')

    // 打印的下一步必须与 `package.json` 里的脚本名对得上（文档照抄这三步）。
    expect(result.stdout).toContain('pnpm install')
    expect(result.stdout).toContain('pnpm --filter @broca/ext-demo build')
    expect(result.stdout).toContain('pnpm build:extensions')

    // 样式合约模板：`<style>` 里不许出现裸 hex / px，否则新扩展一生成就欠门禁的债。
    const entryButton = readFileSync(join(dir, 'src/frontend/EntryButton.vue'), 'utf8')
    const styleBlock = entryButton.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    expect(styleBlock).not.toBe('')
    expect(styleBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|: *[0-9]+(px|rem)/)
    // 模板里也不许出现内联裸值（R3 扫描面），并且入口真的用了这个组件。
    const templateBlock = entryButton.match(/<template>([\s\S]*?)<\/template>/)?.[1] ?? ''
    expect(templateBlock).not.toBe('')
    expect(templateBlock).not.toMatch(/style="[^"]*\d+(px|rem)/)
    expect(readFileSync(join(dir, 'src/frontend/activate.ts'), 'utf8')).toContain("from './EntryButton.vue'")
  })

  it('--external produces a manifest with loading external and a bundle entry', () => {
    expect(run(['demo-ext', '--root', fixture, '--external']).status).toBe(0)

    const dir = join(fixture, 'demo-ext')
    const manifest = parseExtensionManifest(JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8')))
    expect(manifest).toMatchObject({ loading: 'external', entry: './index.js' })

    // 外部扩展没有 import 图：入口必须靠握手把模块交回宿主，且不得 import 运行时。
    const index = readFileSync(join(dir, 'src/frontend/index.ts'), 'utf8')
    expect(index).toContain("window.__brocaExtensionHost?.register('demo-ext'")
    expect(index).not.toMatch(/import\s+\{[^}]*\}\s+from\s+'vue'/)
    expect(index).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+'@broca\//)

    // `.vue` 编译后必然 import Vue 渲染辅助函数 → 外部产物会打进第二份运行时。
    expect(existsSync(join(dir, EXTERNAL_EXCLUDED_FILE))).toBe(false)
    expect(readFileSync(join(dir, 'src/frontend/activate.ts'), 'utf8')).not.toMatch(/\.vue'/)
  })

  it('refuses to overwrite an existing directory and changes nothing', () => {
    expect(run(['demo', `--root=${fixture}`]).status).toBe(0)
    const manifestPath = join(fixture, 'demo/extension.json')
    const before = readFileSync(manifestPath, 'utf8')
    // 用户在脚手架产出上做的改动必须能活下来。
    writeFileSync(manifestPath, `${before.trimEnd().replace('"demo"', '"touched"')}\n`)
    const touched = readFileSync(manifestPath, 'utf8')
    const mtimeBefore = statSync(manifestPath).mtimeMs

    const second = run(['demo', '--name', '另一个名字', `--root=${fixture}`])

    expect(second.status).toBe(1)
    expect(second.stderr).toContain('目录已存在')
    expect(readFileSync(manifestPath, 'utf8')).toBe(touched)
    expect(statSync(manifestPath).mtimeMs).toBe(mtimeBefore)
  })

  it('rejects an id the manifest contract would refuse', () => {
    const result = run(['Demo', `--root=${fixture}`])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('非法扩展 id')
    expect(existsSync(join(fixture, 'Demo'))).toBe(false)
  })
})
