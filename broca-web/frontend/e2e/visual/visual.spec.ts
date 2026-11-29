import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from 'playwright/test'

const PAGES = ['chat', 'config', 'crew', 'settings', 'session-drawer'] as const
const STATES = ['empty', 'loading', 'messages', 'permission', 'dark'] as const
const TOKENS = [
  '--broca-color-bg',
  '--broca-color-surface',
  '--broca-color-fg',
  '--broca-color-border',
  '--broca-color-primary',
  '--broca-color-focus',
] as const

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const reportDir = fileURLToPath(new URL('../../../../docs/visual-baseline/axe/', import.meta.url))
const consoleDir = fileURLToPath(new URL('../../../../docs/visual-baseline/console/', import.meta.url))
const styleDir = fileURLToPath(new URL('../../../../docs/visual-baseline/computed-styles/', import.meta.url))

/** Collect both console.error and uncaught page errors for one page load. */
function watchConsole(page: import('playwright/test').Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/**
 * CSS files are the single source of truth for the expected computed tokens.
 * Declarations nested in at-rules are skipped: themes override some tokens inside
 * `@media (pointer: coarse)` (e.g. `--broca-touch-min: 44px`), and Playwright runs with a
 * fine pointer, so those conditional values would be wrong expectations.
 */
function cssVariables(relative: string): Record<string, string> {
  const css = readFileSync(fileURLToPath(new URL(`../../../../${relative}`, import.meta.url)), 'utf8')
  const variables: Record<string, string> = {}
  const stack: Array<'at' | 'rule'> = []
  for (const line of css.split('\n')) {
    const match = line.match(/^\s*(--broca-[\w-]+)\s*:\s*([^;]+);/)
    if (match && !stack.includes('at')) variables[match[1]] = match[2].trim()
    for (const char of line) {
      if (char === '{') stack.push(/^\s*@/u.test(line) ? 'at' : 'rule')
      else if (char === '}') stack.pop()
    }
  }
  return variables
}
const TOKEN_CSS = cssVariables('packages/ui/src/tokens/tokens.css')
const DARK_CSS = cssVariables('packages/ui/src/themes/dark.css')
const LIGHT_TOKENS = Object.fromEntries(TOKENS.map((token) => [token, TOKEN_CSS[token]]))
const DARK_TOKENS = Object.fromEntries(TOKENS.map((token) => [token, DARK_CSS[token] ?? LIGHT_TOKENS[token]]))

/**
 * Phase 5 Minor#2: the token report above only proves that the CSS variables resolve.
 * These helpers resolve the *same* variables for a concrete element, so the report also
 * proves that the shared components actually consume them (a component that hard-codes
 * `#fff` would keep the token report green but fail here).
 */
function tokenValue(token: string, theme: 'light' | 'dark'): string {
  const value = (theme === 'dark' ? DARK_CSS[token] : undefined) ?? TOKEN_CSS[token]
  if (!value) throw new Error(`${token} is missing from tokens.css / themes/dark.css`)
  return normalizeCss(value)
}

/** Chromium reports `rgb(r, g, b)` / `Npx`; CSS sources use hex / rem. Compare normalised. */
function normalizeCss(value: string): string {
  const hex = /^#([0-9a-f]{6})$/iu.exec(value.trim())
  if (hex) {
    const numeric = Number.parseInt(hex[1], 16)
    return `rgb(${(numeric >> 16) & 255},${(numeric >> 8) & 255},${numeric & 255})`
  }
  const rem = /^([\d.]+)rem$/u.exec(value.trim())
  if (rem) return `${Number(rem[1]) * 16}px`
  return value.trim()
}

const squash = (value: string): string => value.replaceAll(/\s+/gu, '').toLowerCase()

for (const name of PAGES) {
  for (const state of STATES) {
    test(`${name}__${state}`, async ({ page }, testInfo) => {
      const errors = watchConsole(page)
      await page.goto(`/e2e/visual/harness.html?page=${name}&state=${state}`)
      // First-frame theme contract: the attribute is set by the entry module, not by tests.
      await expect(page.locator('html')).toHaveAttribute('data-broca-theme', state === 'dark' ? 'dark' : 'light')
      await expect(page.locator('html')).toHaveAttribute('data-broca-ui', '')
      await page.locator('[data-harness-ready="true"]').waitFor()

      // Per-page/per-viewport console log is written before the screenshot
      // assertion, so it survives a visual diff failure too.
      mkdirSync(consoleDir, { recursive: true })
      writeFileSync(
        `${consoleDir}${testInfo.project.name}__${name}__${state}.json`,
        JSON.stringify({ project: testInfo.project.name, page: name, state, viewport: page.viewportSize(), errors }, null, 2),
      )
      expect(errors, `${name}__${state} (${testInfo.project.name}): console errors`).toEqual([])
      await expect(page.locator('body')).toHaveScreenshot(`${name}__${state}.png`, { animations: 'disabled' })
    })
  }
}

test('computed styles: theme tokens match on every baseline state after switching', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'computed-style report is generated once on desktop')
  mkdirSync(styleDir, { recursive: true })
  const readTokens = () =>
    page.evaluate((tokens: readonly string[]) => {
      const computed = getComputedStyle(document.documentElement)
      return Object.fromEntries(tokens.map((token) => [token, computed.getPropertyValue(token).trim()]))
    }, TOKENS)
  const setTheme = (theme: string) =>
    page.evaluate((value) => {
      const harness = (window as unknown as { __brocaHarness?: { applyTheme: (id: string) => void } }).__brocaHarness
      if (!harness) throw new Error('harness theme API is unavailable')
      harness.applyTheme(value)
    }, theme)

  const results: Array<{ page: string; state: string; theme: string; before: Record<string, string>; switched: Record<string, string>; restored: Record<string, string> }> = []
  for (const name of PAGES) {
    for (const state of STATES) {
      await page.goto(`/e2e/visual/harness.html?page=${name}&state=${state}`)
      await page.locator('[data-harness-ready="true"]').waitFor()
      const theme = state === 'dark' ? 'dark' : 'light'
      const other = theme === 'dark' ? 'light' : 'dark'
      const before = await readTokens()
      expect(before, `${name}__${state}: initial tokens`).toEqual(theme === 'dark' ? DARK_TOKENS : LIGHT_TOKENS)
      await setTheme(other)
      const switched = await readTokens()
      expect(switched, `${name}__${state}: tokens after switching to ${other}`).toEqual(other === 'dark' ? DARK_TOKENS : LIGHT_TOKENS)
      await setTheme(theme)
      const restored = await readTokens()
      expect(restored, `${name}__${state}: tokens restored to ${theme}`).toEqual(before)
      results.push({ page: name, state, theme, before, switched, restored })
    }
  }
  writeFileSync(`${styleDir}web-summary.json`, JSON.stringify({ generatedBy: 'playwright getComputedStyle', tokenNames: TOKENS, results }, null, 2))
  writeFileSync(
    `${styleDir}web-summary.md`,
    [
      '# Web 主题切换计算样式报告（自动生成）',
      '',
      '5 页面 × 5 状态；逐状态读取 `getComputedStyle(document.documentElement)` 的 6 个语义 token，',
      '切换到另一主题后复断言，再切回断言与初始值一致。期望值直接取自 `tokens.css` / `themes/dark.css`。',
      '',
      `共 ${results.length} 组断言，全部一致；明细见 \`computed-styles/web-summary.json\`。`,
      '',
    ].join('\n'),
  )
})

