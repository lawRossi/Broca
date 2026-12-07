import { expect, test } from 'vitest'
import { renderMarkdown } from './markdown.ts'

test('keeps raw HTML inside fenced code blocks verbatim', () => {
  const html = renderMarkdown('```html\n<button onclick="alert(1)">hi</button>\n```')
  expect(html).toContain('<code class="language-html">')
  expect(html).toContain('&lt;button onclick=&quot;alert(1)&quot;&gt;hi&lt;/button&gt;')
  expect(html).not.toContain('<button')
})

test('does not truncate URLs or text that merely contain javascript-like words', () => {
  const html = renderMarkdown('see https://example.com/JavaScript:tutorial and JavaScript: notes')
  expect(html).toContain('href="https://example.com/JavaScript:tutorial"')
  expect(html).toContain('https://example.com/JavaScript:tutorial</a>')
  expect(html).toContain('JavaScript: notes')
  expect(html).not.toContain('href="https://example.com/tutorial"')
})

test('keeps event-handler-like text in plain text nodes', () => {
  const html = renderMarkdown('the flag is --onclick=noop and < b')
  expect(html).toContain('the flag is --onclick=noop and &lt; b')
})

test('leaves literal angle brackets inside raw HTML text nodes alone', () => {
  const html = renderMarkdown('<code class="language-js">if (a < b) {}</code>')
  expect(html).toContain('if (a < b) {}')
  expect(html).toContain('<code class="language-js">')
})

test('blocks svg onload payloads', () => {
  // Raw HTML block: marked passes the tag through, so the sanitizer must drop it.
  const raw = renderMarkdown('<svg onload="alert(1)"></svg>')
  expect(raw).not.toMatch(/<svg/i)
  expect(raw).not.toMatch(/onload/i)

  // Self-closing variant: either dropped as a tag or already escaped into a text node,
  // but never a live tag with an event handler.
  const inline = renderMarkdown('<svg/onload=alert(1)>')
  expect(inline).not.toMatch(/<svg/i)
  expect(inline).not.toMatch(/<[^>]*\son\w+\s*=/i)
})

test('strips script and iframe elements while keeping surrounding content', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n<iframe src="https://evil"></iframe>\n\nafter')
  expect(html).not.toContain('<script')
  expect(html).not.toContain('alert(1)')
  expect(html).not.toContain('<iframe')
  expect(html).toContain('after')
})

test('drops inline event handlers from raw HTML but keeps the element', () => {
  const html = renderMarkdown('<img src="x" onerror="alert(1)">')
  expect(html).not.toMatch(/onerror/i)
  expect(html).toContain('<img src="x"')
})

test('neutralises javascript: URLs in links and images', () => {
  const html = renderMarkdown('[link](javascript:alert(2))\n\n![img](javascript:alert(3))')
  expect(html).not.toContain('javascript:')
  expect(html).toContain('<a>link</a>')
  expect(html).toContain('alt="img"')
})

test('keeps a lone tilde literal instead of turning it into strikethrough', () => {
  // Only `~~text~~` is GFM strikethrough. A single `~` shows up in everyday text
  // (POSIX paths, ranges, approximations) and must never be paired into <del>.
  const samples = ['路径 ~/Broca 与 ~/tmp', '耗时 1~2 天 ~ 大约', 'pipe ~ stdout ~ stderr', 'a~b~c']
  for (const source of samples) {
    const html = renderMarkdown(source)
    expect(html).not.toContain('<del>')
    expect(html).toContain(source)
  }
})

test('still renders strikethrough for the double-tilde form', () => {
  expect(renderMarkdown('a ~~gone~~ b')).toContain('<del>gone</del>')
  expect(renderMarkdown('~~two words~~')).toContain('<del>two words</del>')
  // Inline formatting inside the deleted span must still be parsed.
  expect(renderMarkdown('~~**bold** gone~~')).toContain('<del><strong>bold</strong> gone</del>')
  // Unbalanced delimiters and code spans keep their literal text.
  expect(renderMarkdown('~~unclosed')).not.toContain('<del>')
  expect(renderMarkdown('`a~b~c`')).toContain('<code>a~b~c</code>')
})

test('still renders ordinary markdown', () => {
  const html = renderMarkdown('# Title\n\n- one\n- two\n\n`code`')
  expect(html).toContain('<h1>Title</h1>')
  expect(html).toContain('<li>one</li>')
  expect(html).toContain('<code>code</code>')
  expect(renderMarkdown('')).toBe('')
})
