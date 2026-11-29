import { h } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiRadioButton from './UiRadioButton.vue'
import UiRadioGroup from './UiRadioGroup.vue'

describe('UiRadioButton', () => {
  it('default: renders radio semantics with button styling', () => {
    const wrapper = mount(UiRadioButton, { props: { modelValue: true, value: 'a' }, slots: { default: 'Beta' } })
    const input = wrapper.get('input[role="radio"]')
    expect(input.attributes('aria-checked')).toBe('true')
    expect(input.attributes('type')).toBe('radio')
    expect(wrapper.get('.ui-radio-button__label').text()).toBe('Beta')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiRadioButton)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-radio-button--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-radio-button--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-radio-button--hover')
    expect(wrapper.classes()).not.toContain('ui-radio-button--focus')
  })

  it('disabled: cannot be selected', async () => {
    const wrapper = mount(UiRadioButton, { props: { disabled: true } })
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-radio-button--disabled')
    await wrapper.get('input').trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiRadioButton, { props: { required: true, error: 'Required' } })
    expect(wrapper.get('input').attributes('aria-required')).toBe('true')
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Required')
    expect(wrapper.classes()).toContain('ui-radio-button--error')
  })

  it('keyboard: Enter selects inside a radio group', async () => {
    const wrapper = mount(UiRadioGroup, {
      props: { modelValue: 'a' },
      slots: {
        default: () => [
          h(UiRadioButton, { value: 'a' }, () => 'Alpha'),
          h(UiRadioButton, { value: 'b' }, () => 'Beta'),
        ],
      },
    })
    const inputs = wrapper.findAll('input[role="radio"]')
    await inputs[1]!.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('change')).toEqual([['b']])
  })
})
