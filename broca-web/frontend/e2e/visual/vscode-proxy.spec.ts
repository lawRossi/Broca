import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'playwright/test'

const PAGES = ['chat', 'config', 'crew', 'settings', 'session-drawer'] as const
const consoleDir = fileURLToPath(new URL('../../../../docs/visual-baseline/console/', import.meta.url))
const root = fileURLToPath(new URL('../../../../', import.meta.url))

// Webview-style proxy: uses the vscode-follow theme (--vscode-* with dark fallback).
// This is NOT an Electron capture; see docs/visual-baseline/ENVIRONMENT.md.
for (const name of PAGES) {
  test(`${name}__vscode-proxy`, async ({ page }, testInfo) => {
    const errors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
    })
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
    await page.goto(`/e2e/visual/harness.html?page=${name}&state=vscode`)
    await expect(page.locator('html')).toHaveAttribute('data-broca-theme', 'vscode-follow')
    await expect(page.locator('html')).toHaveAttribute('data-broca-ui', '')
    await page.locator('[data-harness-ready="true"]').waitFor()
    mkdirSync(consoleDir, { recursive: true })
    writeFileSync(
      `${consoleDir}${testInfo.project.name}__${name}__vscode.json`,
      JSON.stringify({ project: testInfo.project.name, page: name, state: 'vscode', viewport: page.viewportSize(), errors }, null, 2),
    )
    expect(errors, `${name}__vscode-proxy: console errors`).toEqual([])
    await expect(page.locator('body')).toHaveScreenshot(`${name}__vscode.png`, { animations: 'disabled' })
  })
}

test.afterAll(({}, testInfo) => {
  if (testInfo.project.name !== 'desktop') return
  const files = readdirSync(consoleDir).filter((name) => /^(mobile|tablet|desktop)__.+__vscode\.json$/.test(name))
  const entries = files.map((name) => JSON.parse(readFileSync(`${consoleDir}${name}`, 'utf8')) as { project: string; page: string; errors: string[] })
  const withErrors = entries.filter((entry) => entry.errors.length > 0).length
  writeFileSync(
    `${consoleDir}vscode-proxy-summary.json`,
    JSON.stringify({ generatedBy: 'playwright console/pageerror listeners (webview style proxy)', total: entries.length, withErrors, entries }, null, 2),
  )
  writeFileSync(
    `${root}docs/visual-baseline/console-vscode-proxy-summary.md`,
    [
      '# VS Code webview 代理页面 console 断言报告（自动生成）',
      '',
      `共 ${entries.length} 条记录（3 视口 × 5 页面），error 计数非 0 的条目 ${withErrors} 条。`,
      '这是 harness 的 `vscode-follow` 样式代理，**不是 Electron GUI 截图**；见 ENVIRONMENT.md。',
      '',
    ].join('\n'),
  )
  expect(withErrors, 'console errors across vscode proxy pages/viewports').toBe(0)
})