test('element-level computed styles: shared controls consume the theme tokens (Minor#2)', async ({ page }, testInfo) => {
  // `.broca-chat-workspace` and `.ui-button--primary` live on real pages, so they are
  // asserted by `smoke.spec.ts`; the harness carries the two shared primitives below.
  test.skip(testInfo.project.name !== 'desktop', 'element-level report is generated once on desktop')
  const measured: Array<{ state: string; element: string; property: string; actual: string; expected: string }> = []
  for (const state of ['messages', 'dark'] as const) {
    const theme = state === 'dark' ? 'dark' : 'light'
    await page.goto(`/e2e/visual/harness.html?page=chat&state=${state}`)
    await page.locator('[data-harness-ready="true"]').waitFor()
    const probes = [
      {
        element: '.harness-input-row .ui-button',
        expected: {
          backgroundColor: tokenValue('--broca-color-surface', theme),
          color: tokenValue('--broca-color-fg', theme),
          borderTopColor: tokenValue('--broca-color-border', theme),
          borderRadius: tokenValue('--broca-radius-md', theme),
          minHeight: tokenValue('--broca-touch-min', theme),
        },
      },
      {
        element: '.harness-input-row .ui-input__control',
        expected: {
          backgroundColor: tokenValue('--broca-color-surface', theme),
          borderTopColor: tokenValue('--broca-color-border', theme),
          borderRadius: tokenValue('--broca-radius-md', theme),
          minHeight: tokenValue('--broca-touch-min', theme),
        },
      },
    ]
    for (const probe of probes) {
      const actual = await page.locator(probe.element).first().evaluate((node, properties) => {
        // `getPropertyValue` only understands kebab-case, so read the camelCase members directly.
        const computed = getComputedStyle(node) as unknown as Record<string, string>
        return Object.fromEntries(properties.map((property) => [property, String(computed[property] ?? '').trim()]))
      }, Object.keys(probe.expected))
      for (const [property, expected] of Object.entries(probe.expected)) {
        const observed = actual[property] ?? '(missing)'
        measured.push({ state, element: probe.element, property, actual: observed, expected })
        expect(squash(observed), `${probe.element} ${property} (${theme})`).toBe(squash(expected))
      }
    }
  }
  expect(measured).toHaveLength(18)
  mkdirSync(styleDir, { recursive: true })
  writeFileSync(`${styleDir}element-summary.json`, JSON.stringify({ generatedBy: 'playwright getComputedStyle (element level)', measured }, null, 2))
  writeFileSync(
    `${styleDir}element-summary.md`,
    [
      '# Web 元素级计算样式报告（自动生成，Phase 5 Minor#2）',
      '',
      '不是只读 token，而是读具体元素的 `getComputedStyle`，证明共享组件真的消费了 token。',
      '期望值由 `packages/ui/src/tokens/tokens.css` / `themes/dark.css` 换算（hex→rgb、rem→px）得到。',
      '',
      '| 状态 | 元素 | 属性 | 实际 | 期望 |',
      '|---|---|---|---|---|',
      ...measured.map((item) => `| ${item.state} | \`${item.element}\` | ${item.property} | \`${item.actual}\` | \`${item.expected}\` |`),
      '',
      '真实页面的 `.broca-chat-workspace` / `.ui-button--primary` 由 `smoke.spec.ts` 的元素级断言覆盖。',
      '',
    ].join('\n'),
  )
})

