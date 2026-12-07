import { marked } from 'marked'
import { mathExtensions } from './markdownMath.ts'

marked.setOptions({ breaks: true, gfm: true })

// LaTeX：`$$…$$` / `$…$` / `\(…\)` / `\[…\]` 交给 KaTeX。分词器注册在任何人调用
// `renderMarkdown()` 之前，且扩展在 marked 内置 escape/text 规则之前执行，所以
// `\,`、`\(` 这类「反斜杠 + 标点」不会被当成转义吃掉。
marked.use({ extensions: mathExtensions })

/**
 * GFM only defines `~~text~~` as strikethrough, but marked's tokenizer accepts a
 * single tilde pair too, so ordinary prose — `a~b~c`, `1~2 天`, two `~/path`
 * occurrences in one line — silently turns into `<del>` spans. Shadow the `del`
 * tokenizer with one that requires the double-tilde form; a lone `~` then falls
 * through to the plain-text rule and is rendered literally.
 */
const STRIKETHROUGH = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?!~)/

marked.use({
  tokenizer: {
    del(src: string) {
      const match = STRIKETHROUGH.exec(src)
      if (!match) return undefined
      const text = match[1] ?? ''
      return { type: 'del', raw: match[0], text, tokens: this.lexer.inlineTokens(text) }
    },
  },
})

/**
 * Elements that must never survive rendering. Their tags — and, for container
 * elements, everything between the opening and closing tag — are dropped.
 */
const BLOCKED_ELEMENTS = [
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'style',
  'link',
  'meta',
  'base',
  'noscript',
  'template',
]

const BLOCKED_ELEMENT_SET = new Set(BLOCKED_ELEMENTS)

/** Attributes that are dropped whatever their value looks like. */
const BLOCKED_ATTRIBUTES = new Set(['srcdoc', 'dynsrc', 'lowsrc'])

/** Attributes whose value is interpreted as a URL and therefore scheme-checked. */
const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'srcset',
  'action',
  'formaction',
  'poster',
  'background',
  'cite',
  'data',
  'ping',
  'longdesc',
  'usemap',
  'profile',
  'manifest',
  'codebase',
  'classid',
  'xlink:href',
])

/** Elements without children, so they are emitted self-closed. */
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/**
 * Splits rendered HTML into text nodes (even indexes) and tag tokens (odd
 * indexes). A `<` only opens a token when something tag-like follows it, so a
 * bare `<` inside a text node is never mistaken for markup.
 */
const TOKEN_PATTERN = /(<!--[\s\S]*?-->|<(?=[a-zA-Z/!?])[^>]*>)/g

/** `name`, `name=value`, `name="value"`, `name='value'` — one attribute at a time. */
const ATTRIBUTE_SOURCE = '([^\\s"\'<>/=]+)(?:\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>`]+)))?'

/** `<tag ...>`, `</tag>` or `<tag ... />` with the surrounding angle brackets removed. */
const TAG_PATTERN = /^\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:._-]*)([\s\S]*)$/

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  colon: ':',
  gt: '>',
  lpar: '(',
  lt: '<',
  newline: '\n',
  quot: '"',
  rpar: ')',
  sol: '/',
  tab: '\t',
}

const DANGEROUS_STYLE = /expression\s*\(|behaviou?r\s*:|-moz-binding|javascript:|vbscript:|url\s*\(\s*['"]?\s*data:/i

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp)[;,]/i

/** Decodes just enough entities to make scheme checks reliable (e.g. `&#106;avascript:`). */
function decodeEntities(value: string): string {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity
  })
}

/** True when a URL attribute value points at an executable/dangerous scheme. */
function isDangerousUrl(raw: string): boolean {
  const normalized = decodeEntities(raw)
    .replace(/[\u0000-\u0020\u007f-\u009f\u00a0]/g, '')
    .toLowerCase()
  if (!normalized) return false
  if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:')) return true
  if (normalized.startsWith('data:')) return !SAFE_DATA_IMAGE.test(normalized)
  return false
}

