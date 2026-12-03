/**
 * 回归守卫：webview 文档层重置（「chat 页面两侧黑边」）。
 *
 * 线上现象：VS Code 深色 IDE + Broca 浅色主题时，chat 页面左右各有一条黑边。
 * 根因：VS Code 往 webview 文档注入 `@layer vscode-default` 的默认样式，其中
 * `body { padding: 0 20px; background-color: transparent; }`；而我们的入口只重置了
 * `margin`，`#app` 因此左右各内缩 20px，缝隙里露出宿主 iframe 背后的
 * `--vscode-editor-background`（深色 → 看起来是黑边；垂直方向没有 padding，所以只在两侧）。
 *
 * 守卫分两层：
 *   1. 行为层：把 VS Code 默认样式（置前）与 `shell/documentShell.css`（置后）一起塞进
 *      jsdom，断言 body 最终左右 padding 是 0 —— 谁把 `padding: 0` 删掉都会红。
 *   2. 源码层：三个入口（chat / config / crew）共用同一份文档层样式，不允许各自再写一份
 *      （此前的 bug 正是「各写一份、只有一份升级」导致的漂移）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

/** 读取仓库内任意文件（与 Web 对齐的断言用）。 */
function readRepo(relative: string): string {
  const root = process.cwd().endsWith('broca-vscode') ? resolve(process.cwd(), '..') : process.cwd()
  return readFileSync(resolve(root, relative), 'utf8')
}

function read(relative: string): string {
  const root = process.cwd().endsWith('broca-vscode') ? process.cwd() : resolve(process.cwd(), 'broca-vscode')
  return readFileSync(resolve(root, relative), 'utf8')
}

const DOCUMENT_SHELL = read('src/webview/src/shell/documentShell.css')

/** VS Code 注入 webview 文档的默认样式（节选自 `pre/index.html` 的 `_defaultStyles`）。 */
const VSCODE_DEFAULT_STYLES = `
  html { scrollbar-color: var(--vscode-scrollbarSlider-background) var(--vscode-editor-background); }
  body {
    overscroll-behavior-x: none;
    background-color: transparent;
    color: #cccccc;
    margin: 0;
    padding: 0 20px;
  }
`

function inject(css: string, id: string): void {
  const style = document.createElement('style')
  style.id = id
  style.textContent = css
  document.head.appendChild(style)
}

describe('webview 文档层重置抵消 VS Code 的 body padding', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = '<div id="app"></div>'
    document.body.removeAttribute('style')
  })

  it('两个入口注入顺序下，左右 padding 都归零（黑边的直接成因）', () => {
    // 顺序与真实 webview 一致：宿主默认样式先到，我们的样式后到。
    inject(VSCODE_DEFAULT_STYLES, '_defaultStyles')
    inject(DOCUMENT_SHELL, 'broca-document-shell')

    const computed = getComputedStyle(document.body)
    expect(computed.paddingLeft).toBe('0px')
    expect(computed.paddingRight).toBe('0px')
    expect(computed.margin).toBe('0px')
  })

  it('只有宿主默认样式时确实会内缩 20px（说明这条守卫真的在测黑边成因）', () => {
    // 反向断言：去掉我们的重置就必须复现 20px 内缩，否则上面的用例是假绿。
    inject(VSCODE_DEFAULT_STYLES, '_defaultStyles')
    expect(getComputedStyle(document.body).paddingLeft).toBe('20px')
  })

  it('文档底色跟 Broca 主题 token 走，且 token 声明保证随 bundle 一起加载（首帧不割裂）', () => {
    // 行为层断不了 var()（jsdom 不解析自定义属性），退回源码契约：
    // 使用 `--broca-color-bg`（applyTheme / 首帧注入写在 <html data-broca-theme> 上）。
    //
    // 为什么现在**不再**带 `var(--vscode-editor-background, …)` 兜底（style-contract 计划 D1）：
    // 兜底是死代码里最危险的那一类 —— 它让「token 没加载」和「token 拼错」都静默降级成
    // 一个看似合理的 IDE 色，于是真正的回归没人发现。声明保证由下面两条断言守住：
    // tokens.css 一定随 `@broca/ui` 进入 webview 的同一个 CSS bundle（Vite 单产物，
    // 首帧绘制前已解析完），所以 `var(--broca-color-bg)` 必然有值。
    expect(DOCUMENT_SHELL).toMatch(/background:\s*var\(--broca-color-bg\)/)
    expect(DOCUMENT_SHELL, 'no dead fallback: values live only in tokens.css / themes (D1)').not.toMatch(
      /var\(--broca-color-bg,/,
    )
    // 文字颜色同理：VS Code 默认给的是 `--vscode-editor-foreground`，
    // Broca 主题是浅色而 IDE 是深色时会变成浅字压浅底。
    expect(DOCUMENT_SHELL).toMatch(/color:\s*var\(--broca-color-fg\)/)
    // 声明链：webview 引 `@broca/ui`（→ tokens/index.ts → tokens.css），
    // 且该 CSS 声明写在 `:root` 上 —— 这是「无 fallback 也安全」的前提。
    expect(read('src/webview/src/platform/feedback.ts')).toMatch(/from '@broca\/ui'/)
    expect(readRepo('packages/ui/src/tokens/index.ts')).toMatch(/import '\.\/tokens\.css'/)
    expect(readRepo('packages/ui/src/tokens/tokens.css')).toMatch(/:root\s*\{[\s\S]*--broca-color-bg:/)
  })
})

