/**
 * Shared, business-free state plumbing for the form primitives.
 *
 * Every control here is usable standalone (v-model props) and automatically
 * participates in UiForm / UiFormItem validation when nested inside them.
 */
import { computed, inject, isVNode, Fragment } from 'vue'
import type { ComputedRef, InjectionKey, Ref, VNode } from 'vue'

export type BrocaSize = 'small' | 'default' | 'large'
export type BrocaValue = string | number | boolean
export type ErrorState = boolean | string
export type LabelPosition = 'top' | 'left' | 'right'

export interface ControlLikeProps {
  disabled?: boolean
  required?: boolean
  error?: ErrorState
}

export interface FormItemApi {
  id: string
  validate: () => boolean
  reset: () => void
}

export interface FormContext {
  disabled: ComputedRef<boolean>
  labelWidth: ComputedRef<string>
  labelPosition: ComputedRef<LabelPosition>
  getModelValue: (path: string) => unknown
  registerItem: (item: FormItemApi) => void
  unregisterItem: (id: string) => void
}

export const formContextKey: InjectionKey<FormContext> = Symbol('broca-ui-form')

export interface FormItemContext {
  id: string
  errorId: string
  label: ComputedRef<string>
  required: ComputedRef<boolean>
  disabled: ComputedRef<boolean>
  invalid: ComputedRef<boolean>
  message: ComputedRef<string>
  controlId: Ref<string>
  setInvalid: (invalid: boolean, message?: string) => void
}

export const formItemContextKey: InjectionKey<FormItemContext> = Symbol('broca-ui-form-item')

export interface CheckboxGroupContext {
  values: ComputedRef<readonly BrocaValue[]>
  disabled: ComputedRef<boolean>
  isChecked: (value: BrocaValue | undefined) => boolean
  toggle: (value: BrocaValue) => void
}

export const checkboxGroupContextKey: InjectionKey<CheckboxGroupContext> = Symbol('broca-ui-checkbox-group')

export interface RadioGroupContext {
  selected: ComputedRef<BrocaValue | undefined>
  disabled: ComputedRef<boolean>
  name: ComputedRef<string>
  isChecked: (value: BrocaValue | undefined) => boolean
  choose: (value: BrocaValue) => void
}

export const radioGroupContextKey: InjectionKey<RadioGroupContext> = Symbol('broca-ui-radio-group')

export interface OptionData {
  label: string
  value: BrocaValue
  disabled: boolean
  raw?: unknown
}

export interface AutocompleteSuggestion {
  value: BrocaValue
  label?: string
  [key: string]: unknown
}

export type AutocompleteItem = string | AutocompleteSuggestion

let optionSeq = 0
let instanceSeq = 0

/** Stable, collision-free ids for ARIA relationships. */
export function nextId(prefix: string): string {
  instanceSeq += 1
  return `${prefix}-${instanceSeq}`
}

/** Read `<UiOption :label :value />` children (including v-for Fragments) without mounting them. */
export function extractOptions(nodes: VNode[]): OptionData[] {
  const options: OptionData[] = []
  const visit = (list: VNode[]) => {
    for (const node of list) {
      if (node.type === Fragment && Array.isArray(node.children)) {
        visit(node.children.filter(isVNode))
        continue
      }
      const props = node.props as Record<string, unknown> | null
      if (props && 'value' in props && props.value !== undefined) {
        const value = props.value as BrocaValue
        options.push({
          value,
          label:
            typeof props.label === 'string' || typeof props.label === 'number' ? String(props.label) : String(value),
          disabled: Boolean(props.disabled),
          raw: props.option,
        })
      }
    }
  }
  visit(nodes)
  return options
}

export function normalizeOption(input: string | OptionData, key = optionSeq++): OptionData {
  if (typeof input === 'string') return { label: input, value: input, disabled: false, raw: input }
  return { ...input, raw: input.raw ?? `option-${key}` }
}

export function valueEquals(a: BrocaValue | undefined, b: BrocaValue | undefined): boolean {
  if (a === undefined || b === undefined) return false
  return Object.is(a, b) || String(a) === String(b)
}

export function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)
}

export function useControlState(props: ControlLikeProps) {
  const formItem = inject(formItemContextKey, null)
  const form = inject(formContextKey, null)
  const disabled = computed(
    () => Boolean(props.disabled) || Boolean(formItem?.disabled.value) || Boolean(form?.disabled.value),
  )
  const required = computed(() => Boolean(props.required) || Boolean(formItem?.required.value))
  const invalid = computed(() => Boolean(props.error) || Boolean(formItem?.invalid.value))
  const message = computed(() => {
    if (typeof props.error === 'string') return props.error
    return formItem?.message.value ?? ''
  })
  const controlId = computed(() => formItem?.controlId.value)
  const errorId = computed(() => (invalid.value ? formItem?.errorId : undefined))
  const describedBy = computed(() => (invalid.value && message.value ? formItem?.errorId : undefined))
  return { formItem, disabled, required, invalid, message, controlId, errorId, describedBy }
}
