import { defineComponent, h, inject } from 'vue'
import { BrocaCapabilitiesKey, type CapabilityProvider } from './keys.ts'
import type { CapabilityName } from './tokens.ts'

const NO_CAPABILITIES: CapabilityProvider = { has: () => false }

export const CapabilityGate = defineComponent({
  name: 'CapabilityGate',
  props: {
    name: { type: String as () => CapabilityName, required: true },
  },
  setup(props, { slots }) {
    const capabilities = inject(BrocaCapabilitiesKey, NO_CAPABILITIES)
    return () => (capabilities.has(props.name) ? (slots.default?.() ?? null) : (slots.fallback?.() ?? null))
  },
})

// Keep `h` referenced for consumers that want to compose capability UI.
export const renderCapabilityFallback = (message: string) => h('span', { class: 'ui-capability-fallback' }, message)