describe('三个 webview 入口共用同一份文档层样式', () => {
  it('由 createWebviewApp 所在的 platform 装配点统一 import', () => {
    const platform = read('src/webview/src/platform/index.ts')
    expect(platform).toMatch(/import '\.\.\/shell\/documentShell\.css'/)
    // 三个入口都必须走 createWebviewApp，否则 import 覆盖不到。
    for (const entry of ['main.ts', 'config.main.ts', 'crew.main.ts']) {
      expect(read(`src/webview/src/${entry}`)).toMatch(/createWebviewApp\(/)
    }
  })

  it('入口 SFC 不再各自声明 html/body/#app 规则（漂移来源）', () => {
    for (const app of ['App.vue', 'ConfigApp.vue', 'CrewApp.vue']) {
      const source = read(`src/webview/src/${app}`)
      expect(source, `${app} 不应再自带文档层重置`).not.toMatch(/html\s*,\s*body\s*,\s*#app\s*\{/)
      expect(source, `${app} 不应再自带 body 规则`).not.toMatch(/^\s*body\s*\{/m)
    }
  })
})

describe('页面留白由宿主自己负责（与 Web `.broca-view` 对齐）', () => {
  // 修黑边时把 body padding 清零，等于顺手拿掉了 VS Code 白送的 20px 页面留白。
  // Web 端每个页面的留白来自 `views/*.vue` 的 `.broca-view { padding: var(--broca-space-3) }`，
  // 所以 VS Code 的非聊天屏必须自己补上同样的留白，否则标题会贴面板边缘。
  const webView = readRepo('broca-web/frontend/src/views/Crews.vue')

  it('Web 端的页面留白基线没有变（对齐基准）', () => {
    expect(webView).toMatch(/\.broca-view \{\s*padding: var\(--broca-space-3\);/)
  })

  it('聊天屏之外的 VS Code 屏幕保留同样的页面留白', () => {
    const app = read('src/webview/src/App.vue')
    expect(app).toMatch(/\.broca-vscode-pane \{[^}]*padding: var\(--broca-space-3\);[^}]*\}/)
    for (const shell of ['CrewApp.vue', 'ConfigApp.vue']) {
      const source = read(`src/webview/src/${shell}`)
      expect(source, `${shell} 需要页面容器`).toMatch(/<div class="broca-vscode-page">/)
      expect(source, `${shell} 需要页面留白`).toMatch(/\.broca-vscode-page \{\s*padding: var\(--broca-space-3\);/)
    }
  })
})
