import { h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiForm from './UiForm.vue'
import UiFormItem from './UiFormItem.vue'
import UiInput from './UiInput.vue'

interface FormApi {
  validate: () => boolean
}

describe('UiForm', () => {
  it('default: renders a form with slot content and label position', () => {
    const wrapper = mount(UiForm, { slots: { default: () => h('p', 'content') } })
    expect(wrapper.get('form').text()).toBe('content')
    expect(wrapper.classes()).toContain('ui-form--top')
    expect(wrapper.get('form').attributes('aria-disabled')).toBeUndefined()
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiForm)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-form--hover')
    await wrapper.get('form').trigger('focusin')
    expect(wrapper.classes()).toContain('ui-form--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('form').trigger('focusout')
    expect(wrapper.classes()).not.toContain('ui-form--hover')
    expect(wrapper.classes()).not.toContain('ui-form--focus')
  })

  it('disabled: propagates disabled to form items', () => {
    const wrapper = mount(UiForm, {
      props: { disabled: true },
      slots: { default: () => h(UiFormItem, { label: 'Name' }, () => h(UiInput)) },
    })
    expect(wrapper.get('form').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-form--disabled')
    expect(wrapper.get('.ui-form-item').classes()).toContain('ui-form-item--disabled')
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
  })

  it('required/error: exposes invalid ARIA at form level', () => {
    const wrapper = mount(UiForm, { props: { error: 'Invalid form' } })
    expect(wrapper.get('form').attributes('aria-invalid')).toBe('true')
    expect(wrapper.classes()).toContain('ui-form--error')
  })

  it('validation + submit: validate() aggregates required items and submit is emitted', async () => {
    const wrapper = mount(UiForm, {
      props: { model: { name: '' } },
      slots: {
        default: () => h(UiFormItem, { label: 'Name', prop: 'name', required: true }, () => h(UiInput)),
      },
    })
    const api = wrapper.vm as unknown as FormApi
    expect(api.validate()).toBe(false)
    await nextTick()
    expect(wrapper.get('[role="alert"]').text()).toContain('Name is required')
    await wrapper.setProps({ model: { name: 'Ada' } })
    expect(api.validate()).toBe(true)
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })
})
