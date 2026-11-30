#!/usr/bin/env node
/**
 * Task 3.1 — Web 端扩展产物装配（枚举 → 构建 → 复制 → 断言 → `index.json`）。
 *
 * 这个脚本解决的是「`extensions/*` 一被创建就要享受与 `packages/*` 同等的构建门禁」：
 * 新增一个扩展**不需要改 CI**，加个目录就自动被枚举、构建、断言。
 *
 * 三个必须说清的口径：
 *
 * 1. **只管 Web 的 `public/extensions/`。** `scripts/frontend/bundle-extension.mjs` 打的是
 *    VS Code **Host** 扩展（`broca-vscode/src/extension/activation.ts` → `dist/extension/`），
 *    和这里毫无关系：两者输入、输出、运行时都不同，**不要合并、不要复用**。
 * 2. **`loading: "external"` 才进产物。** `builtin` 扩展由宿主直接引用源码（`main`/`exports`
 *    指向 `src/frontend/index.ts`），把它的 `dist/` 拷进 public 只会变成一份没人加载的
 *    死代码；只有运行期注入的扩展才需要 `index.json` 清单 + 静态文件。
 * 3. **断言优先于复制成功。** 一个 external 扩展的入口里出现 Vue 运行时（`__v_isRef` /
 *    `createBaseVNode`）或残留 `import` 语句，都会在页面上表现为「双实例丢响应式」或
 *    「模块解析失败」——它们都是**静默**故障，所以这里直接让构建失败。
 *
 * CLI 契约（guard 测试依赖它，改动要同步 `__tests__/build-web-extensions.test.mjs`）：
 *
 * | 参数 | 默认 | 语义 |
 * |---|---|---|
 * | `--root=<dir>` | 仓库根 | 扫描 `<dir>/extensions/*​/extension.json` |
 * | `--plugin=<id>` | 全部 | 只处理指定扩展（可重复） |
 * | `--skip-build` | 关 | 跳过 `pnpm --filter <pkg> build`，只复制 + 断言 |
 * | `--out=<dir>` | `<root>/broca-web/frontend/public/extensions` | 产物目录 |
 * | `--max-size=<kb>` | 300 | 单扩展产物体积上限（KB） |
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PREFIX = '[build-web-extensions]'

/** 入口里出现这些符号 = Vue 运行时被打进了扩展，页面会多一份实例。 */
const BUNDLED_VUE_RUNTIME = /__v_isRef|createBaseVNode|__v_skip/
/** 静态 `import …` 语句（iife 产物里不该出现；`import(` 动态导入同属运行时解析失败）。 */
const STATIC_IMPORT = /(^|[;}\n])\s*import\s*[({'"]|(^|[;}\n])\s*import\s+[\w$*]/

function fail(message, hints = []) {
  console.error(`${PREFIX} FAILED: ${message}`)
  for (const hint of hints) console.error(`  → ${hint}`)
  process.exit(1)
}

function parseArgs(argv) {
  const options = {
    root: REPO_ROOT,
    plugins: [],
    skipBuild: false,
    out: null,
    maxSizeKb: 300,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const value = () => {
      if (inline !== undefined) return inline
      index += 1
      const next = argv[index]
      if (next === undefined) fail(`missing value for ${flag}`, [`usage: ${flag}=<value>`])
      return next
    }
    if (flag === '--root') options.root = path.resolve(value())
    else if (flag === '--plugin') options.plugins.push(value())
    else if (flag === '--out') options.out = path.resolve(value())
    else if (flag === '--skip-build') options.skipBuild = true
    else if (flag === '--max-size') options.maxSizeKb = Number(value())
    else if (flag === '--help' || flag === '-h') {
      console.log('usage: node scripts/frontend/build-web-extensions.mjs [--root=<dir>] [--plugin=<id>] [--skip-build] [--out=<dir>] [--max-size=<kb>]')
      process.exit(0)
    } else {
      fail(`unknown argument "${arg}"`, ['node scripts/frontend/build-web-extensions.mjs --help'])
    }
  }
  if (!Number.isFinite(options.maxSizeKb) || options.maxSizeKb <= 0) {
    fail(`--max-size must be a positive number of kilobytes, got "${options.maxSizeKb}"`)
  }
  options.out ??= path.join(options.root, 'broca-web/frontend/public/extensions')
  return options
}

/** `extensions/<id>/extension.json` 里的 id 必须等于目录名（清单自洽，否则产物与清单对不上）。 */
function readExtension(dir, id) {
  const manifestPath = path.join(dir, 'extension.json')
  if (!fs.existsSync(manifestPath)) return null
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    fail(`extensions/${id}/extension.json is not valid JSON: ${error.message}`)
  }
  if (manifest.id !== id) {
    fail(
      `extensions/${id}/extension.json declares id "${manifest.id}"`,
      [`the id must equal the directory name, so "${manifest.id}" belongs in extensions/${manifest.id}/`],
    )
  }
  const packagePath = path.join(dir, 'package.json')
  if (!fs.existsSync(packagePath)) {
    fail(`extensions/${id}/package.json is missing`, ['every extension is a workspace package (`@broca/ext-<id>`)'])
  }
  const packageName = JSON.parse(fs.readFileSync(packagePath, 'utf8')).name
  if (!packageName) fail(`extensions/${id}/package.json has no "name"`, ['expected "@broca/ext-<id>"'])
  return { id, dir, manifest, packageName }
}

function enumerate(options) {
  const extensionsDir = path.join(options.root, 'extensions')
  if (!fs.existsSync(extensionsDir)) {
    fail(`no extensions directory at ${extensionsDir}`, ['create extensions/<id>/extension.json first'])
  }
  const ids = fs
    .readdirSync(extensionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const extensions = []
  for (const id of ids) {
    const extension = readExtension(path.join(extensionsDir, id), id)
    if (extension) extensions.push(extension)
  }
  if (options.plugins.length === 0) return extensions
  const missing = options.plugins.filter((id) => !extensions.some((extension) => extension.id === id))
  if (missing.length > 0) {
    fail(
      `no extension.json for ${missing.map((id) => `extensions/${id}`).join(', ')}`,
      ['a manifest is required: extensions/<id>/extension.json (id must equal the directory name)'],
    )
  }
  return extensions.filter((extension) => options.plugins.includes(extension.id))
}

function build(extension) {
  const result = spawnSync('pnpm', ['--filter', extension.packageName, 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    fail(
      `pnpm --filter ${extension.packageName} build exited with ${result.status ?? 'an error'}`,
      [`run it directly to see the build error: pnpm --filter ${extension.packageName} build`],
    )
  }
}

function directorySize(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? directorySize(full) : fs.statSync(full).size
  }
  return total
}

/** 复制 + 断言一个 external 扩展的产物；返回它占用的字节数。 */
function publish(extension, options) {
  const distDir = path.join(extension.dir, 'dist')
  if (!fs.existsSync(distDir)) {
    fail(
      `extensions/${extension.id}/dist is missing`,
      ['run the build first (drop --skip-build) so `vite build` produces dist/'],
    )
  }
  const target = path.join(options.out, extension.id)
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(distDir, target, { recursive: true })
  // 清单必须跟着产物一起发出去。加载器发现一个扩展的第一件事是
  // `GET extensions/<dir>/extension.json`，而 `dist/` 是 `vite build` 的产物、
  // 天然不含清单 —— 少这一行，扩展会被判成 `extension.json not found`，
  // 而所有本仓库内的门禁（构建、体积、断言）都是绿的。
  fs.copyFileSync(path.join(extension.dir, 'extension.json'), path.join(target, 'extension.json'))

  const { entry, style } = extension.manifest
  if (!entry) {
    fail(
      `extensions/${extension.id}/extension.json has loading "external" but no "entry"`,
      ['an external extension must declare entry: "./index.js" (a relative path inside the extension)'],
    )
  }
  const entryFile = path.join(target, entry.replace(/^\.\//, ''))
  if (!fs.existsSync(entryFile)) {
    fail(
      `extensions/${extension.id}: entry "${entry}" does not exist in dist/`,
      [`produced files: ${fs.readdirSync(target).join(', ')}`],
    )
  }
  if (style) {
    const styleFile = path.join(target, style.replace(/^\.\//, ''))
    if (!fs.existsSync(styleFile)) {
      fail(
        `extensions/${extension.id}: style "${style}" does not exist in dist/`,
        [`produced files: ${fs.readdirSync(target).join(', ')}`],
      )
    }
  }

  const entrySource = fs.readFileSync(entryFile, 'utf8')
  if (BUNDLED_VUE_RUNTIME.test(entrySource)) {
    fail(
      `extensions/${extension.id}: entry "${entry}" bundles the Vue runtime`,
      ['keep vue in rollupOptions.external + output.globals -- a second Vue instance silently breaks reactivity'],
    )
  }
  if (STATIC_IMPORT.test(entrySource)) {
    fail(
      `extensions/${extension.id}: entry "${entry}" still contains an import statement`,
      ['build an iife/self-contained bundle: the loader injects it as a plain <script>, it cannot resolve bare imports'],
    )
  }

  const bytes = directorySize(target)
  const limit = options.maxSizeKb * 1024
  if (bytes > limit) {
    fail(
      `extensions/${extension.id}: dist is ${(bytes / 1024).toFixed(1)} KB, over the ${options.maxSizeKb} KB limit`,
      ['raise --max-size deliberately, or externalise the heavy dependency (it must not ship per extension)'],
    )
  }
  return bytes
}

const options = parseArgs(process.argv.slice(2))
const extensions = enumerate(options)
const external = extensions.filter((extension) => extension.manifest.loading === 'external')

for (const extension of extensions) {
  if (!options.skipBuild) build(extension)
}

/** `public/extensions/` 完全生成：先清空，避免已删除的扩展留下死文件。 */
fs.rmSync(options.out, { recursive: true, force: true })
fs.mkdirSync(options.out, { recursive: true })

let published = 0
for (const extension of external) {
  published += publish(extension, options)
}

/**
 * `index.json` 是加载器唯一的清单来源：`{"extensions": [<按 id 升序的目录名>]}`。
 * 空数组是**正常状态**（本仓库当前的三个扩展都是 builtin）。
 */
const index = { extensions: external.map((extension) => extension.id).sort() }
// 紧凑写法（`{"extensions":[]}`）：这是加载器直接 JSON.parse 的清单，不需要可读缩进，
// 也让「空清单就是这一行」在 diff 里一眼可见。
fs.writeFileSync(path.join(options.out, 'index.json'), `${JSON.stringify(index)}\n`)

console.log(
  `${PREFIX} OK (${extensions.length} extension(s) scanned, ${index.extensions.length} external published` +
    `${index.extensions.length > 0 ? ` → ${(published / 1024).toFixed(1)} KB` : ''}; ${path.relative(options.root, options.out)}/index.json)`,
)
