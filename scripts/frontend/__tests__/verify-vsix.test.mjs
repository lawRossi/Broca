/**
 * `verify-vsix.mjs` 的守卫测试 —— 一个**不会失败的守卫**比没有守卫更糟。
 *
 * 背景（2026-12-02 真实事故）：`pnpm package:vsix` 打出来的包结构上有问题，用户在
 * VS Code 里安装时「既没有成功提示、也没有报错，实际也没装上」，因为安装动作压根没到
 * VS Code 的扩展服务。这类失败在 VS Code 侧是完全静默的，所以必须在打包脚本自己这边
 * 变成红色。
 *
 * 这里不测「我们的 vsix 现在是好的」（那是 `pnpm package:vsix` 干的事），而是逐个把
 * 已知会静默失效的形态做成最小 fixture，断言脚本**真的会拒绝**它们。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../verify-vsix.mjs', import.meta.url))

const BASE_PACKAGE_JSON = {
  name: 'broca-chat',
  publisher: 'broca',
  version: '0.1.0',
  engines: { vscode: '^1.85.0' },
  main: './dist/extension/activation.js',
  contributes: {
    viewsContainers: { activitybar: [{ id: 'broca', title: 'Broca', icon: './media/icon.png' }] },
    commands: [{ command: 'broca.openChat', title: 'Open', icon: '$(plus)' }],
  },
}

const BASE_FILES = {
  'extension/package.json': JSON.stringify(BASE_PACKAGE_JSON),
  'extension.vsixmanifest': '<PackageManifest/>',
  '[Content_Types].xml': '<Types/>',
  'extension/media/icon.png': 'png',
  'extension/dist/extension/activation.js': 'exports.activate = () => {}',
  'extension/dist/webview/index.html':
    '<script type="module" src="./assets/index.js"></script><link rel="stylesheet" href="./assets/index.css">',
  'extension/dist/webview/assets/index.js': 'console.log(1)',
  'extension/dist/webview/assets/index.css': 'body{}',
}

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Build a .vsix from `files` (path → contents) and return `{ archive, bundle }`. */
function buildVsix(files, { bundle } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verify-vsix-'))
  tempDirs.push(root)
  const stage = join(root, 'stage')
  for (const [relative, contents] of Object.entries({ ...BASE_FILES, ...files })) {
    if (contents === null) continue // 显式删除某个 fixture 文件
    const target = join(stage, relative)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, contents)
  }
  const archive = join(root, 'fixture.vsix')
  execFileSync('zip', ['-q', '-r', archive, '.'], { cwd: stage })
  // 默认让「包内 bundle == 磁盘 bundle」，只有 size 测试会故意让两者不等
  const bundlePath = join(root, 'activation.js')
  writeFileSync(bundlePath, bundle ?? BASE_FILES['extension/dist/extension/activation.js'])
  return { archive, bundle: bundlePath }
}

function run(archive, bundle, env = {}) {
  try {
    const stdout = execFileSync('node', [SCRIPT], {
      encoding: 'utf8',
      // 显式 pipe 三路 stdio：同步版默认会把子进程 stderr 透传到测试输出，
      // 这里要的是「断言」而不是把 8 份失败原因刷进 CI 日志。
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BROCA_VSIX: archive, BROCA_BUNDLE: bundle, ...env },
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return { code: error.status ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

describe('verify-vsix', () => {
  it('accepts a well-formed package', () => {
    const { archive, bundle } = buildVsix({})

    const result = run(archive, bundle)

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('[verify-vsix] OK')
    // 1 个 activity bar 图标（`$(plus)` 是 codicon 内置，不算文件）+ 1 个 webview html
    expect(result.stdout).toContain('1 contribution icon(s)')
    expect(result.stdout).toContain('1 webview entry html')
  })

  it('rejects a package whose declared main is not inside it', () => {
    const { archive, bundle } = buildVsix({ 'extension/dist/extension/activation.js': null })

    const result = run(archive, bundle)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('main points at ./dist/extension/activation.js')
  })

  it('rejects a webview html that references a chunk left out of the package', () => {
    const { archive, bundle } = buildVsix({ 'extension/dist/webview/assets/index.css': null })

    const result = run(archive, bundle)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('references ./assets/index.css')
  })

  it('rejects a contribution icon that was never packaged', () => {
    const { archive, bundle } = buildVsix({ 'extension/media/icon.png': null })

    const result = run(archive, bundle)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('viewsContainers.activitybar references ./media/icon.png')
  })

  it('rejects sources, dependencies and a self-embedded vsix', () => {
    const { archive, bundle } = buildVsix({
      'extension/src/extension/activation.ts': 'export {}',
      'extension/node_modules/left-pad/index.js': 'module.exports = 1',
      'extension/broca-chat-0.1.0.vsix': 'older package',
      'extension/pnpm-lock.yaml': 'lockfileVersion: 9',
    })

    const result = run(archive, bundle)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('extension/src/')
    expect(result.stderr).toContain('node_modules')
    expect(result.stderr).toContain('nested .vsix')
    expect(result.stderr).toContain('lockfiles')
  })

  it('rejects a package built from a stale dist', () => {
    // 包里的是昨天的构建，磁盘上是刚构建的：装上去「能跑」，但不是新代码 ——
    // 这是最容易骗过所有人的一种，因为扩展本身工作正常。
    const { archive, bundle } = buildVsix({}, { bundle: 'exports.activate = () => "newer"' })

    const result = run(archive, bundle)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('differs from the one on disk')
  })

  it('does not complain about a fresh bundle', () => {
    const { archive, bundle } = buildVsix({})

    const result = run(archive, bundle)

    // 同一个检查换个方向：内容一致时既不能失败，也不该出现 digest 比较的告警
    expect(result.code).toBe(0)
    expect(result.stderr).not.toContain('differs from the one on disk')
  })

  it('fails loudly when the archive is missing', () => {
    const result = run('/nonexistent/broca.vsix', '/nonexistent/activation.js')

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('BROCA_VSIX points at a missing file')
  })
})
