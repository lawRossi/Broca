/**
 * Task 3.1 guard — `scripts/frontend/build-web-extensions.mjs`（Web 扩展产物装配）。
 *
 * 这个脚本是「新增扩展零 CI 改动」的执行者，所以它自己的失败模式必须是**显式**的：
 * 枚举不到清单、清单与目录名不一致、external 产物里塞了 Vue 运行时 / 残留 `import`、
 * 体积超限 —— 每一条单独都会造成静默故障（页面白屏、双 Vue 实例丢响应式、首屏变胖）。
 *
 * 所有破坏性用例都在 `mkdtemp` 出来的 `--root` fixture 上跑，工作区里不会留下任何
 * 半成品目录；正常路径（本仓库三个 builtin 扩展）另有一条「真跑一次」的用例。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withRepoStateLock } from './guards-repo-lock.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCRIPT = join(ROOT, 'scripts/frontend/build-web-extensions.mjs')

/** 一个 external 扩展的最小可用形状：清单 + 包名 + 已构建的 `dist/index.js`。 */
function writeExternalExtension(fixture, id, { entrySource = 'console.log("ok")\n', extraFiles = {} } = {}) {
  const dir = join(fixture, 'extensions', id)
  mkdirSync(join(dir, 'dist'), { recursive: true })
  writeFileSync(
    join(dir, 'extension.json'),
    `${JSON.stringify(
      { id, name: id, version: '1.0.0', apiVersion: 1, loading: 'external', entry: './index.js' },
      null,
      2,
    )}\n`,
  )
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: `@broca/ext-${id}`, version: '1.0.0' }, null, 2)}\n`)
  writeFileSync(join(dir, 'dist/index.js'), entrySource)
  for (const [name, content] of Object.entries(extraFiles)) writeFileSync(join(dir, 'dist', name), content)
  return dir
}

let fixture
beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-web-extensions-'))
  mkdirSync(join(fixture, 'extensions'), { recursive: true })
})
afterEach(() => rmSync(fixture, { recursive: true, force: true }))

function run(args) {
  // `--skip-build`：fixture 里没有 pnpm workspace，也不该在 guard 里真的编译。
  return spawnSync(process.execPath, [SCRIPT, `--root=${fixture}`, '--skip-build', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  })
}

function outIndex() {
  return JSON.parse(readFileSync(join(fixture, 'broca-web/frontend/public/extensions/index.json'), 'utf8'))
}

describe('build-web-extensions: 枚举与清单', () => {
  it('缺 extension.json 时报错并指出是哪个扩展', () => {
    // 目录存在（有人建了包但忘记写清单）→ 必须报错，而不是静默当作「没有扩展」。
    mkdirSync(join(fixture, 'extensions/forgot-manifest/src'), { recursive: true })
    writeFileSync(join(fixture, 'extensions/forgot-manifest/package.json'), '{"name":"@broca/ext-forgot-manifest"}\n')

    const result = run(['--plugin=forgot-manifest'])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('no extension.json for extensions/forgot-manifest')
    expect(result.stderr).toContain('id must equal the directory name')
  })

  it('清单 id 与目录名不一致时报错（产物与清单对不上比缺清单更难查）', () => {
    const dir = writeExternalExtension(fixture, 'renamed')
    writeFileSync(
      join(dir, 'extension.json'),
      '{"id":"other","name":"other","version":"1.0.0","apiVersion":1,"loading":"external","entry":"./index.js"}\n',
    )
    const result = run([])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('declares id "other"')
  })
})

describe('build-web-extensions: index.json 与产物', () => {
  it('index.json 与目录名一致、按 id 升序，且只收 loading=external 的扩展', () => {
    // zeta 先建、alpha 后建：排序不能靠 readdir 的顺序。
    writeExternalExtension(fixture, 'zeta-ext', { extraFiles: { 'zeta-ext.css': '.a{}' } })
    writeExternalExtension(fixture, 'alpha-ext')
    // builtin 扩展也要被枚举/构建，但**不进** public（宿主直接引用源码）。
    const builtin = join(fixture, 'extensions/builtin-ext')
    mkdirSync(join(builtin, 'dist'), { recursive: true })
    writeFileSync(
      join(builtin, 'extension.json'),
      '{"id":"builtin-ext","name":"builtin","version":"1.0.0","apiVersion":1,"loading":"builtin"}\n',
    )
    writeFileSync(join(builtin, 'package.json'), '{"name":"@broca/ext-builtin-ext"}\n')
    writeFileSync(join(builtin, 'dist/index.js'), 'builtin\n')

    const result = run([])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(outIndex()).toEqual({ extensions: ['alpha-ext', 'zeta-ext'] })

    // 产物按扩展 id 落成「一个目录」，index.json 里的名字必须能在 public 里找到同名目录。
    const published = join(fixture, 'broca-web/frontend/public/extensions')
    expect(readFileSync(join(published, 'alpha-ext/index.js'), 'utf8')).toContain('ok')
    expect(readFileSync(join(published, 'zeta-ext/zeta-ext.css'), 'utf8')).toBe('.a{}')
    // builtin 不进 public：拷进去只会变成没人加载的死代码。
    expect(() => readFileSync(join(published, 'builtin-ext/index.js'))).toThrow()
  })

  it('把 extension.json 一起发进 public（否则加载器发现不了这个扩展）', () => {
    // 回归：`dist/` 是 `vite build` 的产物，不含清单；早先只 `cpSync(dist)` 时，
    // 产物目录里只有 `index.js`，加载器请求 `extension.json` 拿到 404/HTML，
    // 整个扩展被判成 `failed` —— 而构建、体积、Vue/import 断言全是绿的。
    const dir = writeExternalExtension(fixture, 'manifest-ext')

    const result = run([])
    expect(result.status, result.stdout + result.stderr).toBe(0)

    const published = join(fixture, 'broca-web/frontend/public/extensions/manifest-ext')
    expect(JSON.parse(readFileSync(join(published, 'extension.json'), 'utf8'))).toEqual(
      JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8')),
    )
    // 发的是一份拷贝，不是符号链接：`public/` 是纯静态目录。
    expect(readFileSync(join(published, 'index.js'), 'utf8')).toContain('ok')
  })

  it('当前仓库没有 external 扩展 → index.json 正好是 {"extensions":[]}', () => {
    // 真跑一次仓库本身（--skip-build：只复制+断言，不需要 pnpm workspace 编译）。
    // 与 `verify-arch.test.mjs` 的「临时探针扩展」用例共享真实 `extensions/` 目录：
    // 不加锁时并行跑会扫到那个缺 package.json 的探针（`pnpm test:all` 偶发红灯）。
    withRepoStateLock(() => {
      const result = spawnSync(process.execPath, [SCRIPT, '--skip-build'], { cwd: ROOT, encoding: 'utf8' })
      expect(result.status, result.stdout + result.stderr).toBe(0)
      const index = JSON.parse(
        readFileSync(join(ROOT, 'broca-web/frontend/public/extensions/index.json'), 'utf8'),
      )
      expect(index).toEqual({ extensions: [] })
      // 每个带 `extension.json` 的目录都被枚举到（extensions 目录一新增就自动进入构建门禁）。
      // 期望值从磁盘推导，**不写死数量**：写死会让「新增一个扩展」变成一条与业务无关的红灯
      // （纯后端扩展 feishu-bridge 落地时就撞过一次）。
      const manifestCount = readdirSync(join(ROOT, 'extensions'), { withFileTypes: true }).filter(
        (entry) => entry.isDirectory() && existsSync(join(ROOT, 'extensions', entry.name, 'extension.json')),
      ).length
      expect(manifestCount).toBeGreaterThanOrEqual(3)
      expect(result.stdout).toContain(`${manifestCount} extension(s) scanned`)
    })
  })
})

describe('build-web-extensions: 产物断言', () => {
  it('external 入口体积超限时报错', () => {
    writeExternalExtension(fixture, 'fat-ext', { entrySource: `// ${'x'.repeat(4096)}\n` })
    const result = run(['--max-size=1'])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('over the 1 KB limit')
  })

  it('入口里出现 Vue 运行时或残留 import 时报错', () => {
    writeExternalExtension(fixture, 'vue-ext', { entrySource: 'var a=1;function b(){return {__v_isRef:!0}}\n' })
    const withVue = run([])
    expect(withVue.status, withVue.stdout + withVue.stderr).toBe(1)
    expect(withVue.stderr).toContain('bundles the Vue runtime')

    writeExternalExtension(fixture, 'import-ext', { entrySource: 'import { ref } from "vue"\n' })
    const withImport = run(['--plugin=import-ext'])
    expect(withImport.status, withImport.stdout + withImport.stderr).toBe(1)
    expect(withImport.stderr).toContain('still contains an import statement')
  })

  it('声明了 entry 但 dist 里没有该文件时报错（清单与产物脱节）', () => {
    const dir = writeExternalExtension(fixture, 'ghost-ext')
    rmSync(join(dir, 'dist/index.js'))
    writeFileSync(join(dir, 'dist/index.es.js'), 'console.log("ok")\n')
    const result = run([])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('entry "./index.js" does not exist')
    expect(result.stderr).toContain('index.es.js')
  })
})

