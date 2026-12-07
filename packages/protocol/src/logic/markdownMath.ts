/**
 * LaTeX 公式：分词在这里，渲染在客户端（KaTeX 惰性加载）。
 *
 * 现在消息正文只走 marked + GFM：`$E=mc^2$` 会被当普通文本原样显示，而且
 * marked 的转义规则会吃掉「反斜杠 + 标点」的 TeX 命令（`\,` → `,`、`\(` → `(`），
 * 于是公式不仅不渲染，还被静默改错。这里补两层分词：
 *
 *  - `mathBlock`：行首 `$$ … $$` / `\[ … \]`（可跨行），display 模式；
 *  - `mathInline`：行内 `$ … $`、`\( … \)`（inline）、`$$ … $$`、`\[ … \]`（display）。
 *
 * 两个关键约束：
 *
 *  1. **分词必须先于 marked 的 escape/text 规则**。marked 的扩展分词器在每个位置
 *     先于内置分词器执行，且 `\(`、`\,` 只在走到 escape 规则时才会掉反斜杠，
 *     所以只要扩展命中，TeX 源码就能原样保留。
 *  2. **`$` 不能把普通文本吃掉**。行内公式沿用 remark-math / pandoc 的判据：
 *     开定界符后不能是空白，闭定界符前不能是空白、后不能是数字。于是
 *     「价格 $100 与 $200」、「`a$b$c`」这类文本保持原样。
 *
 * **只产出占位元素 `<broca-math data-tex data-display>`，不在这里渲染。**
 * KaTeX 压缩后约 270 kB，静态 import 会把它塞进 Web 首屏 chunk
 * （`scripts/frontend/__tests__/bundle-budget.test.mjs` 会立刻变红）。由
 * `@broca/features` 的 `hydrateMath()` 在 DOM 挂载后按需 `import('katex')` 填充，
 * 占位元素里的 TeX 源码就是加载期间的可见降级内容。
 */
import type { TokenizerAndRendererExtension, Tokens } from 'marked'

/** 行首（至多 3 个空格缩进）的 `$$ … $$`，块级 display 公式。 */
const BLOCK_DOLLAR = /^ {0,3}\$\$[ \t]*\n?([\s\S]+?)\n? {0,3}\$\$[ \t]*(?=\n|$)/

/** 行首（至多 3 个空格缩进）的 `\[ … \]`，块级 display 公式。 */
const BLOCK_BRACKET = /^ {0,3}\\\[[ \t]*\n?([\s\S]+?)\n? {0,3}\\\][ \t]*(?=\n|$)/

/**
 * 行内判据（三处 `(?<!…)` / `(?!…)` 都是防误伤的必要条件）：
 * - 开定界符后 `(?![\s$])`：不能是空白（`$ 100` 不是公式），也不能是 `$`（那是 display）；
 * - 内容里 `\\.` 放行转义，`[^\\$\n]` 禁止嵌套 `$` 与跨行；
 * - 闭定界符前 `(?<!\s)`：`$a $` 不是公式；
 * - 闭定界符后 `(?![\d$])`：`$100 … $200` 这种金额不会被配对。
 */
const INLINE_DISPLAY = /^\$\$(?![\s$])((?:\\.|[^\\$\n])*?)(?<!\s)\$\$(?![\d$])/
const INLINE_DOLLAR = /^\$(?![\s$])((?:\\.|[^\\$\n])*?)(?<!\s)\$(?![\d$])/
const INLINE_PAREN = /^\\\((?=\S)((?:\\.|[^\\\n])*?)(?<!\s)\\\)/
const INLINE_BRACKET = /^\\\[(?=\S)((?:\\.|[^\\\n])*?)(?<!\s)\\\]/

/** 占位元素名。`@broca/features` 的 `hydrateMath()` 按这个标签找。 */
export const MATH_ELEMENT_TAG = 'broca-math'

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * 占位元素。TeX 同时写进 `data-tex`（水合时读）和元素内容（水合前的可见降级）。
 * 两者都过一遍 HTML 转义，之后还会再被 sanitizer 扫一次（标签与属性都在白名单内）。
 */
function mathPlaceholder(source: string, display: boolean): string {
  const tex = source.trim()
  if (!tex) return ''
  const escaped = escapeAttribute(tex)
  return `<${MATH_ELEMENT_TAG} data-tex="${escaped}" data-display="${display ? '1' : '0'}">${escaped}</${MATH_ELEMENT_TAG}>`
}

const mathBlock: TokenizerAndRendererExtension = {
  name: 'mathBlock',
  level: 'block',
  start(src) {
    // paragraph 分词器靠这个索引在公式行前截断，否则 `text\n$$x$$` 会被吞成一个段落。
    const match = /^ {0,3}(?:\$\$|\\\[)/m.exec(src)
    return match ? match.index : undefined
  },
  tokenizer(src) {
    const match = BLOCK_DOLLAR.exec(src) ?? BLOCK_BRACKET.exec(src)
    if (!match) return undefined
    return { type: 'mathBlock', raw: match[0], text: match[1] ?? '' }
  },
  renderer(token: Tokens.Generic) {
    return mathPlaceholder(String(token.text ?? ''), true)
  },
}

const mathInline: TokenizerAndRendererExtension = {
  name: 'mathInline',
  level: 'inline',
  start(src) {
    const index = src.search(/\$|\\\(|\\\[/)
    return index === -1 ? undefined : index
  },
  tokenizer(src) {
    const display = INLINE_DISPLAY.exec(src)
    if (display) return { type: 'mathInline', raw: display[0], text: display[1] ?? '', display: true }

    const inline = INLINE_DOLLAR.exec(src)
    if (inline) return { type: 'mathInline', raw: inline[0], text: inline[1] ?? '' }

    const bracket = INLINE_BRACKET.exec(src)
    if (bracket) return { type: 'mathInline', raw: bracket[0], text: bracket[1] ?? '', display: true }

    const paren = INLINE_PAREN.exec(src)
    if (paren) return { type: 'mathInline', raw: paren[0], text: paren[1] ?? '' }

    return undefined
  },
  renderer(token: Tokens.Generic) {
    return mathPlaceholder(String(token.text ?? ''), token.display === true)
  },
}

export const mathExtensions: TokenizerAndRendererExtension[] = [mathBlock, mathInline]
