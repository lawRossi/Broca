/**
 * 公式水合的回归表。
 *
 * 需求链条：`renderMarkdown()` 只产出 `<broca-math>` 占位元素（首屏体积预算不允许
 * 静态引入 KaTeX），真正的排版由 `hydrateMath()` 在 DOM 挂载后按需 `import('katex')`
 * 完成。这里逐条锁住「用户最终看到什么」：
 *
 *   1. 水合后占位元素里出现 KaTeX 的排版 DOM（含 `<svg>` 根号/重音 —— 它们正是
 *      不能走 sanitizer 回填的原因）；
 *   2. 水合是幂等的，`v-html` 换内容后会重新水合（流式追加场景）；
 *   3. KaTeX 以 `trust: false` 运行，`\href` / `\htmlClass` 这类注入命令必须失效；
 *   4. 写错的公式只坏掉自己。
 */
import { describe, expect, test } from 'vitest'
import { renderMarkdown } from '@broca/protocol'
import { hydrateMath, vMath } from './mathHydration.ts'

/** 造一个承载 `renderMarkdown()` 输出的容器（等价于用了 `v-math` 的 `v-html` 宿主）。 */
function mount(markdown: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = renderMarkdown(markdown)
  document.body.appendChild(host)
  return host
}

describe('hydrateMath', () => {
  test('把行内公式占位元素渲染成 KaTeX DOM', async () => {
    const host = mount('质能方程 $E = mc^2$ 表明')
    expect(host.querySelector('broca-math')?.getAttribute('data-math-ready')).toBeNull()

    await hydrateMath(host)

    const math = host.querySelector('broca-math')!
    expect(math.getAttribute('data-math-ready')).toBe('1')
    expect(math.querySelector('.katex')).not.toBeNull()
    expect(math.querySelector('.katex-mathml')).not.toBeNull()
    // 占位期间的源码文本必须被替换掉
    expect(math.textContent).not.toBe('E = mc^2')
    expect(host.textContent).toContain('质能方程')
  })

  test('块级公式渲染为 display 模式', async () => {
    const host = mount('$$\na^2 + b^2 = c^2\n$$')
    await hydrateMath(host)
    expect(host.querySelector('broca-math .katex-display')).not.toBeNull()
  })

  test('根号 / 重音的 KaTeX <svg> 字形能存活（不走 sanitizer）', async () => {
    for (const markdown of ['$\\sqrt{2}$', '$\\widehat{x}$']) {
      const host = mount(markdown)
      await hydrateMath(host)
      const math = host.querySelector('broca-math')!
      expect(math.innerHTML).toContain('<svg')
      expect(math.innerHTML).toContain('<path')
      host.remove()
    }
  })

  test('幂等：重复调用不会重渲染已完成的元素', async () => {
    const host = mount('$x$')
    await hydrateMath(host)
    const first = host.querySelector('broca-math')!.innerHTML

    await hydrateMath(host)
    expect(host.querySelector('broca-math')!.innerHTML).toBe(first)
  })

  test('v-html 换内容后重新水合（流式追加会换掉整段 DOM）', async () => {
    const host = mount('前 $a$')
    await hydrateMath(host)
    expect(host.querySelector('broca-math .katex')).not.toBeNull()

    // 模拟流式追加：内容变了，占位元素是新的、没有 data-math-ready
    host.innerHTML = renderMarkdown('前 $a$ 后 $b$')
    await hydrateMath(host)
    const maths = host.querySelectorAll('broca-math')
    expect(maths.length).toBe(2)
    for (const math of Array.from(maths)) {
      expect(math.getAttribute('data-math-ready')).toBe('1')
      expect(math.querySelector('.katex')).not.toBeNull()
    }
    host.remove()
  })

  test('没有公式时直接返回，不加载 KaTeX', async () => {
    const host = document.createElement('div')
    host.innerHTML = renderMarkdown('纯文本，没有公式')
    await expect(hydrateMath(host)).resolves.toBeUndefined()
    expect(host.querySelector('broca-math')).toBeNull()
  })

  test('注入类命令仍然被 KaTeX 的 trust:false 挡住', async () => {
    const host = mount('$\\href{javascript:alert(1)}{x}$ 与 $\\htmlClass{evil}{y}$')
    await hydrateMath(host)

    expect(host.innerHTML).not.toContain('<a ')
    expect(host.innerHTML).not.toContain('href="javascript:')
    expect(host.innerHTML).not.toContain('class="evil"')
    host.remove()

    const text = mount('$\\text{<img src=x onerror=alert(1)>}$')
    await hydrateMath(text)
    expect(text.querySelector('broca-math img')).toBeNull()
    expect(text.querySelector('broca-math')!.innerHTML).toContain('&lt;img')
    text.remove()
  })

  test('写错的公式只坏掉自己，占位元素仍被标记为完成', async () => {
    const host = mount('前 $\\notacommand$ 后')
    await hydrateMath(host)

    const math = host.querySelector('broca-math')!
    expect(math.getAttribute('data-math-ready')).toBe('1')
    // KaTeX 的报错颜色，证明它渲染的是「错误提示」而不是空白
    expect(math.innerHTML).toContain('#cc0000')
    expect(host.textContent).toContain('前')
    expect(host.textContent).toContain('后')
    host.remove()
  })

  test('指令在 mounted / updated 两个时机都能接上（v-html 的两种更新路径）', async () => {
    expect(typeof vMath.mounted).toBe('function')
    expect(typeof vMath.updated).toBe('function')

    const host = mount('$a$')
    ;(vMath.mounted as (el: HTMLElement) => void)(host)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.querySelector('broca-math .katex')).not.toBeNull()
    host.remove()
  })
})
