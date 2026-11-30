/**
 * VS Code 扩展主包体积守卫。
 *
 * `pnpm package:vsix` 会打印 `dist/extension/activation.js 2.5mb ⚠️`。那个 `⚠️` 只是
 * esbuild 对 **> 1 MB 输出**的尺寸标记，不是可配置的 warning，也不会让构建失败。
 * 2.5 MB 里 51%（约 1.25 MB）是 AWS SDK v3 家族，而它只在「用户真的上传附件」时才会
 * 被执行，所以这个体积本身可以接受：实测整包 parse+compile 约 16 ms，VSIX 压缩后 698 KB，
 * 扩展激活时用户感受不到。
 *
 * 真正的风险不是这 2.5 MB，而是它**没有任何守卫**。扩展宿主是 esbuild 单文件 cjs 打包
 * （`bundle-extension.mjs`），只要有人在 `src/extension/` 里把
 * `await import('@aws-sdk/client-s3')` 改成顶层 import，这 1.25 MB 就会在每次激活时被
 * 求值，而且不会有任何单元测试变红 —— 这和前端首屏那次「562 kB 悄悄变胖」是同一种回归。
 *
 * 这里钉住两件事：谁的加载必须是懒的，以及整包允许多大。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const EXTENSION_SRC = join(ROOT, 'broca-vscode/src/extension')
const BUNDLE = join(ROOT, 'broca-vscode/dist/extension/activation.js')

// 当前 2.52 MB。留约 20% 余量，够正常增删功能，又能在「再翻一倍」时及时报警。
const BUNDLE_BUDGET = 3 * 1024 * 1024

/**
 * 判断一段源码里是否存在「运行时会求值」的 S3 SDK import。
 *
 * 纯类型 import（`import type {...}` 或全内联 `import { type X }`）会被 esbuild 整个擦除，
 * 不会进包，所以放行；只要有一个值级说明符（默认导入、命名空间导入、或内联 type 与值混用），
 * 整个 SDK 就会跟着进激活路径。
 */
function importsS3AtRuntime(source) {
  const statement = /^import\s+([\s\S]*?)\s+from\s+'@aws-sdk\/client-s3'/gm
  for (const [, clause = ''] of source.matchAll(statement)) {
    const specifiers = clause.trim()
    if (/^type\s/.test(specifiers)) continue
    const named = specifiers.startsWith('{') ? specifiers : null
    if (named === null) return true // 默认导入 / 命名空间导入
    const parts = named
      .slice(1, -1)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    if (!parts.every((part) => /^type\s/.test(part))) return true
  }
  return false
}

/** 扩展宿主的源文件（不含测试），测试文件不参与打包。 */
function extensionSources(dir = EXTENSION_SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return extensionSources(full)
    if (!/\.ts$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) return []
    return [{ path: relative(ROOT, full), source: readFileSync(full, 'utf8') }]
  })
}

describe('vscode 扩展主包体积', () => {
  it('only ever loads the S3 SDK lazily', () => {
    const offenders = extensionSources()
      // 运行时求值的值 import 会让 1.25 MB 的 SDK 在扩展激活时就被求值
      .filter(({ source }) => importsS3AtRuntime(source))
      .map(({ path }) => path)

    expect(offenders, `静态引入 S3 SDK 会让它进激活路径: ${offenders.join(', ')}`).toEqual([])
    // 真正的加载点在「用户上传附件」那一刻
    expect(readFileSync(join(EXTENSION_SRC, 'chatWebView.ts'), 'utf8')).toContain(
      "await import('@aws-sdk/client-s3')",
    )
  })

  // 体积断言依赖真实打包产物（`pnpm build:extension`，即 verify:build 的产出）；
  // 干净 checkout 里还没有它，那种情况下纪律由上面那条「必须懒加载」的守卫保证。
  it.skipIf(!existsSync(BUNDLE))('keeps the bundled extension under budget', () => {
    // 扩展宿主不做 code splitting：这个文件就是每次激活都要加载的全部代码
    const size = statSync(BUNDLE).size
    expect(size, `activation.js is ${(size / 1024 / 1024).toFixed(2)} MB`).toBeLessThan(
      BUNDLE_BUDGET,
    )
  })
})
