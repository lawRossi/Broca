/**
 * Web 基础样式层（`web-base.css`）的源码级断言。
 *
 * 这份文件是 **Web-only** 的（由 `src/styles/index.css` 引入，VS Code webview 不加载），
 * 但它仍然消费 `@broca/ui` 的 token，且规则必须保持 `[data-broca-ui]` 前置条件：
 * Web 里还有非共享 UI 的存量区域，不能被这份 reset 连带重排。
 *
 * 断言落在规则文本上（jsdom 不跑真实样式表），改动规则时请同步更新这里；
 * `scripts/frontend/verify-ui-tokens.mjs` 在 `pnpm verify:arch` 里做同一组检查。
 */
/// <reference types="node" />
// Web 应用的 tsconfig 只带 `vite/client` 类型；这条测试要读源码文件，单独引入 node 类型。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** vitest 的 cwd 随入口变化（仓库根 / 包目录），两种都要能找到源码。 */
const BASE = process.cwd().endsWith('broca-web/frontend') ? process.cwd() : resolve(process.cwd(), 'broca-web/frontend')
const SOURCE = resolve(BASE, 'src/styles/web-base.css')
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const css = stripComments(readFileSync(SOURCE, 'utf8'))

describe('Web 基础样式层 web-base.css', () => {
  it('每条规则的每个选择器都带 [data-broca-ui] 前置条件', () => {
    for (const block of css.split('}')) {
      const brace = block.indexOf('{')
      if (brace < 0) continue
      const selectors = block.slice(0, brace).trim()
      if (!selectors) continue
      for (const selector of selectors.split(',')) {
        expect(selector).toContain(':where([data-broca-ui])')
      }
    }
  })

  it('触控尺寸走 token（桌面 32px / 粗指针 44px），不是写死的高度', () => {
    expect(css).toMatch(/:where\(\[data-broca-ui\]\)[\s\S]*min-height:\s*var\(--broca-touch-min/)
  })

  it('保留 `box-sizing: border-box` reset —— 共享组件在 Web 端依赖它', () => {
    expect(css).toMatch(/:where\(\[data-broca-ui\]\) \*[\s\S]*?box-sizing:\s*border-box/)
  })

  it('不被 VS Code webview 引用（两端样式层分开维护）', () => {
    // 只看真实引用（去掉注释后不应出现 web-base）——documentShell.css 的注释里会提到它，
    // 那正是在解释「这份 Web 基础层不进 webview」。
    const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const webviewSrc = resolve(BASE, '../../broca-vscode/src/webview/src')
    expect(stripCssComments(readFileSync(resolve(webviewSrc, 'shell/documentShell.css'), 'utf8'))).not.toContain(
      'web-base',
    )
    for (const file of ['main.ts', 'config.main.ts', 'crew.main.ts', 'create.main.ts']) {
      expect(readFileSync(resolve(webviewSrc, file), 'utf8')).not.toContain('web-base')
    }
  })
})
