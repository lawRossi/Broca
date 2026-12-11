/**
 * Task 5.1 guard self-tests.
 *
 * The destructive probes (explicit any / Element Plus / unregistered channel /
 * real home) run against a throwaway fixture via `verify:arch --root`, so no
 * failure state is ever left in the working tree. Also pins the two-stage
 * guard switch and the single-CI-run test topology.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withRepoStateLock } from './guards-repo-lock.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ARCH_SCRIPT = join(ROOT, 'scripts/frontend/verify-arch.mjs')
const source = (relative) => readFileSync(join(ROOT, relative), 'utf8')

let fixture
beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-arch-guard-'))
  for (const dir of [
    'docs/inventory',
    'packages/shared/src',
    'broca-web/frontend/src',
    'broca-vscode/src/extension',
  ]) mkdirSync(join(fixture, dir), { recursive: true })
  writeFileSync(join(fixture, 'docs/inventory/protocol-ops.csv'), 'kind,name\nchannel,ping\n')
  writeFileSync(join(fixture, 'pnpm-lock.yaml'), '')
  writeFileSync(
    join(fixture, 'eslint.config.mjs'),
    "export default [{ rules: { '@typescript-eslint/no-explicit-any': 'error' } }]\n",
  )
  writeFileSync(join(fixture, 'packages/shared/src/ok.ts'), 'export const ok = 1\n')
})
afterEach(() => rmSync(fixture, { recursive: true, force: true }))

function runArch() {
  return spawnSync(process.execPath, [ARCH_SCRIPT, '--root', fixture], {
    cwd: ROOT,
    encoding: 'utf8',
  })
}

function put(relative, text) {
  const target = join(fixture, relative)
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, text)
}

describe('verify:arch destructive probes (throwaway fixture)', () => {
  it('a clean fixture passes', () => {
    const result = runArch()
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('explicit any in a shared package fails with no-explicit-any: error', () => {
    put('packages/shared/src/bad.ts', 'export const bad: any = 1\n')
    const result = runArch()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('explicit any')
  })

  it('Element Plus in an app fails', () => {
    put(
      'broca-web/frontend/src/Bad.vue',
      "<script>import { ElMessage } from 'element-plus'\n</script>\n<template><el-button /></template>\n",
    )
    const result = runArch()
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/Element Plus|el-tags=/)
  })

  it('unregistered channel literal fails', () => {
    put(
      'broca-vscode/src/extension/bridge.ts',
      "panel.postMessage({ type: 'never_registered_channel', payload: {} })\n",
    )
    const result = runArch()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unregistered channel literal')
  })

  it('dependency direction violation fails', () => {
    put('packages/protocol/src/leak.ts', "import { ref } from 'vue'\nexport const x = ref(0)\n")
    const result = runArch()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('must not import framework/platform packages')
  })

  it('real home / real port in test code fails', () => {
    const home = ['~/', '.broca/'].join('')
    const port = ['localhost', ':9001'].join('')
    put('broca-vscode/src/extension/isolation.test.ts', `const home = '${home}'\nconst url = 'http://${port}'\n`)
    const result = runArch()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('fake home / mocked transport')
  })
})

describe('strict guard and unified test topology', () => {
  it('guard is strict by default; BROCA_STRICT_LINT=0 is only an escape hatch', () => {
    const archSource = source('scripts/frontend/verify-arch.mjs')
    expect(archSource).toContain("BROCA_STRICT_LINT !== '0'")
    expect(archSource).toContain('no-explicit-any: error')
    expect(archSource).toContain('unregistered channel')
    const pkg = JSON.parse(source('package.json'))
    expect(pkg.scripts['verify:arch']).toContain('verify-typecheck-apps.mjs')
    expect(pkg.scripts['verify:arch']).toContain('verify-ui-tokens.mjs')
  })

  it('root vitest config is one CI run with jsdom + setupFiles + coverage thresholds', () => {
    const config = source('vitest.config.ts')
    expect(config).toContain("environment: 'jsdom'")
    expect(config).toContain('setupFiles')
    expect(config).toContain('coverage:')
    for (const project of ['protocol', 'ui', 'features', 'web', 'vscode', 'guards']) {
      expect(config, `project ${project}`).toContain(`name: '${project}'`)
    }
    expect(config).toContain("'packages/features/src/**': { lines: 70")
    expect(config).toContain("'broca-vscode/src/**': { lines: 50")
    expect(config).toContain('BROCA_TEST_PROJECT_ROOT')
    expect(source('scripts/frontend/vitest-setup.mjs')).toContain('process.chdir(projectRoot)')
    const pkg = JSON.parse(source('package.json'))
    expect(pkg.scripts['test:all']).toBe('vitest run --config vitest.config.ts')
    // Phase 4：后端扩展的路由与测试住在 `extensions/<id>/backend/`，`broca-web/backend`
    // 的 pytest 收不到它们 —— `verify:test` 必须显式把扩展那部分也跑一遍。
    expect(pkg.scripts['test:backend']).toBe('node scripts/backend/run-pytest.mjs')
    // 按链式顺序断言而不是整串字面量：`verify:test` 会被追加前置闸门（例如
    // `8cd56ff perf(startup)` 加了 `pnpm verify:startup`），整串比较就会变成
    // 「加一环改一次测试」，改的还只是字面量、守卫力没有增加。
    const verifyTest = pkg.scripts['verify:test'].split('&&').map((step) => step.trim())
    expect(verifyTest).toContain('pnpm test:all')
    expect(verifyTest).toContain('pnpm test:backend')
    // 启动预算是前置闸门：它必须排在最前，否则启动回归要等 vitest + pytest 全跑完才暴露。
    expect(verifyTest[0]).toBe('pnpm verify:startup')
  })

  it('no test source uses a real home directory or a real backend port', () => {
    const homePattern = new RegExp(['~/', '.broca/'].join('').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const portPattern = /localhost:(?:9001|6666)/
    const listed = execFileSync(
      'find',
      [join(ROOT, 'packages'), join(ROOT, 'broca-web/frontend/src'), join(ROOT, 'broca-vscode/src'), '-name', '*.test.ts'],
      { encoding: 'utf8' },
    )
    const offenders = listed
      .trim()
      .split('\n')
      .filter(Boolean)
      .filter((file) => homePattern.test(readFileSync(file, 'utf8')) || portPattern.test(readFileSync(file, 'utf8')))
      .map((file) => file.replace(`${ROOT}/`, ''))
    expect(offenders).toEqual([])
  })
})

describe('Task 3.1 — extensions/** 进入架构门禁', () => {
  it('extensions 里的显式 any 判失败（any 规则不会因为加进 APPS 就自动覆盖）', () => {
    put('extensions/probe/src/frontend/bad.ts', 'export const bad: any = 1\n')
    const result = runArch()
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('explicit any is forbidden in extensions/**')
  })

  it('packages/** 反向依赖 @broca/ext-* 判失败（依赖方向 features → extensions → app）', () => {
    put('packages/features/src/leak.ts', "import '@broca/ext-probe'\nexport const ok = 1\n")
    const result = runArch()
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('packages/** must not depend on an extension')
    expect(result.stderr).toContain('@broca/ext-probe')
  })

  it('extensions 的测试文件同样受测试隔离/any 规则约束', () => {
    put('extensions/probe/src/frontend/leak.test.ts', 'export const bad: any = 1\n')
    const result = runArch()
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('explicit any is forbidden in test sources')
  })
})

describe('Task 3.1 — 扩展 project 按目录生成（不写 id 字面量）', () => {
  const PROBE_ID = 'zz-guards-probe'

  it('vitest.config.ts 不含任何 extensions/<id> 字面量，只按 extension.json 枚举目录', () => {
    const config = source('vitest.config.ts')
    // 目录名出现在配置里就意味着「新增扩展要改 CI」，这正是本任务要消灭的东西。
    for (const id of ['screenshot', 'file-preview', 'message-search']) {
      expect(config, `vitest.config.ts 不得出现 extensions/${id}`).not.toContain(`extensions/${id}`)
    }
    expect(config).toContain('readdirSync(')
    expect(config).toContain("'extension.json'")
    // 覆盖率约束也要跟上，否则新包是一个绕过阈值的通道。
    expect(config).toContain("'extensions/*/src/**/*.{ts,vue}'")
    expect(config).toContain("'extensions/*/src/**': { lines: 60")
  })

  it('新建一个含 extension.json 的目录无需改配置即被收集（真跑一次 vitest list）', () => {
    const dir = join(ROOT, 'extensions', PROBE_ID)
    // 这个用例会在真实仓库的 `extensions/` 下留一个临时目录（最长 ~1s，跑 vitest list）。
    // 另一个 guards 用例 `build-web-extensions.test.mjs` 也要扫真实 `extensions/`，
    // 撞上就会看到缺 package.json 的探针而报错 —— 用仓库状态锁把两者串起来。
    withRepoStateLock(() => {
      try {
        mkdirSync(join(dir, 'src/frontend'), { recursive: true })
        writeFileSync(
          join(dir, 'extension.json'),
          `${JSON.stringify({ id: PROBE_ID, name: 'probe', version: '1.0.0', apiVersion: 1, loading: 'builtin' })}\n`,
        )
        writeFileSync(
          join(dir, 'src/frontend/probe.test.ts'),
          "import { describe, expect, it } from 'vitest'\n\ndescribe('probe', () => {\n  it('collected_without_config_change', () => {\n    expect(1).toBe(1)\n  })\n})\n",
        )
        // 起一个子进程而不是在当前 vitest 里动态注册：要证明的是「CI 那份根配置会收集它」。
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')))
        const result = spawnSync(
          process.execPath,
          [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'list', '--config', 'vitest.config.ts', '--project', `ext-${PROBE_ID}`],
          { cwd: ROOT, encoding: 'utf8', env, timeout: 120_000 },
        )
        expect(result.status, result.stdout + result.stderr).toBe(0)
        expect(result.stdout).toContain(`[ext-${PROBE_ID}]`)
        expect(result.stdout).toContain('collected_without_config_change')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

describe('Task 5.1 integration cases are part of the single CI run', () => {
  const cases = [
    ['桥接/平台生成契约', 'packages/protocol/src/testing/contract.test.ts', 'generates success/error/timeout'],
    ['注册表覆盖', 'packages/ui/src/registry/registry.test.ts', 'returns an override after registration'],
    ['主题切换', 'packages/features/src/themes/theme-tristate.test.ts', 'persists the preference in the host and adopts broadcasts from other panels'],
    ['抽屉焦点', 'packages/features/src/screens/screens.test.ts', 'closes on Escape/backdrop, returns focus'],
    ['插件 slot', 'packages/features/src/plugin.test.ts', 'component overrides are registered on the shared UI registry'],
  ]
  it.each(cases)('%s has an executable case in the unified run', (_label, file, assertionName) => {
    const text = source(file)
    expect(text).toContain(assertionName)
  })

  it('VS Code bridge contract is driven by the real protocol generator, not a copied list', () => {
    const text = source('broca-vscode/src/extension/bridge.contract.test.ts')
    expect(text).toContain("from '@broca/protocol/testing'")
    expect(text).toContain('generateContractTests(')
    expect(text).toContain("surface: 'bridge'")
  })
})
