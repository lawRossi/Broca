import { defineComponent, h } from 'vue'
import type { ComponentToken } from './tokens.ts'

function placeholder(token: ComponentToken) {
  return defineComponent({
    name: `Default${token}`,
    setup(_props, { slots, attrs }) {
      return () => h('div', { class: `ui-default ui-default--${token}`, ...attrs }, slots.default?.() ?? [])
    },
  })
}

export const DEFAULT_COMPONENTS: Readonly<Record<ComponentToken, ReturnType<typeof placeholder>>> = {
  DiffViewer: placeholder('DiffViewer'),
  AudioInput: placeholder('AudioInput'),
  FilePicker: placeholder('FilePicker'),
  Feedback: placeholder('Feedback'),
  SessionPanel: placeholder('SessionPanel'),
  HostActions: placeholder('HostActions'),
}
