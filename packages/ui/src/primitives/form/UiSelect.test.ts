import { h } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiOption from './UiOption.vue'
import UiSelect from './UiSelect.vue'

const slots = {
  default: () => [
    h(UiOption, { label: 'Alpha', value: 'a' }, () => 'Alpha'),
    h(UiOption, { label: 'Beta', value: 'b' }, () => 'Beta'),
  ],
}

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
