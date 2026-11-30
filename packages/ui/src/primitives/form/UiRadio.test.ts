import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiRadio from './UiRadio.vue'

describe('UiRadio', () => {
  it('default: renders radio semantics', () => {
    const wrapper = mount(UiRadio, { props: { modelValue: true, value: 'a' }, slots: { default: 'Alpha' } })
    const input = wrapper.get('input[role="radio"]')
    expect(input.attributes('aria-checked')).toBe('true')
    expect(input.attributes('type')).toBe('radio')
    expect(wrapper.text()).toContain('Alpha')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiRadio)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-radio--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-radio--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-radio--hover')
    expect(wrapper.classes()).not.toContain('ui-radio--focus')
  })

  it('disabled: cannot be selected', async () => {
    const wrapper = mount(UiRadio, { props: { disabled: true } })
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-radio--disabled')
    await wrapper.get('input').trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiRadio, { props: { required: true, error: 'Required' } })
    expect(wrapper.get('input').attributes('aria-required')).toBe('true')
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Required')
    expect(wrapper.classes()).toContain('ui-radio--error')
  })

  it('keyboard: Space selects the radio', async () => {
    const wrapper = mount(UiRadio, { props: { value: 'a' } })
    await wrapper.get('input').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['a']])
    expect(wrapper.emitted('change')).toEqual([['a']])
  })
})

/**
 * 回归：VS Code webview 里「选中态圆点」被撑大。
 *
 * Web 端由 `broca-web/frontend/src/styles/web-base.css` 的全局 reset 提供
 * `box-sizing: border-box`，但 VS Code webview **不加载** 这份 CSS（它只有
 * `broca-vscode/src/webview/src/shell/documentShell.css` 的文档层重置），
 * 于是 `.ui-radio__dot` 的 `width/height: 16px` 走 content-box：
 * 选中态 `border: 5px` 会把圆点撑成 16 + 5×2 = 26px —— 用户看到的就是
 * 「创建会话弹窗里会话类型单选框明显偏大」。共享组件不能依赖宿主是否加载了 reset。
 */
describe('UiRadio 圆点盒子尺寸（VS Code webview 无全局 reset）', () => {
  // vitest 的 cwd 随入口变化（根目录 / 包目录），两种都要能找到源码。
  const BASE = process.cwd().endsWith('packages/ui') ? process.cwd() : resolve(process.cwd(), 'packages/ui')
  const source = readFileSync(resolve(BASE, 'src/primitives/form/UiRadio.vue'), 'utf8')
  const dotRule = /\.ui-radio__dot\s*\{([^}]*)\}/.exec(source)?.[1] ?? ''

  it('圆点规则显式声明 box-sizing: border-box', () => {
    expect(dotRule).toMatch(/box-sizing:\s*border-box/)
  })

  it('尺寸仍是 16px，选中态靠 border 收窄（不靠外扩）', () => {
    expect(dotRule).toMatch(/width:\s*16px/)
    expect(dotRule).toMatch(/height:\s*16px/)
    expect(source).toMatch(/\.ui-radio--checked \.ui-radio__dot\s*\{[^}]*border:\s*5px solid/)
  })
})
