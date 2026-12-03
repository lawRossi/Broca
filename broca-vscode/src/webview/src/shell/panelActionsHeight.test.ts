/**
 * Phase 3 / Task 3.4 — **webview 镜像守卫：`#actions button` 高度 = 18px**。
 *
 * 同一块面板在两端高度一样，但**成因不同**，所以两端的守卫也必须分开写：
 *   - Web：`web-base.css` 给每个 `button` 兜底 `min-height: var(--broca-touch-min)`
 *     （32/44px），`UiPanel` 的 `min-height` 把它压回 18px —— 这一层只有真实浏览器
 *     测得到，证据在 `broca-web/frontend/e2e/visual/smoke.spec.ts`
 *     （`smoke: sidebar panel actions button stays 18px` 断 `boundingBox().height === 18`，
 *     `smoke: ui-panel follows the vscode-follow theme (webview mirror)` 断同一份主题 CSS 下的取值）。
 *   - webview：**不加载** `web-base.css`，没有任何触控兜底，18px 直接来自
 *     `--broca-panel-actions-height → --broca-control-height-sm → 18px` 这条声明链。
 *
 * jsdom 不解析 `var()`，也算不出布局，所以这里断的是**声明链**（与
 * `documentShell.test.ts` 同一种写法）：链断在任何一环，webview 的按钮高度就会变，
 * 而两端目视分不出来。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 读仓库内任意文件（`vscode` project 的 cwd 被 vitest-setup 切到 `broca-vscode/`）。 */
function readRepo(relative: string): string {
  const root = process.cwd().endsWith('broca-vscode') ? resolve(process.cwd(), '..') : process.cwd()
  return readFileSync(resolve(root, relative), 'utf8')
}

const UI_PANEL = readRepo('packages/ui/src/primitives/data/UiPanel.vue')
const TOKENS_CSS = readRepo('packages/ui/src/tokens/tokens.css')
const TOKENS_TS = readRepo('packages/ui/src/tokens/tokens.ts')

/** 取 `--name: value;` 的声明值（tokens.css 只在这里出现一次）。 */
function cssDeclaration(source: string, name: string): string | undefined {
  return new RegExp(`${name}\\s*:\\s*([^;]+);`, 'u').exec(source)?.[1]?.trim()
}

describe('webview 面板镜像：`#actions button` 高度', () => {
  it('resolves to 18px through the token chain (no 44px touch floor in the webview)', () => {
    // 1. UiPanel 的 actions 规则必须真的作用于插槽里的 button —— 用 `:deep()`，
    //    否则编译出的 scoped 选择器带的是本组件 scope id，插槽内容永远不匹配。
    expect(UI_PANEL).toMatch(
      /\.ui-panel__actions\s+:deep\(button\)\s*\{[^}]*min-height:\s*var\(--broca-panel-actions-height\)/,
    )
    // 2. 组件级 token → 基础 token → 具体取值。
    expect(cssDeclaration(TOKENS_CSS, '--broca-panel-actions-height')).toBe('var(--broca-control-height-sm)')
    expect(cssDeclaration(TOKENS_CSS, '--broca-control-height-sm')).toBe('18px')
    // 3. 名字也必须登记在 TOKEN_NAMES 里，否则 `verify-ui-tokens` 会报「未声明」。
    expect(TOKENS_TS).toContain("'broca-panel-actions-height'")
  })

  it('keeps the webview free of the Web-only 44px touch floor', () => {
    // webview 的样式底座是 `documentShell.css`；`web-base.css` 只属于浏览器端。
    // 一旦有人把它 import 进 webview，按钮/输入框会被整体放大 —— 这条会先红。
    // 只查真正的加载语句（注释里提到 web-base.css 是允许的，那是在解释为什么不用它）。
    expect(readRepo('broca-vscode/src/webview/src/shell/documentShell.css')).not.toMatch(/@import[^;]*web-base/u)
    expect(readRepo('broca-vscode/src/webview/src/main.ts')).not.toMatch(/(?:import|from)\s*['"][^'"]*web-base/u)
  })
})
