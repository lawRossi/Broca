import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiAutocomplete from './UiAutocomplete.vue'

const suggestions = ['/workspace/a', '/workspace/b']

describe('UiAutocomplete', () => {
  it('default: renders a combobox without suggestions', () => {
    const wrapper = mount(UiAutocomplete, { props: { modelValue: '', suggestions } })
    const input = wrapper.get('input[role="combobox"]')
    expect(input.attributes('aria-expanded')).toBe('false')
    expect(input.attributes('aria-autocomplete')).toBe('list')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
  })

  it('hover/focus: tracks pointer/focus and opens on focus by default', async () => {
    const wrapper = mount(UiAutocomplete, { props: { suggestions } })
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-autocomplete--hover')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.classes()).toContain('ui-autocomplete--focus')
    expect(wrapper.get('input').attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2)
  })

  it('disabled: cannot open and exposes aria-disabled', async () => {
    const wrapper = mount(UiAutocomplete, { props: { disabled: true, suggestions } })
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    await wrapper.get('input').trigger('focus')
    expect(wrapper.get('input').attributes('aria-expanded')).toBe('false')
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiAutocomplete, { props: { required: true, error: 'Path required' } })
    const input = wrapper.get('input')
    expect(input.attributes('aria-required')).toBe('true')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Path required')
    expect(wrapper.classes()).toContain('ui-autocomplete--error')
  })

  it('keyboard: typing, ArrowDown + Enter select an item and Escape closes', async () => {
    const wrapper = mount(UiAutocomplete, {
      props: { suggestions, triggerOnFocus: false, clearable: true, modelValue: '' },
      slots: { default: ({ item }: { item: unknown }) => `path: ${String(item)}` },
    })
    const input = wrapper.get('input')
    await input.setValue('/workspace')
    expect(input.attributes('aria-expanded')).toBe('true')
    expect(wrapper.get('[role="option"]').text()).toBe('path: /workspace/a')
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(input.attributes('aria-activedescendant')).toBeDefined()
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['/workspace'], ['/workspace/b']])
    expect(wrapper.emitted('select')).toEqual([['/workspace/b']])
    await input.trigger('keydown', { key: 'Escape' })
    expect(input.attributes('aria-expanded')).toBe('false')
    await wrapper.setProps({ modelValue: '/workspace' })
    await wrapper.get('[aria-label="Clear input"]').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
  })
})
