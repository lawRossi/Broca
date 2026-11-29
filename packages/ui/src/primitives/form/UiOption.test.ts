import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiOption from './UiOption.vue'

describe('UiOption', () => {
  it('default: renders label and option semantics', () => {
    const wrapper = mount(UiOption, { props: { label: 'Alpha', value: 'a' } })
    const option = wrapper.get('[role="option"]')
    expect(option.text()).toBe('Alpha')
    expect(option.attributes('aria-selected')).toBe('false')
    expect(option.attributes('tabindex')).toBe('0')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiOption, { props: { label: 'Alpha', value: 'a' } })
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-option--hover')
    await wrapper.get('[role="option"]').trigger('focus')
    expect(wrapper.classes()).toContain('ui-option--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('[role="option"]').trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-option--hover')
    expect(wrapper.classes()).not.toContain('ui-option--focus')
  })

  it('disabled: is not selectable and exposes aria-disabled', async () => {
    const wrapper = mount(UiOption, { props: { label: 'Alpha', value: 'a', disabled: true } })
    expect(wrapper.get('[role="option"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-option--disabled')
    await wrapper.get('[role="option"]').trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('required/error: shows validation ARIA and error styling', () => {
    const wrapper = mount(UiOption, { props: { label: 'Alpha', value: 'a', required: true, error: true } })
    const option = wrapper.get('[role="option"]')
    expect(option.attributes('aria-required')).toBe('true')
    expect(option.attributes('aria-invalid')).toBe('true')
    expect(wrapper.classes()).toContain('ui-option--error')
  })

  it('keyboard: Enter and Space select the option', async () => {
    const wrapper = mount(UiOption, { props: { label: 'Alpha', value: 'a' } })
    await wrapper.get('[role="option"]').trigger('keydown', { key: 'Enter' })
    await wrapper.get('[role="option"]').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('select')).toEqual([['a'], ['a']])
  })
})
