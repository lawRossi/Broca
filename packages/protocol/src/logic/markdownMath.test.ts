import { describe, expect, test } from 'vitest'
import { renderMarkdown } from './markdown.ts'

/**
 * LaTeX 公式分词的回归表（渲染在 `@broca/features` 的 `mathHydration` 里测）。
 *
 * 这里锁住三件事：
 *   1. 四种写法都要被识别成占位元素 `<broca-math>`（行内 / display）；
 *   2. TeX 源码不能被 marked 的转义规则改坏（`\,`、`\(` 掉反斜杠）；
 *   3. `$` 不能把普通文本吃掉（金额、代码里的 `$`）。
 */
describe('LaTeX 公式分词', () => {
  const countMath = (html: string) => (html.match(/<broca-math /g) ?? []).length

  test('行内 $…$ 变成 inline 占位元素，TeX 原样保留', () => {
    const html = renderMarkdown('质能方程 $E = mc^2$ 表明')
    expect(countMath(html)).toBe(1)
    expect(html).toContain('data-tex="E = mc^2"')
    expect(html).toContain('data-display="0"')
    // 前后普通文本必须保留
    expect(html).toContain('质能方程')
    expect(html).toContain('表明')
  })

  test('块级 $$…$$ 变成 display 占位元素，且 `breaks` 不会把公式拆成 <br>', () => {
    const html = renderMarkdown('推导：\n\n$$\n\\int_0^1 x^2 \\, dx\n$$\n\n完成')
    expect(countMath(html)).toBe(1)
    expect(html).toContain('data-display="1"')
    expect(html).toContain('<p>推导：</p>')
    expect(html).toContain('<p>完成</p>')
    expect(html).not.toMatch(/\$\$<br/)
  })

  test('单行 $$…$$ 也按 display 公式处理', () => {
    const html = renderMarkdown('$$\na^2 + b^2 = c^2\n$$')
    expect(html).toContain('data-display="1"')
    expect(html).toContain('data-tex="a^2 + b^2 = c^2"')
  })

  test('LaTeX 括号定界符 \\(…\\) 与 \\[…\\] 生效', () => {
    const html = renderMarkdown('分词 \\frac{a}{b} 与 \\(\\frac{a}{b}\\) 以及 \\[a^2+b^2\\]')
    expect(countMath(html)).toBe(2)
    expect(html).toContain('data-tex="\\frac{a}{b}"')
    expect(html).toContain('data-display="1"')
    // `\(` `\)` 不能退化成普通括号（marked escape 规则的行为）
    expect(html).not.toContain('(\\frac{a}{b})')
  })

  test('「反斜杠 + 标点」的 TeX 命令不丢反斜杠', () => {
    const html = renderMarkdown('$a\\,b\\;c$')
    expect(html).toContain('data-tex="a\\,b\\;c"')
    // 修 bug 前这里会变成 `a,b;c` 这样的普通文本
    expect(html).not.toContain('$a,b;c$')
  })

  test('金额里的 $ 不会被当成公式', () => {
    for (const source of ['价格 $100 与 $200', '$5 到 $10 的区间', 'a $ b $ c']) {
      const html = renderMarkdown(source)
      expect(countMath(html)).toBe(0)
      expect(html).toContain('$')
    }
  })

  test('行内代码与围栏代码块里的公式源码保持原样', () => {
    const inline = renderMarkdown('用 `$E=mc^2$` 表示')
    expect(inline).toContain('<code>$E=mc^2$</code>')
    expect(countMath(inline)).toBe(0)

    const fenced = renderMarkdown('```latex\n$$\n\\frac{a}{b}\n$$\n```')
    expect(fenced).toContain('language-latex')
    expect(fenced).toContain('\\frac{a}{b}')
    expect(countMath(fenced)).toBe(0)
  })

  test('TeX 源码在属性与内容里都做过 HTML 转义', () => {
    const html = renderMarkdown('$a<b$')
    expect(html).toContain('data-tex="a&lt;b"')
    expect(html).toContain('>a&lt;b</broca-math>')
    // 不得出现未转义的尖括号（那会被 sanitizer 当成标签）
    expect(html).not.toContain('a<b')
  })

  test('公式与其它 markdown 混排（列表内、加粗内）仍然正常', () => {
    const html = renderMarkdown('- 第 1 条 $a^2$\n- 第 2 条 **$b^2$**')
    expect(countMath(html)).toBe(2)
    expect(html).toContain('<li>')
    expect(html).toContain('<strong>')
  })

  test('渲染器本身不引入 KaTeX（公式 JS 由客户端惰性加载）', () => {
    const html = renderMarkdown('$x$ 与 $$y$$')
    expect(countMath(html)).toBe(2)
    expect(html).not.toContain('class="katex"')
  })
})