describe('build-web-extensions: 与 VS Code 打包器互不重叠', () => {
  it('不复用 bundle-extension.mjs（VS Code Host 扩展打包器）', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    // 文档里可以提到它（说明「不要合并/复用」），但绝不能 import / 调用它。
    expect(source).not.toMatch(/import[^\n]*bundle-extension/)
    expect(source).not.toMatch(/spawnSync\([^)]*bundle-extension/)
    // 反过来：那个脚本也不该认识 Web 的 public/extensions。
    const hostBundler = readFileSync(join(ROOT, 'scripts/frontend/bundle-extension.mjs'), 'utf8')
    expect(hostBundler).not.toContain('build-web-extensions')
    // 根 package.json 的接线：build:web / dev:web 前置 build:extensions，verify:build 不加前缀。
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    expect(pkg.scripts['build:extensions']).toBe('node scripts/frontend/build-web-extensions.mjs')
    expect(pkg.scripts['build:web']).toBe('pnpm build:extensions && pnpm --filter frontend exec vite build')
    expect(pkg.scripts['dev:web']).toBe('pnpm build:extensions && pnpm --filter frontend dev')
    expect(pkg.scripts['verify:build']).not.toContain('build:extensions')
    expect(pkg.scripts['lint:all']).toContain('eslint packages extensions')
  })
})

describe('build-web-extensions: 真实仓库枚举', () => {
  it('git 不跟踪 public/extensions（生成物），清单也不含源码目录', () => {
    const tracked = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: ROOT, encoding: 'utf8' })
    expect(tracked).not.toContain('public/extensions')
  })
})