type AxeRow = { page: string; state: string; critical: number; serious: number; ids: string[] }

test('axe baseline: every page in default and dark state', async ({ page }, testInfo) => {
  // A single pair of report files is written; run the scan once instead of racing three projects.
  test.skip(testInfo.project.name !== 'desktop', 'axe report is generated once on desktop')
  mkdirSync(reportDir, { recursive: true })
  // Phase 5 Minor#1: two files. `baseline.json` is the frozen, hand-approved archive and is
  // NEVER written here; `web-summary.json` is the current run. The gate is baseline → current.
  const baselineFile = `${reportDir}baseline.json`
  const currentFile = `${reportDir}web-summary.json`
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as { results: AxeRow[] }
  const results: AxeRow[] = []
  for (const name of PAGES) {
    for (const state of ['messages', 'dark'] as const) {
      await page.goto(`/e2e/visual/harness.html?page=${name}&state=${state}`)
      await page.locator('[data-harness-ready="true"]').waitFor()
      const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
      const relevant = scan.violations.filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
      const item: AxeRow = {
        page: name,
        state,
        critical: relevant.filter((violation) => violation.impact === 'critical').length,
        serious: relevant.filter((violation) => violation.impact === 'serious').length,
        ids: relevant.map((violation) => violation.id).sort(),
      }
      const archived = baseline.results.find((entry) => entry.page === name && entry.state === state)
      expect(archived, `${name}__${state}: archived axe baseline row`).toBeDefined()
      // AC: nothing new vs the frozen archive (per rule id, so a rename cannot slip through)…
      expect(item.ids, `${name}__${state}: rule ids not present in axe/baseline.json`).toEqual(
        item.ids.filter((id) => (archived?.ids ?? []).includes(id)),
      )
      // …and the archive itself is empty, so absolute zero is enforced on top of the delta.
      expect(item.critical, `${name}__${state}: critical issues`).toBe(0)
      expect(item.serious, `${name}__${state}: serious issues`).toBe(0)
      results.push(item)
    }
  }
  writeFileSync(currentFile, JSON.stringify({ generatedBy: 'playwright + @axe-core/playwright', results }, null, 2))
  writeFileSync(
    `${root}docs/visual-baseline/axe-web-summary.md`,
    [
      '# Web axe 基线（自动生成）',
      '',
      '范围：5 页面 × messages/dark × WCAG 2.0 A/AA；仅记录 critical/serious。',
      '',
      '两个文件的分工（Phase 5 Minor#1）：`axe/baseline.json` 是冻结的历史基线（只读，不由测试写入），',
      '`axe/web-summary.json` 是本次运行结果；门禁断言 **baseline → current** 无新增规则 id 且绝对值为 0。',
      '',
      '| 页面 | 状态 | critical | serious | 规则 id | baseline critical/serious |',
      '|---|---|---:|---:|---|---|',
      ...results.map((item) => {
        const archived = baseline.results.find((entry) => entry.page === item.page && entry.state === item.state)
        return `| ${item.page} | ${item.state} | ${item.critical} | ${item.serious} | ${item.ids.join(', ') || '—'} | `
          + `${archived?.critical ?? 'n/a'}/${archived?.serious ?? 'n/a'} |`
      }),
      '',
      '当前 = 基线 = 0 处 critical/serious；详见 `axe/baseline.json`（冻结）与 `axe/web-summary.json`（当前）。',
      '',
    ].join('\n'),
  )
  expect(results).toHaveLength(PAGES.length * 2)
})

