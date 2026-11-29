import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiSwitch from './UiSwitch.vue'

describe('UiSwitch', () => {
  it('default: renders an off switch', () => {
    const wrapper = mount(UiSwitch)
    const trigger = wrapper.get('[role="switch"]')
    expect(trigger.attributes('aria-disabled')).toBeUndefined()
    expect(trigger.element.tagName).toBe('BUTTON')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiSwitch)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-switch--hover')
    await wrapper.trigger('focus')
    expect(wrapper.classes()).toContain('ui-switch--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-switch--hover')
    expect(wrapper.classes()).not.toContain('ui-switch--focus')
  })

  it('disabled: prevents toggling', async () => {
    const wrapper = mount(UiSwitch, { props: { disabled: true } })
    expect(wrapper.get('[role="switch"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.get('[role="switch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.classes()).toContain('ui-switch--disabled')
    await wrapper.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA', () => {
    const wrapper = mount(UiSwitch, { props: { required: true, error: 'Invalid' } })
    const trigger = wrapper.get('[role="switch"]')
    expect(trigger.attributes('aria-required')).toBe('true')
    expect(trigger.attributes('aria-invalid')).toBe('true')
    expect(wrapper.classes()).toContain('ui-switch--error')
  })

  it('keyboard: Space and Enter toggle the switch', async () => {
    const wrapper = mount(UiSwitch)
    const trigger = wrapper.get('[role="switch"]')
    await trigger.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[true]])
    await wrapper.setProps({ modelValue: true })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('change')).toEqual([[true], [false]])
  })
})
