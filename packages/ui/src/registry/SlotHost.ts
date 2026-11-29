import { defineComponent } from 'vue'
import type { SlotName } from './tokens.ts'

/** Explicit slot protocol: only the declared names are forwarded by Phase 4 hosts. */
export const SlotHost = defineComponent({
  name: 'SlotHost',
  props: {
    name: { type: String as () => SlotName, required: true },
  },
  setup(props, { slots }) {
    return () => {
      const content = slots[props.name]?.({}) ?? slots.default?.({})
      return content ?? null
    }
  },
})
