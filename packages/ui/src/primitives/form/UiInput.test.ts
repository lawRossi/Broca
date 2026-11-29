import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiInput from './UiInput.vue'

describe('UiInput', () => {
  it('default: renders a controlled input', () => {
    const wrapper = mount(UiInput, { props: { modelValue: 'hello', placeholder: 'Name' } })
    const input = wrapper.get('input')
    expect((input.element as HTMLInputElement).value).toBe('hello')
    expect(input.attributes('placeholder')).toBe('Name')
    expect(input.attributes('aria-invalid')).toBeUndefined()
    expect(wrapper.classes()).toContain('ui-input--default')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiInput)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-input--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-input--focus')
    expect(wrapper.emitted('focus')).toHaveLength(1)
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-input--hover')
    expect(wrapper.classes()).not.toContain('ui-input--focus')
  })

  it('disabled: blocks updates and exposes aria-disabled', async () => {
    const wrapper = mount(UiInput, { props: { disabled: true } })
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-input--disabled')
    await wrapper.get('input').setValue('nope')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('readonly: 标记只读样式、阻止编辑但保留文字可选中', async () => {
    const wrapper = mount(UiInput, { props: { modelValue: 'env', readonly: true } })
    const input = wrapper.get('input')
    expect(input.attributes('readonly')).toBeDefined()
    expect(wrapper.classes()).toContain('ui-input--readonly')
    await input.setValue('nope')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiInput, { props: { required: true, error: 'Name is required' } })
    const input = wrapper.get('input')
    expect(input.attributes('aria-required')).toBe('true')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Name is required')
    expect(wrapper.classes()).toContain('ui-input--error')
  })

  it('keyboard: input events, clear, textarea and password toggling work', async () => {
    const wrapper = mount(UiInput, {
      props: { modelValue: 'abc', clearable: true, showPassword: true, maxlength: 8, showWordLimit: true },
    })
    await wrapper.get('input').setValue('abcd')
    expect(wrapper.emitted('update:modelValue')).toEqual([['abcd']])
    expect(wrapper.emitted('input')).toEqual([['abcd']])
    await wrapper.setProps({ modelValue: 'abcd' })
    expect(wrapper.get('.ui-input__count').text()).toBe('4/8')
    await wrapper.get('[aria-label="Clear input"]').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
    expect(wrapper.find('[aria-label="Show password"]').exists()).toBe(true)
    // 图标按钮（无英文 `Show`/`Hide` 文案），避免中文界面里混入英文
    expect(wrapper.get('[aria-label="Show password"]').text()).toBe('')
    expect(wrapper.find('[aria-label="Show password"] svg').exists()).toBe(true)
    await wrapper.get('[aria-label="Show password"]').trigger('click')
    expect(wrapper.get('input').attributes('type')).toBe('text')
    const textarea = mount(UiInput, { props: { type: 'textarea', rows: 4 } })
    expect(textarea.get('textarea').attributes('rows')).toBe('4')
    expect(textarea.classes()).toContain('ui-input--textarea')
  })
})
