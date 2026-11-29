import { h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiForm from './UiForm.vue'
import UiFormItem from './UiFormItem.vue'
import UiInput from './UiInput.vue'

interface ItemApi {
  validate: () => boolean
  reset: () => void
}

describe('UiFormItem', () => {
  it('default: renders label linked to its control', () => {
    const wrapper = mount(UiFormItem, {
      props: { label: 'Name' },
      slots: { default: () => h(UiInput) },
    })
    const label = wrapper.get('label')
    expect(label.text()).toBe('Name')
    expect(label.attributes('for')).toBe(wrapper.get('input').attributes('id'))
    expect(wrapper.classes()).toContain('ui-form-item--top')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiFormItem, { slots: { default: () => h(UiInput) } })
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-form-item--hover')
    await wrapper.get('input').trigger('focusin')
    expect(wrapper.classes()).toContain('ui-form-item--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('focusout')
    expect(wrapper.classes()).not.toContain('ui-form-item--hover')
    expect(wrapper.classes()).not.toContain('ui-form-item--focus')
  })

  it('disabled: propagates disabled to the nested control', () => {
    const wrapper = mount(UiFormItem, {
      props: { disabled: true },
      slots: { default: () => h(UiInput) },
    })
    expect(wrapper.classes()).toContain('ui-form-item--disabled')
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
  })

  it('required/error: marks the label, control and error message', () => {
    const wrapper = mount(UiFormItem, {
      props: { label: 'Name', required: true, error: 'Name is required' },
      slots: { default: () => h(UiInput) },
    })
    expect(wrapper.get('.ui-form-item__required').text()).toBe('*')
    expect(wrapper.get('.ui-form-item').attributes('aria-invalid')).toBe('true')
    const input = wrapper.get('input')
    expect(input.attributes('aria-required')).toBe('true')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(input.attributes('aria-describedby')).toBe(wrapper.get('.ui-form-item__error').attributes('id'))
    expect(wrapper.classes()).toContain('ui-form-item--error')
  })

  it('validation: required rules read the form model and reset clears errors', async () => {
    const wrapper = mount(UiForm, {
      props: { model: { profile: { email: '' } } },
      slots: {
        default: () => h(UiFormItem, { label: 'Email', prop: 'profile.email', required: true }, () => h(UiInput)),
      },
    })
    const item = wrapper.getComponent(UiFormItem)
    const api = item.vm as unknown as ItemApi
    expect(api.validate()).toBe(false)
    await nextTick()
    expect(wrapper.get('[role="alert"]').text()).toBe('Email is required')
    api.reset()
    await nextTick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