function isDangerousStyle(raw: string): boolean {
  return DANGEROUS_STYLE.test(decodeEntities(raw))
}

/**
 * Rebuilds the attribute list of a single tag, dropping event handlers and any
 * attribute carrying an executable payload. Original quoting is preserved so the
 * remainder of the markup is left byte-for-byte identical.
 */
function sanitizeAttributes(source: string): string {
  const pattern = new RegExp(ATTRIBUTE_SOURCE, 'g')
  let result = ''
  let match: RegExpExecArray | null = pattern.exec(source)

  while (match !== null) {
    const [, rawName, doubleQuoted, singleQuoted, unquoted] = match
    const name = (rawName ?? '').toLowerCase()
    const value = doubleQuoted ?? singleQuoted ?? unquoted
    const keep =
      !name.startsWith('on') &&
      !BLOCKED_ATTRIBUTES.has(name) &&
      !(name === 'style' && value !== undefined && isDangerousStyle(value)) &&
      !(URL_ATTRIBUTES.has(name) && value !== undefined && isDangerousUrl(value))

    if (keep) {
      if (doubleQuoted !== undefined) result += ` ${rawName ?? ''}="${doubleQuoted}"`
      else if (singleQuoted !== undefined) result += ` ${rawName ?? ''}='${singleQuoted}'`
      else if (unquoted !== undefined) result += ` ${rawName ?? ''}=${unquoted}`
      else result += ` ${rawName ?? ''}`
    }

    match = pattern.exec(source)
  }

  return result
}

/** Sanitises one tag token; text nodes never reach this function. */
function sanitizeTag(rawTag: string): string {
  // Comments, doctypes and processing instructions are inert: keep them verbatim.
  if (/^<[!?]/.test(rawTag)) return rawTag

  const parts = TAG_PATTERN.exec(rawTag.slice(1, -1))
  if (!parts) return '' // unparseable markup: drop it rather than pass it through

  const [, closing, rawName, rest = ''] = parts
  const name = (rawName ?? '').toLowerCase()
  if (BLOCKED_ELEMENT_SET.has(name)) return ''
  if (closing) return `</${name}>`

  const trimmed = rest.trimEnd()
  const selfClosing = trimmed.endsWith('/')
  const attributes = sanitizeAttributes(selfClosing ? trimmed.slice(0, -1) : trimmed)
  const suffix = selfClosing || VOID_ELEMENTS.has(name) ? ' />' : '>'

  return `<${name}${attributes}${suffix}`
}

/** Removes blocked elements (and their raw contents) before tag-by-tag sanitising. */
function stripBlockedElements(html: string): string {
  let result = html
  for (const name of BLOCKED_ELEMENTS) {
    const paired = new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?<\\/${name}\\s*>`, 'gi')
    const strayTag = new RegExp(`<\\/?${name}\\b[^>]*>`, 'gi')
    result = result.replace(paired, '').replace(strayTag, '')
  }
  return result
}

/**
 * Strip the most direct XSS vectors before handing HTML to v-html.
 *
 * Only tags and their attributes are rewritten: text nodes, code blocks and
 * escaped markup (`&lt;button onclick=...&gt;`) are left untouched, so code
 * samples and URLs such as `https://example.com/JavaScript:tutorial` survive.
 */
function sanitizeHtml(html: string): string {
  return stripBlockedElements(html)
    .split(TOKEN_PATTERN)
    .map((token, index) => (index % 2 === 1 && !token.startsWith('<!--') ? sanitizeTag(token) : token))
    .join('')
}

export function renderMarkdown(content: string): string {
  if (!content) return ''
  try {
    return sanitizeHtml(marked(content, { async: false }) as string)
  } catch (error) {
    console.error('Markdown rendering error:', error)
    return content
  }
}
