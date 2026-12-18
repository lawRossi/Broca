import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 回归：移动端「设置页 → LLM 配置 → 展开提供商」后**整页缩小**。
 *
 * 三个表单原语把原生 input 做成 `position: absolute` 的视觉隐藏元素（1px + opacity 0）。
 * 根节点若没有定位，该 input 的包含块就是初始包含块 —— 它于是**逃出**最近的滚动容器
 * （设置页 LLM 模型表是 62rem 起的宽表，靠 `.broca-llm__table-wrap` 的 `overflow-x: auto`
 * 兜住），落点被算进文档的 scrollable overflow：实测 375px 视口下
 * `documentElement.scrollWidth` 从 375 变成 1127。iOS Safari 为装下它把整页缩到 ~0.3x。
 *
 * jsdom 不跑布局，溢出只能在 playwright smoke 里量（见
 * `broca-web/frontend/e2e/visual/smoke.spec.ts` 的 `mobile-llm-provider-expand-overflow`）；
 * 这里守住根因不变量：根节点必须有定位，原生 input 仍是 absolute 的隐藏实现。
 */
describe('隐藏原生 input 的包含块（回归：逃出滚动容器撑宽整页）', () => {
  // vitest 的 cwd 随入口变化（根目录 / 包目录），两种都要能找到源码。
  const BASE = process.cwd().endsWith('packages/ui') ? process.cwd() : resolve(process.cwd(), 'packages/ui')

  const cases = [
    { file: 'UiCheckbox.vue', root: 'ui-checkbox', native: 'ui-checkbox__native' },
    { file: 'UiRadio.vue', root: 'ui-radio', native: 'ui-radio__native' },
    { file: 'UiRadioButton.vue', root: 'ui-radio-button', native: 'ui-radio-button__native' },
  ] as const

  for (const item of cases) {
    const source = readFileSync(resolve(BASE, `src/primitives/form/${item.file}`), 'utf8')
    // 只取根类自身的规则块（`--small` / `--checked` 之类的修饰类是别的块）。
    const rootRule = new RegExp(`\\.${item.root}\\s*\\{([^}]*)\\}`).exec(source)?.[1] ?? ''
    const nativeRule = new RegExp(`\\.${item.native}\\s*\\{([^}]*)\\}`).exec(source)?.[1] ?? ''

    it(`${item.file}：根节点声明 position: relative`, () => {
      expect(rootRule).toMatch(/position:\s*relative/)
    })

    it(`${item.file}：原生 input 仍是 absolute 的视觉隐藏实现`, () => {
      expect(nativeRule).toMatch(/position:\s*absolute/)
      expect(nativeRule).toMatch(/width:\s*1px/)
      expect(nativeRule).toMatch(/opacity:\s*0/)
    })
  }
})
