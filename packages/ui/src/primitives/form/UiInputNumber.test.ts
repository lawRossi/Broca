import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiInputNumber from './UiInputNumber.vue'

describe('UiInputNumber', () => {
  it('default: exposes spinbutton value and bounds', () => {
    const wrapper = mount(UiInputNumber, { props: { modelValue: 5, min: 1, max: 10 } })
    const input = wrapper.get('input[role="spinbutton"]')
    expect(input.attributes('aria-valuenow')).toBe('5')
    expect(input.attributes('aria-valuemin')).toBe('1')
    expect(input.attributes('aria-valuemax')).toBe('10')
    expect((input.element as HTMLInputElement).value).toBe('5')
  })

  it('hover/focus: tracks pointer and focus state', async () => {
    const wrapper = mount(UiInputNumber)
    await wrapper.trigger('mouseenter')
    expect(wrapper.classes()).toContain('ui-input-number--hover')
    await wrapper.get('input').trigger('focusin')
    expect(wrapper.classes()).toContain('ui-input-number--focus')
    await wrapper.trigger('mouseleave')
    await wrapper.get('input').trigger('focusout')
    expect(wrapper.classes()).not.toContain('ui-input-number--hover')
    expect(wrapper.classes()).not.toContain('ui-input-number--focus')
  })

  it('disabled: blocks stepping and exposes aria-disabled', async () => {
    const wrapper = mount(UiInputNumber, { props: { disabled: true, modelValue: 2 } })
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input').attributes('aria-disabled')).toBe('true')
    expect(wrapper.findAll('button').every((button) => button.attributes('disabled') !== undefined)).toBe(true)
    await wrapper.get('input').trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('required/error: exposes validation ARIA and message', () => {
    const wrapper = mount(UiInputNumber, { props: { required: true, error: 'Invalid number' } })
    expect(wrapper.get('input').attributes('aria-required')).toBe('true')
    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[role="alert"]').text()).toBe('Invalid number')
    expect(wrapper.classes()).toContain('ui-input-number--error')
  })

  it('right-positioned steppers live inside the input frame (Element-Plus-like)', async () => {
    const wrapper = mount(UiInputNumber, { props: { modelValue: 5 } })
    expect(wrapper.classes()).toContain('ui-input-number--controls-right')
    const steppers = wrapper.get('.ui-input-number__steps')
    expect(steppers.findAll('button')).toHaveLength(2)
    // 增加/减少按钮顺序固定：先 +，后 −（main 的 ElInputNumber 同款纵向排列）
    expect(steppers.findAll('button').map((button) => button.text())).toEqual(['+', '−'])
    await steppers.findAll('button')[0]?.trigger('click')
    await steppers.findAll('button')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[6], [4]])
  })

  it('keyboard: ArrowUp/ArrowDown step and change clamps to bounds', async () => {
    const wrapper = mount(UiInputNumber, { props: { modelValue: 5, min: 1, max: 10 } })
    const input = wrapper.get('input')
    await input.trigger('keydown', { key: 'ArrowUp' })
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[6], [4]])
    await input.setValue('20')
    expect(wrapper.emitted('update:modelValue')).toEqual([[6], [4], [10]])
    expect(wrapper.emitted('change')).toEqual([[6], [4], [10]])
  })
})
