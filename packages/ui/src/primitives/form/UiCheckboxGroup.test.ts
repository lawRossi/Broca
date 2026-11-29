import { h } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiCheckbox from './UiCheckbox.vue'
import UiCheckboxGroup from './UiCheckboxGroup.vue'

const slots = {
  default: () => [h(UiCheckbox, { value: 'a' }, () => 'Alpha'), h(UiCheckbox, { value: 'b' }, () => 'Beta')],
}

describe('UiCheckboxGroup', () => {
  it('default: reflects model values on its children', () => {
    const wrapper = mount(UiCheckboxGroup, { props: { modelValue: ['a'] }, slots })
    const group = wrapper.get('[role="group"]')
    expect(group.attributes('aria-disabled')).toBeUndefined()
    const inputs = wrapper.findAll('input[role="checkbox"]')
    expect(inputs[0]!.attributes('aria-checked')).toBe('true')
    expect(inputs[1]!.attributes('aria-checked')).toBe('false')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiCheckboxGroup, { slots })
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-checkbox-group--hover')
    await wrapper.get('input').trigger('focusin')
    expect(wrapper.classes()).toContain('ui-checkbox-group--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('focusout')
    expect(wrapper.classes()).not.toContain('ui-checkbox-group--hover')
    expect(wrapper.classes()).not.toContain('ui-checkbox-group--focus')
  })

  it('disabled: disables children and prevents updates', async () => {
    const wrapper = mount(UiCheckboxGroup, { props: { disabled: true }, slots })
    expect(wrapper.get('[role="group"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.findAll('input').every((input) => input.attributes('disabled') !== undefined)).toBe(true)
    await wrapper.findAll('input')[0]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('required/error: exposes group validation state and message', () => {
    const wrapper = mount(UiCheckboxGroup, { props: { required: true, error: 'Pick one' }, slots })
    const group = wrapper.get('[role="group"]')
    expect(group.attributes('aria-required')).toBe('true')
    expect(group.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Pick one')
    expect(wrapper.classes()).toContain('ui-checkbox-group--error')
  })

  it('keyboard: toggling a child emits the new array via update and change', async () => {
    const wrapper = mount(UiCheckboxGroup, { props: { modelValue: ['a'] }, slots })
    await wrapper.findAll('input')[1]!.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[['a', 'b']]])
    expect(wrapper.emitted('change')).toEqual([[['a', 'b']]])
    await wrapper.setProps({ modelValue: ['a', 'b'] })
    await wrapper.findAll('input')[0]!.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[['a', 'b']], [['b']]])
  })
})
