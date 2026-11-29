/**
 * 格式门禁自测：`format:all`（各包的 `format:check`）必须真的跑得起来、且配置与代码一致。
 *
 * 回归背景有两层：
 *   1. 两个 app 的 `.prettierrc` 长期写着 `trailingComma: "es5"`，代码却按 `"all"` 写
 *      （还大量手写「一行函数体」），`prettier --check` 在 34 (vscode) + 38 (web) 个文件
 *      上失败 —— 而 `format:check` 不在 `verify:static` 里，CI 一直绿，没人知道门禁是红的。
 *   2. `packages/*`（protocol / ui / features）此前**完全没有**格式化门禁与配置文件。
 *
 * 修复：配置收口到根 `.prettierrc`（两个 app 的副本删除）、`packages/*` 补 `format:check`、
 * 全量 `--write` 后把 `format:all` 接进 `verify:static`。本文件把这几件事钉住。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8')
const exists = (relative) => {
  try {
    read(relative)
    return true
  } catch {
    return false
  }
}

const rootPkg = () => JSON.parse(read('package.json'))
const pkg = (dir) => JSON.parse(read(`${dir}/package.json`))

/** 所有必须参与格式门禁的工作区包（与 pnpm-workspace.yaml 的 packages 对应）。 */
const GATED = ['packages/protocol', 'packages/ui', 'packages/features', 'broca-web/frontend', 'broca-vscode']

describe('format gate (prettier)', () => {
  it('配置只有根一份 `.prettierrc`，且与代码的实际写法一致（trailingComma: all）', () => {
    const config = JSON.parse(read('.prettierrc'))
    expect(config.trailingComma).toBe('all')
    expect(config.printWidth).toBe(120)
    expect(config.semi).toBe(false)
    expect(config.singleQuote).toBe(true)

    // 单一份配置：各包/各 app 不得再放一份副本（副本迟早跟根配置漂移）。
    for (const dir of GATED) {
      expect(exists(`${dir}/.prettierrc`), `${dir} 不应再有 .prettierrc`).toBe(false)
    }
  })

  it('每个工作区包都有 format:check（否则 format:all 会静默跳过它）', () => {
    for (const dir of GATED) {
      const script = pkg(dir).scripts?.['format:check']
      expect(script, `${dir} 缺 format:check`).toMatch(/prettier/)
      expect(script).toMatch(/src/)
    }
  })

  it('prettier 是根 devDependency（各包不再各自带一份版本）', () => {
    expect(rootPkg().devDependencies?.prettier).toBeTruthy()
  })

  it('format:all 由各包的 format:check 组成，并被 verify:static 串进去', () => {
    const scripts = rootPkg().scripts ?? {}
    expect(scripts['format:all']).toMatch(/-r --if-present format:check/)
    // 只把门禁做绿、不进 CI 等于没做：这里钉住 verify:static 会跑它。
    expect(scripts['verify:static']).toMatch(/format:all/)
  })

  it('源码级契约测试对格式化免疫（压空白后再比较，而不是断言某一行长什么样）', () => {
    for (const guardFile of [
      'broca-vscode/src/webview/src/shell/navTargets.test.ts',
      'broca-vscode/src/webview/src/app.wiring.test.ts',
    ]) {
      const guard = read(guardFile)
      expect(guard, `${guardFile} 缺 flat() 归一化`).toMatch(
        /const flat = \(source: string\) => source\.replace\(\/\\s\+\/g, ' '\)/,
      )
    }
  })
})