test.afterAll(({}, testInfo) => {
  if (testInfo.project.name !== 'desktop') return
  const files = readdirSync(consoleDir).filter(
    (name) => /^(mobile|tablet|desktop)__.+\.json$/.test(name) && !name.endsWith('__vscode.json'),
  )
  const entries = files.map((name) => JSON.parse(readFileSync(`${consoleDir}${name}`, 'utf8')) as { project: string; page: string; state: string; errors: string[] })
  const report = {
    generatedBy: 'playwright console/pageerror listeners',
    total: entries.length,
    withErrors: entries.filter((entry) => entry.errors.length > 0).length,
    entries,
  }
  writeFileSync(`${consoleDir}web-summary.json`, JSON.stringify(report, null, 2))
  writeFileSync(
    `${root}docs/visual-baseline/console-web-summary.md`,
    [
      '# Web console 断言报告（自动生成）',
      '',
      `共 ${report.total} 条页面×视口记录，error 计数非 0 的条目 ${report.withErrors} 条；逐条原始日志见 \`console/*.json\`。`,
      '',
      '| project | page | state | errors |',
      '|---|---|---|---:|',
      ...entries.map((entry) => `| ${entry.project} | ${entry.page} | ${entry.state} | ${entry.errors.length} |`),
      '',
    ].join('\n'),
  )
  expect(report.withErrors, 'console errors across all pages/viewports').toBe(0)
})
