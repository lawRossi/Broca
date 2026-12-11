import { h } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import UiOption from './UiOption.vue'
import UiSelect from './UiSelect.vue'

const slots = {
  default: () => [
    h(UiOption, { label: 'Alpha', value: 'a' }, () => 'Alpha'),
    h(UiOption, { label: 'Beta', value: 'b' }, () => 'Beta'),
  ],
}

/**
 * 触摸端（主指针没有 hover）：点开下拉**不应该**弹软键盘。
 *
 * 回归背景：移动端创建会话弹窗点「LLM 提供商」时，`openList()` 会 `focus()` 那个
 * `filterable` 的 combobox 输入框，软键盘立刻弹起把弹窗挤扁 —— footer 的「取消/创建」
 * 被顶到屏幕中间、用户正在选的字段反而看不见（截图回归）。
 */
function stubTouchDevice(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(hover: none)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('UiSelect', () => {
  it('default: shows the selected label with combobox semantics', () => {
    const wrapper = mount(UiSelect, { props: { modelValue: 'a' }, slots })
    const input = wrapper.get('input[role="combobox"]')
    expect((input.element as HTMLInputElement).value).toBe('Alpha')
    expect(input.attributes('aria-expanded')).toBe('false')
    expect(input.attributes('aria-haspopup')).toBe('listbox')
    expect(input.attributes('readonly')).toBeDefined()
  })

  it('hover/focus: tracks pointer/focus and opens the listbox', async () => {
    const wrapper = mount(UiSelect, { slots })
    await wrapper.get('.ui-select__control').trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-select--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-select--focus')
    expect(wrapper.get('input').attributes('aria-expanded')).toBe('true')
    const listbox = wrapper.get('[role="listbox"]')
    expect(listbox.attributes('aria-multiselectable')).toBeUndefined()
    expect(listbox.findAll('[role="option"]')).toHaveLength(2)
  })

  it('disabled: cannot open and exposes aria-disabled', async () => {
    const wrapper = mount(UiSelect, { props: { disabled: true }, slots })
    const input = wrapper.get('input')
    expect(input.attributes('disabled')).toBeDefined()
    expect(input.attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-select--disabled')
    await input.trigger('focus')
    await input.trigger('click')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
  })

  it('required/error: exposes validation ARIA and error message', () => {
    const wrapper = mount(UiSelect, { props: { required: true, error: 'Pick one' }, slots })
    expect(wrapper.get('input').attributes('aria-required')).toBe('true')
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Pick one')
    expect(wrapper.classes()).toContain('ui-select--error')
  })

  it('keyboard: arrows + Enter select an option and Escape closes', async () => {
    const wrapper = mount(UiSelect, { slots })
    const input = wrapper.get('input')
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(input.attributes('aria-expanded')).toBe('true')
    expect(input.attributes('aria-activedescendant')).toBeDefined()
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['a']])
    expect(wrapper.emitted('change')).toEqual([['a']])
    await input.trigger('keydown', { key: 'Escape' })
    expect(input.attributes('aria-expanded')).toBe('false')
  })

  it('multiple: clicking options toggles values and keeps the listbox open', async () => {
    const wrapper = mount(UiSelect, { props: { multiple: true, modelValue: ['a'] }, slots })
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    await wrapper.get('input').trigger('focus')
    expect(wrapper.get('[role="listbox"]').attributes('aria-multiselectable')).toBe('true')
    await wrapper.findAll('[role="option"]')[1]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[['a', 'b']]])
    await wrapper.findAll('[role="option"]')[0]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[['a', 'b']], [[]]])
  })

  it('multiple: 已选项以 tag 展示（不再塞入输入框）且可单独移除', async () => {
    const wrapper = mount(UiSelect, { props: { multiple: true, modelValue: ['a'] }, slots })
    const tag = wrapper.get('.ui-select__tag')
    expect(tag.text()).toContain('Alpha')
    // 输入框只用于过滤关键词，不再显示逗号串联的已选文本
    expect((wrapper.get('input').element as HTMLInputElement).value).toBe('')
    await wrapper.get('[aria-label="Remove Alpha"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[[]]])
  })

  it('multiple: 下拉项显示 ✓ 标记已选状态', async () => {
    const wrapper = mount(UiSelect, { props: { multiple: true, modelValue: ['a'] }, slots })
    await wrapper.get('input').trigger('focus')
    const options = wrapper.findAll('[role="option"]')
    expect(options[0]!.get('.ui-select__check').text()).toBe('✓')
    expect(options[1]!.get('.ui-select__check').text()).toBe('')
  })

  it('regression: 选中后必定收起列表，即使被 <label> 包裹（label activation 不会重新打开）', async () => {
    // 回归背景：LLM 配置 Tab 的「默认提供商 / 默认模型」下拉被 `<label>` 包裹。
    // 点击 `<li role="option">` 关闭列表后，点击事件继续冒泡到 label；label 的
    // activation behavior 会把该点击转发给内部第一个 labelable 控件（combobox
    // input），触发 openList() 立刻把列表重新打开 —— 用户看到的就是「选了不收」。
    const plainOptions = [
      { label: 'Alpha', value: 'a', disabled: false },
      { label: 'Beta', value: 'b', disabled: false },
    ]
    const wrapper = mount(
      {
        render: () =>
          h('label', { class: 'field' }, ['Provider', h(UiSelect, { modelValue: 'a', options: plainOptions })]),
      },
      { attachTo: document.body },
    )
    const select = wrapper.getComponent(UiSelect)
    await select.get('input').trigger('click')
    expect(select.find('[role="listbox"]').exists()).toBe(true)

    await select.findAll('[role="option"]')[1]!.trigger('click')
    expect(select.emitted('update:modelValue')).toEqual([['b']])
    expect(select.get('input').attributes('aria-expanded')).toBe('false')
    expect(select.find('[role="listbox"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('触摸端：点开下拉不聚焦 combobox（不弹软键盘），筛选走列表顶部的搜索框', async () => {
    stubTouchDevice()
    const wrapper = mount(UiSelect, { props: { filterable: true }, slots, attachTo: document.body })
    const combobox = wrapper.get('input[role="combobox"]')
    const focusSpy = vi.spyOn(combobox.element as HTMLInputElement, 'focus')

    await wrapper.get('.ui-select__values').trigger('click')
    // 关键断言：没有任何 focus() 调用 —— 触摸端聚焦文本输入框 = 软键盘弹起。
    expect(focusSpy).not.toHaveBeenCalled()
    expect(combobox.attributes('readonly')).toBeDefined()
    expect(wrapper.get('input[role="combobox"]').attributes('aria-expanded')).toBe('true')

    // 想筛选的用户自己点列表里的搜索框，那时候再弹键盘才是本意。
    const search = wrapper.get('.ui-select__search')
    expect(search.attributes('inputmode')).toBe('search')
    await search.setValue('Bet')
    expect(wrapper.get('[role="listbox"]').findAll('[role="option"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('触摸端：combobox 的 blur 不会收起列表（否则点列表里的搜索框会落空）', async () => {
    stubTouchDevice()
    const wrapper = mount(UiSelect, { props: { filterable: true }, slots, attachTo: document.body })
    const combobox = wrapper.get('input[role="combobox"]')
    // 触摸端 readonly 的 combobox 仍会被原生 tap 聚焦，接着点搜索框就是一次 blur。
    await combobox.trigger('focus')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true)
    await combobox.trigger('blur')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('触摸端：点面板外部收起列表（没有 blur 可用）', async () => {
    stubTouchDevice()
    const wrapper = mount(UiSelect, { props: { filterable: true }, slots, attachTo: document.body })
    await wrapper.get('.ui-select__values').trigger('click')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true)

    const outside = document.createElement('button')
    document.body.append(outside)
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    outside.remove()
    wrapper.unmount()
  })

  it('触摸端：不可筛选的下拉同样不聚焦输入框（readonly 本来就不会弹键盘）', async () => {
    stubTouchDevice()
    const wrapper = mount(UiSelect, { slots, attachTo: document.body })
    const combobox = wrapper.get('input[role="combobox"]')
    const focusSpy = vi.spyOn(combobox.element as HTMLInputElement, 'focus')
    await wrapper.get('.ui-select__values').trigger('click')
    expect(focusSpy).not.toHaveBeenCalled()
    // 没有筛选能力的下拉不渲染搜索框，免得占地方。
    expect(wrapper.find('.ui-select__search').exists()).toBe(false)
    wrapper.unmount()
  })

  it('下拉层高度按「控件下方到裁剪边界」的实际空间收口（不再被正文裁掉）', async () => {
    const body = document.createElement('div')
    body.style.overflowY = 'auto'
    // jsdom 没有布局：伪造「控件已经贴着容器下沿」。
    body.getBoundingClientRect = () =>
      ({ top: 0, bottom: 200, left: 0, right: 400, width: 400, height: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    document.body.append(body)

    const wrapper = mount(UiSelect, { props: { filterable: true }, slots, attachTo: body })
    await wrapper.get('.ui-select__values').trigger('click')
    const control = wrapper.get('.ui-select__control').element as HTMLElement
    control.getBoundingClientRect = () =>
      ({
        top: 160,
        bottom: 190,
        left: 0,
        right: 400,
        width: 400,
        height: 30,
        x: 0,
        y: 160,
        toJSON: () => ({}),
      }) as DOMRect
    // 重新量一次：`updateDropdownSize` 在 rAF/scroll 里也会跑。
    await wrapper.get('.ui-select__values').trigger('click')
    window.dispatchEvent(new Event('scroll'))
    await new Promise((done) => setTimeout(done, 30))

    const listbox = wrapper.get('[role="listbox"]')
    // 190 → 200 只剩 10px，减 4px 间距 → max-height: 6px。
    expect(listbox.attributes('style')).toContain('max-height: 6px')
    wrapper.unmount()
    body.remove()
  })

  it('filterable/clearable: typing filters options and clear resets the value', async () => {
    const wrapper = mount(UiSelect, { props: { filterable: true, clearable: true, modelValue: 'a' }, slots })
    const input = wrapper.get('input')
    await input.setValue('Bet')
    expect(wrapper.get('[role="listbox"]').findAll('[role="option"]')).toHaveLength(1)
    await wrapper.get('[aria-label="Clear selection"]').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
  })
})
