import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiCheckbox from './UiCheckbox.vue'

describe('UiCheckbox', () => {
  it('default: renders unchecked checkbox semantics', () => {
    const wrapper = mount(UiCheckbox, { slots: { default: 'Select' } })
    const input = wrapper.get('input[role="checkbox"]')
    expect(input.attributes('aria-checked')).toBe('false')
    expect(input.attributes('type')).toBe('checkbox')
    expect(wrapper.text()).toContain('Select')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiCheckbox)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-checkbox--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-checkbox--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-checkbox--hover')
    expect(wrapper.classes()).not.toContain('ui-checkbox--focus')
  })

  it('disabled: cannot toggle and exposes aria-disabled', async () => {
    const wrapper = mount(UiCheckbox, { props: { disabled: true } })
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-checkbox--disabled')
    await wrapper.get('input').trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiCheckbox, { props: { required: true, error: 'Required' } })
    expect(wrapper.get('input').attributes('aria-required')).toBe('true')
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Required')
    expect(wrapper.classes()).toContain('ui-checkbox--error')
  })

  it('keyboard: Space toggles and indeterminate reports mixed state', async () => {
    const wrapper = mount(UiCheckbox, { props: { indeterminate: true } })
    const input = wrapper.get('input')
    expect(input.attributes('aria-checked')).toBe('mixed')
    expect((input.element as HTMLInputElement).indeterminate).toBe(true)
    await input.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[true]])
    expect(wrapper.emitted('change')).toEqual([[true]])
  })
})
