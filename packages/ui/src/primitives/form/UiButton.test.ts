import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import UiButton from './UiButton.vue'

describe('UiButton', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('default: renders an accessible native button', () => {
    const wrapper = mount(UiButton, { slots: { default: 'Save' } })
    const button = wrapper.get('button')
    expect(button.text()).toBe('Save')
    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('aria-disabled')).toBeUndefined()
    expect(button.classes().filter((name) => name === 'ui-button--default')).toHaveLength(1)
  })

  it('hover/focus: tracks pointer and keyboard focus with state classes', async () => {
    const wrapper = mount(UiButton)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-button--hover')
    await wrapper.trigger('focus')
    expect(wrapper.classes()).toContain('ui-button--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.trigger('blur')
    expect(wrapper.classes()).not.toContain('ui-button--hover')
    expect(wrapper.classes()).not.toContain('ui-button--focus')
  })

  it('touch devices: a synthetic mouseenter never latches the hover state', async () => {
    // 回归（移动端 chat 页）：触摸设备上浏览器会补发 mouseenter 但不补 mouseleave，
    // 于是按过的按钮一直停在 hover 高亮态。没有 hover 能力时根本不进 hover 分支。
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    const wrapper = mount(UiButton)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).not.toContain('ui-button--hover')
    await wrapper.trigger('mouseleave')
    expect(wrapper.classes()).not.toContain('ui-button--hover')
  })

  it('disabled: blocks clicks and exposes aria-disabled', async () => {
    const wrapper = mount(UiButton, { props: { disabled: true } })
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    expect(wrapper.get('button').attributes('aria-disabled')).toBe('true')
    expect(wrapper.classes()).toContain('ui-button--disabled')
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and danger styling', () => {
    const wrapper = mount(UiButton, { props: { required: true, error: 'Invalid' } })
    expect(wrapper.get('button').attributes('aria-required')).toBe('true')
    expect(wrapper.get('button').attributes('aria-invalid')).toBe('true')
    expect(wrapper.classes()).toContain('ui-button--error')
  })

  it('keyboard: button semantics activate on click and loading blocks activation', async () => {
    const wrapper = mount(UiButton, { props: { nativeType: 'submit' } })
    expect(wrapper.get('button').element.tagName).toBe('BUTTON')
    expect(wrapper.get('button').attributes('type')).toBe('submit')
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
    await wrapper.setProps({ loading: true })
    expect(wrapper.get('button').attributes('aria-busy')).toBe('true')
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
  })
})
