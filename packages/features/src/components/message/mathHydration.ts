/**
 * LaTeX 公式的客户端水合（KaTeX 惰性加载）。
 *
 * 分工：
 *  - `@broca/protocol` 的 `renderMarkdown()` 只把公式分词成占位元素
 *    `<broca-math data-tex data-display>`，元素内容是转义后的 TeX 源码；
 *  - 这里在 DOM 挂载 / 更新之后，把占位元素替换成 KaTeX 渲染出的排版 DOM。
 *
 * 为什么不在渲染器里直接渲染：KaTeX 压缩后约 270 kB。静态 import 会挤进 Web 首屏
 * chunk，`scripts/frontend/__tests__/bundle-budget.test.mjs` 的首屏预算（500 kB）
 * 会立刻变红，而绝大多数消息里根本没有公式。改成 `import('katex')` 之后 KaTeX 是
 * 独立 chunk，只有第一次出现公式时才下载。
 *
 * 降级行为：
 *  - KaTeX 还没下载完 → 用户看到占位元素里的 TeX 源码（+ 等宽字体，见宿主 CSS）；
 *  - KaTeX 下载失败 / 渲染抛错 → 保持源码不做替换，消息其余部分照常可读。
 *
 * 安全：KaTeX 以 `trust: false` 运行，`\href` / `\htmlClass` / `\includegraphics`
 * 这类能注入 HTML 的命令会被降级成红字报错；`throwOnError: false` 让写错的公式
 * 只坏掉自己那一小段。渲染结果直接写进占位元素，不再经过 `renderMarkdown()` 的
 * sanitizer（KaTeX 画根号/重音要用 `<svg>`，sanitizer 会整体剥掉）。
 */
import type { ObjectDirective } from 'vue'

type KatexModule = {
  renderToString: (
    tex: string,
    options: { displayMode?: boolean; throwOnError?: boolean; strict?: string; trust?: boolean },
  ) => string
}

/** 占位元素里还没被渲染的那些。`data-math-ready` 用来避免重复渲染。 */
const PENDING_SELECTOR = 'broca-math[data-tex]:not([data-math-ready])'

let katexModule: Promise<KatexModule> | null = null

/** KaTeX 单例加载：并发调用共享同一个 Promise，失败后可重试。 */
function loadKatex(): Promise<KatexModule> {
  katexModule ??= import('katex')
    .then((mod) => ((mod as { default?: KatexModule }).default ?? mod) as KatexModule)
    .catch((error) => {
      katexModule = null
      throw error
    })
  return katexModule
}

const KATEX_OPTIONS = {
  throwOnError: false,
  strict: 'ignore',
  trust: false,
} as const

/**
 * 把 `root` 下所有未渲染的公式占位元素渲染成 KaTeX DOM。
 *
 * 幂等：已渲染的元素带 `data-math-ready`，不会重复渲染；`v-html` 换掉内容后
 * 新出现的是「干净」占位元素，下一轮 `updated()` 会自动接上。
 */
export async function hydrateMath(root: ParentNode): Promise<void> {
  if (typeof root.querySelector !== 'function' || !root.querySelector(PENDING_SELECTOR)) return

  let katex: KatexModule
  try {
    katex = await loadKatex()
  } catch (error) {
    // 加载失败就保留 TeX 源码（比抛进渲染流程好：一条消息的公式不该毁掉整屏）
    console.error('KaTeX load failed, keeping LaTeX source:', error)
    return
  }

  for (const element of Array.from(root.querySelectorAll<HTMLElement>(PENDING_SELECTOR))) {
    // 异步等待期间元素可能已经被替换掉（消息重渲染 / 会话切换）
    if (!element.isConnected || element.hasAttribute('data-math-ready')) continue
    const tex = element.dataset.tex?.trim()
    if (!tex) continue
    try {
      element.innerHTML = katex.renderToString(tex, {
        ...KATEX_OPTIONS,
        displayMode: element.dataset.display === '1',
      })
    } catch (error) {
      console.error('KaTeX rendering error:', error)
    }
    // 无论成功还是失败都标记，避免同一条坏公式每帧重试
    element.setAttribute('data-math-ready', '1')
  }
}

/**
 * 与 `v-html` 配对的指令：`<div v-html="html" v-math />`。
 *
 * `mounted` 覆盖首次渲染，`updated` 覆盖流式追加（`v-html` 换内容后旧的已渲染
 * DOM 会一起被换掉，所以每一轮都要重新水合）。
 */
export const vMath: ObjectDirective<HTMLElement> = {
  mounted(element) {
    void hydrateMath(element)
  },
  updated(element) {
    void hydrateMath(element)
  },
}
