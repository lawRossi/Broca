import { h } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiRadio from './UiRadio.vue'
import UiRadioButton from './UiRadioButton.vue'
import UiRadioGroup from './UiRadioGroup.vue'

const slots = {
  default: () => [h(UiRadio, { value: 'a' }, () => 'Alpha'), h(UiRadio, { value: 'b' }, () => 'Beta')],
}

describe('UiRadioGroup', () => {
  it('default: reflects the selected value and shares one radio name', () => {
    const wrapper = mount(UiRadioGroup, { props: { modelValue: 'a' }, slots })
    const group = wrapper.get('[role="radiogroup"]')
    expect(group.attributes('aria-disabled')).toBeUndefined()
    const inputs = wrapper.findAll('input[role="radio"]')
    expect(inputs[0]!.attributes('aria-checked')).toBe('true')
    expect(inputs[1]!.attributes('aria-checked')).toBe('false')
    expect(inputs[0]!.attributes('name')).toBe(inputs[1]!.attributes('name'))
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiRadioGroup, { slots })
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-radio-group--hover')
    await wrapper.get('input').trigger('focusin')
    expect(wrapper.classes()).toContain('ui-radio-group--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('focusout')
    expect(wrapper.classes()).not.toContain('ui-radio-group--hover')
    expect(wrapper.classes()).not.toContain('ui-radio-group--focus')
  })

  it('disabled: disables all radios and blocks selection', async () => {
    const wrapper = mount(UiRadioGroup, { props: { disabled: true }, slots })
    expect(wrapper.get('[role="radiogroup"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.findAll('input').every((input) => input.attributes('disabled') !== undefined)).toBe(true)
    await wrapper.findAll('input')[1]!.trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('required/error: exposes group validation state and message', () => {
    const wrapper = mount(UiRadioGroup, { props: { required: true, error: 'Pick one' }, slots })
    const group = wrapper.get('[role="radiogroup"]')
    expect(group.attributes('aria-required')).toBe('true')
    expect(group.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Pick one')
    expect(wrapper.classes()).toContain('ui-radio-group--error')
  })

  it('keyboard: ArrowRight moves focus and selects the next radio', async () => {
    const wrapper = mount(UiRadioGroup, {
      props: { modelValue: 'a' },
      slots: {
        default: () => [h(UiRadio, { value: 'a' }, () => 'Alpha'), h(UiRadioButton, { value: 'b' }, () => 'Beta')],
      },
    })
    const inputs = wrapper.findAll('input[role="radio"]')
    ;(inputs[0]!.element as HTMLInputElement).focus()
    await wrapper.get('[role="radiogroup"]').trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['b']])
    expect(wrapper.emitted('change')).toEqual([['b']])
  })
})
