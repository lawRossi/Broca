import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 回归：ask_user 弹窗内容没自动换行导致看不全。
 *
 * 缺陷来源：`.panel li` 给弹窗里所有 `<li>` 设了 `white-space: nowrap; overflow: hidden`，
 * 而 ask 选项正是 `.panel > ul.ask-options > li > button.ask-option`，长选项名/说明被继承
 * 的 nowrap 截断。修复用更具体的选择器把 ask 选项的可换行性覆盖回来。
 *
 * 这里读真实 styles.css 断言契约，避免「改了 CSS 但回归被无声删掉」。
 */
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8')

/** 取某个精确选择器的声明块（`selector { ... }`），找不到返回 ''。 */
function ruleBody(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = css.match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'm'))
  return m ? m[1] : ''
}

describe('ask_user 弹窗内容自动换行（回归）', () => {
  it('前提：.panel li 仍会 nowrap（缺陷的来源）', () => {
    expect(ruleBody('.panel li')).toMatch(/white-space:\s*nowrap/)
  })

  it('ask 选项 li 用更具体选择器覆盖 nowrap → 允许换行', () => {
    const body = ruleBody('.panel .ask-options li')
    expect(body).toMatch(/white-space:\s*normal/)
    expect(body).toMatch(/overflow:\s*visible/)
  })

  it('ask 选项按钮换行并撑满可用宽度、可打断长 token', () => {
    const body = ruleBody('.ask-options .ask-option')
    expect(body).toMatch(/white-space:\s*normal/)
    expect(body).toMatch(/overflow-wrap:\s*anywhere/)
    expect(body).toMatch(/align-items:\s*stretch/)
  })

  it('问题正文 .dialog-message 保留 pre-wrap 且可打断长 token', () => {
    const body = ruleBody('.dialog-message')
    expect(body).toMatch(/white-space:\s*pre-wrap/)
    expect(body).toMatch(/overflow-wrap:\s*anywhere/)
  })
})
