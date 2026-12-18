/**
 * 聊天 / 侧栏样式回归总表。
 *
 * 合并自原 `chatFocusRing.test.ts`、`chatMessageTypography.test.ts`、
 * `chatTableTheme.test.ts`、`components/session/agentSidebar.styles.test.ts`
 * 四个文件（收尾清理：同一类「源码级 CSS 断言」收在一处，避免 4 份重复的
 * `BASE` / `readFileSync` 脚手架）。
 *
 * 这些断言锁住的都是**真实修过的视觉缺陷**：
 *   1. 内联按钮点击后残留 focus ring（点「展开/收起」突然多一个框）；
 *   2. 简洁模式 12px / 明细模式 16px 的字号漂移，及聊天内 h1–h6 未重定标；
 *   3. 深色主题下 markdown 表头变成浅色白带（用了只给浅色的 `--color-gray-*`）；
 *   4. Agent 卡片 abort 按钮被 Web 端 web-base.css 的 `min-height: 32px` 撑高、11 位计数被截断。
 *
 * 共享组件用 scoped CSS，jsdom 不计算样式，所以断言落在规则文本上。
 * 改动这些规则时请同步更新对应断言（或改用 `docs/visual-baseline/computed-styles/`
 * 里的 Playwright 计算样式断言）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** The `features` project runs with cwd = repo root (or the package root under `pnpm --filter`). */
const BASE = process.cwd().endsWith('packages/features') ? process.cwd() : resolve(process.cwd(), 'packages/features')
const REPO = resolve(BASE, '../..')

const source = (relative: string) => readFileSync(resolve(BASE, relative), 'utf8')
const read = (relative: string) => readFileSync(resolve(REPO, relative), 'utf8')

const TURN_CARD = source('src/components/message/TurnCard.vue')
const MESSAGE_ITEM = source('src/components/message/MessageItem.vue')
const MESSAGE_LIST = source('src/components/message/MessageList.vue')
const CHAT_WORKSPACE = source('src/screens/ChatWorkspace.vue')
const AGENT_SIDEBAR = source('src/components/session/AgentSidebar.vue')
const UI_BUTTON = read('packages/ui/src/primitives/form/UiButton.vue')
const WEB_BASE_CSS = read('broca-web/frontend/src/styles/index.css')
const WEB_THEME_CSS = read('broca-web/frontend/src/styles/theme.css')
const DARK_THEME_CSS = read('packages/ui/src/themes/dark.css')

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

// ---------------------------------------------------------------------------
// 1. 内联按钮不画 focus ring
// ---------------------------------------------------------------------------
const SUPPRESSION = /:deep\(\.ui-button--focus\)\s*\{[^}]*box-shadow:\s*none/

