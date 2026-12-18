import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 回归：VS Code webview 里 LLM 模型表的「上下文窗口」数字输入框**压住了隔壁列**
 * （`extra_body` 单元格的按钮只剩一个「置」字）。
 *
 * 成因：Web 端的全局 `box-sizing: border-box` 在 `broca-web/frontend/src/styles/web-base.css`，
 * 那是 **Web-only** 的文件 —— VS Code webview 的文档层只有
 * `broca-vscode/src/webview/src/shell/documentShell.css`，里面没有这条 reset。
 * 共享原语一旦写 `width: 100%` + `padding` + `border` 却不自己声明 `box-sizing`，
 * 在 webview 里就是 content-box：`UiInputNumber` 的 input 比轨道宽 42px，直接盖到
 * 下一个网格单元上（web 端因为全局 reset 看不出来）。
 *
 * jsdom 不算布局，这里断的是**声明层的不变量**：凡是「显式 width/height + padding/border」
 * 的规则都必须自己写 `box-sizing: border-box`（与 `UiSwitch` / `UiRadio` / `UiSelect`
 * 已有的写法一致）。真实像素证据见 smoke 用例
 * `mobile-llm-provider-expand-overflow` 与 `styles.regression.test.ts`。
 */
const ROOT = process.cwd().endsWith('packages/ui') ? process.cwd() : resolve(process.cwd(), 'packages/ui')
const PRIMITIVES = resolve(ROOT, 'src/primitives')

function walkVue(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walkVue(full, out)
    else if (name.endsWith('.vue')) out.push(full)
  }
  return out
}

/** 规则块 `selector { decls }`（scoped CSS 里没有嵌套规则，够用）。 */
function cssRules(source: string): { selector: string; body: string }[] {
  const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n')
  const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: { selector: string; body: string }[] = []
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({ selector: match[1].trim().split('\n').pop()?.trim() ?? '', body: match[2] })
  }
  return rules
}

/**
 * 允许保持 content-box 的规则：尺寸本身就是「边框/内边距算进去」的设计，
 * 改成 border-box 会改变图形（勾、圆环）或本来就是绝对定位的 1px 贴合。
 */
const ALLOWED_CONTENT_BOX = new Set([
  // 1em 圆环 + 2px 边框，尺寸随字号走，多 4px 不影响布局。
  'UiButton.vue :: .ui-button__spinner',
  // 勾选勾的笔画就是 border 本身（4×8 + 2px 边框）。
  'UiCheckbox.vue :: .ui-checkbox--checked .ui-checkbox__box::after',
  // 绝对定位贴右，多出的 1px 落在输入框自己的 padding 里。
  'UiInputNumber.vue :: .ui-input-number__steps',
])

describe('共享原语的 box-sizing（回归：webview 里输入框比轨道宽 42px）', () => {
  const violations: string[] = []
  for (const file of walkVue(PRIMITIVES)) {
    const name = file.split('/').pop() ?? file
    for (const rule of cssRules(readFileSync(file, 'utf8'))) {
      if (/box-sizing:\s*border-box/.test(rule.body)) continue
      const declarations = rule.body
        .split(';')
        .map((item) => item.trim())
        .filter(Boolean)
      const sized = declarations.filter((item) => /^(width|height)\s*:/.test(item))
      const spaced = declarations.filter(
        (item) =>
          /^padding/.test(item) ||
          (/^border/.test(item) && !/border-radius|border-collapse/.test(item) && !/:\s*0(px)?$/u.test(item)),
      )
      if (!sized.length || !spaced.length) continue
      const key = `${name} :: ${rule.selector}`
      if (ALLOWED_CONTENT_BOX.has(key)) continue
      violations.push(`${key} :: ${rule.body.trim().replace(/\s+/g, ' ').slice(0, 90)}`)
    }
  }

  it('显式 width/height 与 padding/border 同现的规则必须声明 box-sizing: border-box', () => {
    expect(violations).toEqual([])
  })

  it('UiInputNumber 的输入框自己声明了 box-sizing（本次缺陷的根因）', () => {
    const source = readFileSync(resolve(PRIMITIVES, 'form/UiInputNumber.vue'), 'utf8')
    const rule = cssRules(source).find((item) => item.selector === '.ui-input-number__input')
    expect(rule?.body).toMatch(/box-sizing:\s*border-box/)
  })
})
