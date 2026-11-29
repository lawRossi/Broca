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