describe('chat toggles: no focus box after click', () => {
  it('MessageItem suppresses the focus ring for its inline buttons (展开/参数/结果/思考/diff)', () => {
    expect(MESSAGE_ITEM).toMatch(/\.broca-message\b[^{]*:deep\(\.ui-button--focus\)\s*\{[^}]*box-shadow:\s*none/)
  })

  it('TurnCard suppresses the focus ring for its inline buttons (展开/收起/思考/变更文件)', () => {
    expect(TURN_CARD).toMatch(/\.broca-turn-card\b[^{]*:deep\(\.ui-button--focus\)\s*\{[^}]*box-shadow:\s*none/)
  })

  it('ChatWorkspace header suppresses the focus ring for 明细/🔍/设置', () => {
    expect(CHAT_WORKSPACE).toMatch(
      /\.broca-chat-workspace__header[^{]*:deep\(\.ui-button--focus\)\s*\{[^}]*box-shadow:\s*none/,
    )
  })

  it('does not weaken the shared focus ring itself (UiButton keeps a keyboard-visible ring)', () => {
    expect(SUPPRESSION.test(UI_BUTTON)).toBe(false)
    expect(UI_BUTTON).toMatch(
      /\.ui-button--focus:not\(\.ui-button--disabled\)\s*\{[^}]*box-shadow:\s*var\(--broca-focus-ring\)/,
    )
  })
})

// ---------------------------------------------------------------------------
// 2. 两种模式的字号对齐
// ---------------------------------------------------------------------------
function fontSize(container: string, selector: string, tag = ''): string | null {
  // `[^{]*` lets `:deep(h5)` match the grouped `:deep(h5), … :deep(h6) { font-size }` rule.
  const re = new RegExp(
    `${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:deep\\(${tag}\\)[^{]*\\{[^}]*font-size:\\s*([^;}]+)`,
  )
  return re.exec(container)?.[1].trim() ?? null
}

function headingScale(container: string, selector: string): Record<string, string | null> {
  const scale: Record<string, string | null> = {}
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) scale[tag] = fontSize(container, selector, tag)
  return scale
}

describe('chat typography: 简洁 vs 明细', () => {
  it('简洁 mode renders the final markdown at the 14px body token', () => {
    expect(TURN_CARD).toMatch(/\.broca-turn-card__final-markdown\s*\{[^}]*font-size:\s*var\(--broca-text-sm/)
    expect(TURN_CARD).not.toMatch(/\.broca-turn-card__final-markdown\s*\{[^}]*font-size:\s*var\(--broca-text-xs/)
  })

  it('明细 mode sets the same 14px body size instead of inheriting the 16px page base', () => {
    expect(MESSAGE_ITEM).toMatch(/\.broca-message__body\s*\{[^}]*font-size:\s*var\(--broca-text-sm/)
  })

  it('both modes re-scale markdown headings for chat (20/18/16/15/14/14px)', () => {
    const concise = headingScale(TURN_CARD, '.broca-turn-card__final-markdown')
    const detail = headingScale(MESSAGE_ITEM, '.broca-message__body')

    for (const scale of [concise, detail]) {
      expect(scale).toEqual({
        h1: '1.25rem',
        h2: '1.125rem',
        h3: '1rem',
        h4: '0.9375rem',
        h5: '0.875rem',
        h6: '0.875rem',
      })
    }
  })

  it('keeps the chat heading/paragraph rhythm tight in both modes', () => {
    for (const [container, selector] of [
      [TURN_CARD, '\\.broca-turn-card__final-markdown'],
      [MESSAGE_ITEM, '\\.broca-message__body'],
    ] as const) {
      expect(container).toMatch(new RegExp(`${selector}\\s+:deep\\(p\\)\\s*\\{[^}]*margin:\\s*0 0 0\\.6em`))
      expect(container).toMatch(new RegExp(`${selector}\\s+:deep\\(> :first-child\\)\\s*\\{[^}]*margin-top:\\s*0`))
    }
  })
})

describe('turn card typography: one body size', () => {
  it('TurnCard declares a 14px base on the card', () => {
    expect(stripComments(TURN_CARD)).toMatch(/\.broca-turn-card\s*\{[^}]*font-size:\s*var\(--broca-text-sm/)
  })

  it('TurnCard no longer uses the 12px token anywhere', () => {
    expect(stripComments(TURN_CARD)).not.toMatch(/--broca-text-xs/)
  })

  it('summary/user/todo blocks inherit the card size instead of overriding it', () => {
    const css = stripComments(TURN_CARD)
    for (const block of [
      '__user-row',
      '__summary-title',
      '__summary-body',
      '__summary-label',
      '__summary-value',
      '__todo-name',
      '__file-chip',
      '__tool-call',
      '__tool-file',
    ]) {
      const rule = new RegExp(`\\.broca-turn-card${block}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
      expect(rule, `${block} should not set its own font-size`).not.toMatch(/font-size/)
    }
  })

  it('明细 mode keeps user messages and error text at the same 14px body size', () => {
    expect(MESSAGE_ITEM).toMatch(/\.broca-message__user-text\s*\{[^}]*font-size:\s*var\(--broca-text-sm/)
    expect(MESSAGE_ITEM).toMatch(/\.broca-message__error-text\s*\{[^}]*font-size:\s*var\(--broca-text-sm/)
  })
})

// ---------------------------------------------------------------------------
// 3. 深色主题表格表头 / 浅色专用调色板清场
// ---------------------------------------------------------------------------
/** WCAG relative luminance; used to prove a header background is actually dark. */
function luminance(hex: string): number {
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255
  const linear = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear(channel(1)) + 0.7152 * linear(channel(3)) + 0.0722 * linear(channel(5))
}

function tokenValue(css: string, token: string): string {
  const match = new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`).exec(css)
  if (!match) throw new Error(`token ${token} not found`)
  return match[1]
}

describe('dark theme: markdown table headers', () => {
  it('web base layer paints th/td with theme tokens, not the light-only gray scale', () => {
    const cells = /\n\s*th,\s*\n\s*td\s*\{([^}]*)\}/.exec(WEB_BASE_CSS)?.[1] ?? ''
    const header = /\n\s*th\s*\{([^}]*)\}/.exec(WEB_BASE_CSS)?.[1] ?? ''

    expect(cells).toMatch(/border-bottom:\s*1px solid var\(--broca-color-border\)/)
    expect(header).toMatch(/background-color:\s*var\(--broca-color-surface-raised\)/)
    expect(header).toMatch(/color:\s*var\(--broca-color-fg\)/)
    // `--color-gray-*` is light-only; using it again would bring the white bar back.
    // (Strip comments first: the rule is documented with the very tokens it avoids.)
    expect((cells + header).replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/--color-gray-\d/)
  })

  it('the dark theme really darkens surface-raised and border', () => {
    expect(luminance(tokenValue(DARK_THEME_CSS, '--broca-color-surface-raised'))).toBeLessThan(0.2)
    expect(luminance(tokenValue(DARK_THEME_CSS, '--broca-color-border'))).toBeLessThan(0.35)
  })

  it.each([
    ['简洁 mode (TurnCard)', TURN_CARD, '.broca-turn-card__final-markdown'],
    ['明细 mode (MessageItem)', MESSAGE_ITEM, '.broca-message__body'],
  ])('%s themes its own markdown table (works in the VS Code webview too)', (_label, source, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    expect(source).toMatch(
      new RegExp(`${escaped}\\s*:deep\\(th\\)[^{]*\\{[^}]*background:\\s*var\\(--broca-color-surface-raised`),
    )
    expect(source).toMatch(
      new RegExp(`${escaped}\\s*:deep\\(td\\)[^{]*\\{[^}]*border-bottom:\\s*1px solid var\\(--broca-color-border`),
    )
  })
})

// ---------------------------------------------------------------------------
// 3.1 超长 markdown 表格不撑破消息卡片
// ---------------------------------------------------------------------------
/** 取出 `:deep(...)` 规则的所有声明块（同一 target 可能有多条，如 th 的表头主题规则）。 */
function deepRules(source: string, selector: string, target: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // `,\\s*<next selector>` handles grouped rules like `:deep(th), ... :deep(td) { ... }`.
  const re = new RegExp(`${escaped}\\s*:deep\\(${target}\\)\\s*(?:,[^}]*)?\\{([^}]*)\\}`, 'g')
  return [...source.matchAll(re)].map((match) => match[1] ?? '')
}

describe('markdown tables: long content stays inside the message card', () => {
  it.each([
    ['简洁 mode (TurnCard)', TURN_CARD, '.broca-turn-card__final-markdown'],
    ['明细 mode (MessageItem)', MESSAGE_ITEM, '.broca-message__body'],
  ])('%s caps the table width and wraps long cells/code (Web + VS Code webview)', (_label, source, selector) => {
    const table = deepRules(source, selector, 'table').join('\n')
    expect(table, 'table must be capped to the card').toMatch(/(^|\s)width:\s*100%/)
    expect(table).toMatch(/max-width:\s*100%/)

    // Inline code is where the long unbreakable tokens live (e.g. actionsMode='menu').
    for (const target of ['th', 'td', 'td code', 'th code']) {
      const cells = deepRules(source, selector, target).join('\n')
      expect(cells, `${target} must be able to wrap`).toMatch(/overflow-wrap:\s*anywhere/)
      expect(cells).toMatch(/word-break:\s*break-word/)
    }
  })

  it('web base layer caps tables and wraps cells too (not just chat cards)', () => {
    const table = /\n\s*table\s*\{([^}]*)\}/.exec(WEB_BASE_CSS)?.[1] ?? ''
    const cells = /\n\s*th,\s*\n\s*td\s*\{([^}]*)\}/.exec(WEB_BASE_CSS)?.[1] ?? ''
    expect(table).toMatch(/(^|\s)width:\s*100%/)
    expect(table).toMatch(/max-width:\s*100%/)
    expect(cells).toMatch(/overflow-wrap:\s*anywhere/)
    expect(cells).toMatch(/word-break:\s*break-word/)
  })
})

/** 提取所有指定 @media 块的 CSS 文本（按大括号配平；一个组件可能有多段窄屏规则）。 */
function mediaBlocks(source: string, query: string): string[] {
  const blocks: string[] = []
  let from = 0
  while (from < source.length) {
    const start = source.indexOf(`@media ${query}`, from)
    if (start < 0) break
    const open = source.indexOf('{', start)
    let depth = 0
    let end = open
    for (; end < source.length; end++) {
      if (source.charAt(end) === '{') depth++
      else if (source.charAt(end) === '}' && --depth === 0) break
    }
    if (end >= source.length) break
    blocks.push(source.slice(open + 1, end))
    from = end + 1
  }
  return blocks
}

describe('markdown tables on mobile: scroll instead of one-letter columns', () => {
  it.each([
    ['简洁 mode (TurnCard)', TURN_CARD, '.broca-turn-card__final-markdown'],
    ['明细 mode (MessageItem)', MESSAGE_ITEM, '.broca-message__body'],
  ])('%s keeps mobile table columns readable in a horizontal scroller', (_label, source, selector) => {
    const mobile = mediaBlocks(stripComments(source), '(max-width: 640px)').join('\n')
    const table = deepRules(mobile, selector, 'table').join('\n')
    expect(table, 'mobile table must scroll inside the card').toMatch(/display:\s*block/)
    expect(table).toMatch(/overflow-x:\s*auto/)
    const cells = deepRules(mobile, selector, 'td').join('\n')
    expect(cells, 'columns must not collapse to single characters').toMatch(/min-width:\s*11rem/)
  })
})

describe('mobile typography: chat body is slightly smaller', () => {
  it.each([
    ['简洁 mode (TurnCard)', TURN_CARD, '.broca-turn-card__final-markdown'],
    ['明细 mode (MessageItem)', MESSAGE_ITEM, '.broca-message__body'],
  ])('%s scales the markdown body and headings down on narrow screens', (_label, source, selector) => {
    const mobile = mediaBlocks(stripComments(source), '(max-width: 640px)').join('\n')
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const body = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(mobile)?.[1] ?? ''
    expect(body).toMatch(/font-size:\s*0\.8125rem/) // 13px, down from the 14px desktop body
    for (const [tag, size] of [
      ['h1', '1.125rem'],
      ['h4', '0.875rem'],
      ['h6', '0.8125rem'],
    ]) {
      expect(mobile).toMatch(
        new RegExp(`${escaped}\\s*:deep\\(${tag}\\)\\s*\\{[^}]*font-size:\\s*${size.replace('.', '\\.')}`),
      )
    }
  })
})

describe('message cards: width follows the viewport, never the table', () => {
  it.each([
    ['简洁 mode (TurnCard)', TURN_CARD, '.broca-turn-card'],
    ['明细 mode (MessageItem)', MESSAGE_ITEM, '.broca-message'],
  ])('%s caps its own width so a wide table scrolls inside it', (_label, source, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const card = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source)?.[1] ?? ''
    expect(card).toMatch(/box-sizing:\s*border-box/)
    expect(card).toMatch(/min-width:\s*0/)
    expect(card).toMatch(/max-width:\s*100%/)
  })

  it('the message list does not let a wide child stretch it past the viewport', () => {
    expect(MESSAGE_LIST).toMatch(/\.broca-message-list\s*\{[^}]*min-width:\s*0/)
    expect(MESSAGE_LIST).toMatch(/\.broca-message-list__items\s*\{[^}]*min-width:\s*0/)
  })
})

describe('web styles: light-only palette stays out', () => {
  it('index.css references no `--color-*` palette var (only `--broca-color-*`)', () => {
    expect(stripComments(WEB_BASE_CSS)).not.toMatch(/var\(--color-/)
  })

  it('theme.css defines no `--color-*` custom properties and no class helpers', () => {
    const css = stripComments(WEB_THEME_CSS)
    expect(css).not.toMatch(/--color-[\w-]+\s*:/)
    // `.bg-primary { … }` / `.text-success { … }` style helpers are gone; only
    // `:root { … }` custom-property declarations remain.
    expect(css).not.toMatch(/(^|\n)\s*\.[a-z][\w-]*\s*\{/)
  })
})

// ---------------------------------------------------------------------------
// 4. Agent 侧栏几何（abort 按钮等高 + 长计数器不被截断）
// ---------------------------------------------------------------------------
/** 取出单个 CSS 规则块的内容（第一个匹配）。 */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = AGENT_SIDEBAR.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `missing rule: ${selector}`).not.toBeNull()
  return match![1]!
}

describe('AgentSidebar abort 按钮几何', () => {
  it('清掉 Web 端 web-base.css 强加的 min-height: 32px', () => {
    expect(rule('.broca-agent-sidebar__abort')).toMatch(/min-height:\s*0/)
  })

  it('高度跟随同一行的「运行中」胶囊（align-self: stretch），不写死像素', () => {
    const abort = rule('.broca-agent-sidebar__abort')
    expect(abort).toMatch(/align-self:\s*stretch/)
    expect(abort).not.toMatch(/(^|[\s;])height:\s*\d+px/)
  })

  it('外框是圆角矩形（不是圆形）', () => {
    expect(rule('.broca-agent-sidebar__abort')).toMatch(/border-radius:\s*4px/)
  })
})

describe('AgentSidebar 长计数器布局', () => {
  it('卡片左右内边距保持紧凑（10px）', () => {
    expect(rule('.broca-agent-sidebar__card')).toMatch(/padding:\s*\d+px 10px/)
  })

  it('统计面板左右内边距保持紧凑（5px）', () => {
    expect(rule('.broca-agent-sidebar__stats')).toMatch(/padding:\s*\d+px 5px/)
  })

  it('数值用等宽 + tabular-nums，保证 11 位计数在窄栏下排得下', () => {
    const value = rule('.broca-agent-sidebar__stat-value')
    expect(value).toMatch(/font-family:\s*var\(--broca-font-mono/)
    expect(value).toMatch(/font-variant-numeric:\s*tabular-nums/)
  })
})

// ---------------------------------------------------------------------------
// 5. 顶栏「简洁/明细」切换不过高
// ---------------------------------------------------------------------------
const MODE_TOGGLE_RULE =
  /\.broca-chat-workspace__header[^{]*:deep\(\.ui-button\.broca-chat-workspace__mode-toggle\)\s*\{([^}]*)\}/

describe('ChatWorkspace 顶栏模式切换按钮高度', () => {
  it('用独立 class 只压低切换按钮，不影响其它 UiButton--small', () => {
    expect(CHAT_WORKSPACE).toMatch(/class="broca-chat-workspace__mode-toggle"/)
    expect(MODE_TOGGLE_RULE.test(CHAT_WORKSPACE)).toBe(true)
  })

  it('显式 min-height 压过 UiButton--small 的 28px 与全局 --broca-touch-min 下限', () => {
    const declarations = MODE_TOGGLE_RULE.exec(CHAT_WORKSPACE)?.[1] ?? ''
    expect(declarations).toMatch(/min-height:\s*24px/)
    expect(declarations).toMatch(/padding:\s*0\s+var\(--broca-space-2\)/)

    // 两处共享默认仍保持原样：紧凑高度只属于顶栏这一个按钮。
    expect(UI_BUTTON).toMatch(/\.ui-button--small\s*\{\s*min-height:\s*28px/)
    expect(read('broca-web/frontend/src/styles/web-base.css')).toMatch(
      /:where\(\[data-broca-ui\]\) button[\s\S]*?min-height:\s*var\(--broca-touch-min/,
    )
  })
})

// ---------------------------------------------------------------------------
// 6. iOS 输入聚焦不缩放：所有文本输入控件字号下限 16px
// ---------------------------------------------------------------------------
describe('Web 输入控件字号下限', () => {
  const webCss = read('broca-web/frontend/src/styles/index.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const guard = webCss.match(/:is\(input[\s\S]*?\{([^}]*)\}/)?.[0] ?? ''
  const declarations = webCss.match(/:is\(input[\s\S]*?\{([^}]*)\}/)?.[1] ?? ''

  it('用 !important 兜底组件 scoped CSS 的 12/14px 小字号', () => {
    expect(declarations).toMatch(/font-size:\s*16px\s*!important/)
  })

  it('覆盖 input / textarea / select / contenteditable，但不改非文本控件', () => {
    expect(guard).toMatch(/:is\(input,\s*textarea,\s*select\):not\(/)
    expect(guard).toMatch(/\[contenteditable\]:not\(\[contenteditable='false'\]\)/)
    for (const type of [
      'checkbox',
      'radio',
      'file',
      'range',
      'button',
      'submit',
      'reset',
      'color',
      'image',
      'hidden',
    ]) {
      expect(guard).toContain(`[type='${type}']`)
    }
  })
})

// ---------------------------------------------------------------------------
// 7. markdown 代码块自己滚（移动端横向滚动条回归）
// ---------------------------------------------------------------------------
/**
 * 回归：聊天页在移动端出现横向滚动条，滚的是**整个会话列表**。
 *
 * `<pre>` 默认 `white-space: pre` + `overflow: visible`：长行会把内容撑到 1000px+，
 * 而 `.broca-message-list` 是 `overflow-y: auto`（按规范另一个轴会计算成 `auto`），
 * 于是溢出被列表吃掉、变成一条横向滚动条。修法是把溢出留在代码块内部
 * （与上面表格的窄屏滚动同一套细滚动条）。jsdom 不算布局，所以断言落在规则文本上；
 * 真实页面上的像素级验证见 smoke 用例「移动端长代码行不会把会话列表撑成横向滚动」。
 */
const PRE_SCROLLER = /:deep\(pre\)\s*\{([^}]*)\}/

describe('markdown 代码块横向滚动', () => {
  for (const [label, file] of [
    ['简洁模式 TurnCard', TURN_CARD],
    ['明细模式 MessageItem', MESSAGE_ITEM],
  ] as const) {
    it(`${label} 的 pre 是滚动容器而不是 visible`, () => {
      const declarations = PRE_SCROLLER.exec(stripComments(file))?.[1] ?? ''
      expect(declarations, `${label}: pre rule missing overflow-x: auto`).toMatch(/overflow-x:\s*auto/)
      expect(declarations).toMatch(/max-width:\s*100%/)
      // 滚动不能链到外层列表：否则滑到底部后整页跟着走。
      expect(declarations).toMatch(/overscroll-behavior-x:\s*contain/)
    })
  }

  it('列表本身仍是 overflow-y: auto（真因不能靠把它改成 hidden 掩盖）', () => {
    // 这条锁定前提：`overflow-y: auto` 会把 `overflow-x` 计算成 `auto`，
    // 所以「列表能横向滚」本身是规范行为，问题只应该修在内容侧。
    expect(MESSAGE_LIST).toMatch(/\.broca-message-list\s*\{[^}]*overflow-y:\s*auto/)
    expect(stripComments(MESSAGE_LIST)).not.toMatch(/\.broca-message-list\s*\{[^}]*overflow-x:\s*hidden/)
  })
})

// ---------------------------------------------------------------------------
// 8. LLM 模型表：表宽必须 ≥ 列轨总和（列溢出圆角边框回归）
// ---------------------------------------------------------------------------
/**
 * 回归：设置页 LLM tab 展开提供商后，「多模态 / 操作」两列**悬在表格圆角边框外面**。
 *
 * 模型表是固定列轨的 grid（`.broca-llm__tr`），表格自身只写了 `min-width: 62rem`，
 * 而列轨 + gap + 行内边距实际要 ~78.5rem —— 行内容于是溢出表格自己的边框（移动端
 * 一眼可见）。修法是把列轨抽成 `--llm-table-tracks` 并由它算出 `min-width`。
 * 下面锁住「两处同源」：改列宽只改变量，`min-width` 的 rem 常量必须跟着等于
 * 列轨之和，gap/padding 的倍数必须等于 (列数 - 1) 道 gap + 2 个行内边距。
 * 真实页面上的像素级验证见 smoke 用例 `mobile-llm-provider-expand-overflow`。
 */
const LLM_PANEL = source('src/components/settings/LLMConfigPanel.vue')
const LLM_PANEL_CSS = stripComments(LLM_PANEL)

/** 按顶层空白切分 CSS 值（`minmax(12rem, 1fr)` 内部的空格不算）。 */
function splitCssTokens(value: string): string[] {
  const tokens: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (/\s/u.test(char) && depth === 0) {
      if (current) tokens.push(current)
      current = ''
    } else {
      current += char
    }
  }
  if (current) tokens.push(current)
  return tokens
}

describe('LLM 模型表的表宽与列轨同源', () => {
  const tracksValue = /--llm-table-tracks:\s*([^;]+);/.exec(LLM_PANEL_CSS)?.[1]?.trim() ?? ''
  const tokens = splitCssTokens(tracksValue)
  // 每条列轨的最小宽度（rem）：固定列取自身，`minmax(12rem, 1fr)` 取 12rem。
  const tracksRem = tokens.reduce((sum, token) => {
    const match = /([\d.]+)rem/u.exec(token)
    return sum + (match ? Number(match[1]) : 0)
  }, 0)
  const rowRule = /\.broca-llm__tr\s*\{([^}]*)\}/.exec(LLM_PANEL_CSS)?.[1] ?? ''
  const tableRule = /\.broca-llm__table\s*\{([^}]*)\}/.exec(LLM_PANEL_CSS)?.[1] ?? ''

  it('列轨由 --llm-table-tracks 单点定义，行只引用变量', () => {
    expect(tokens.length, '列轨数量 = 8 列（别名/模型名/MaxTokens/上下文/extra_body/更多参数/多模态/操作）').toBe(8)
    expect(rowRule).toMatch(/grid-template-columns:\s*var\(--llm-table-tracks\)/)
    // 行里不能再写死一份列宽，否则两处会各自漂移。
    expect(rowRule).not.toMatch(/grid-template-columns:\s*\d/)
  })

  it('min-width 的 rem 常量等于列轨之和（含 minmax 的最小值）', () => {
    expect(tracksRem).toBeGreaterThan(0)
    expect(tableRule).toContain(`calc(${tracksRem}rem + ${tokens.length + 1} * var(--broca-space-2) + 2px)`)
  })

  it('min-width 已不再是硬编码的 62rem（它小于列轨总和，就是这次缺陷的成因）', () => {
    expect(tableRule).not.toMatch(/min-width:\s*62rem/)
    // 列轨之和（74rem）才是表格的合理下限：任何小于它的 min-width 都会让行溢出边框。
    const minWidth = /min-width:\s*calc\(([\d.]+)rem/u.exec(tableRule)?.[1]
    expect(Number(minWidth)).toBeGreaterThanOrEqual(tracksRem)
  })

  it('9 = 7 道 gap + 2 个行内边距，与 .broca-llm__tr 的 padding / gap 一致', () => {
    expect(rowRule).toMatch(/gap:\s*var\(--broca-space-2\)/)
    expect(rowRule).toMatch(/padding:\s*var\(--broca-space-2\)/)
    // 列数 - 1 = 7 道 gap，加左右各 1 个 padding = 9。
    expect(tokens.length - 1 + 2).toBe(9)
  })
})
