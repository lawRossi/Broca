/** The only extension tokens allowed in the UI registry (Task 2.3 contract). */
export const COMPONENT_TOKENS = [
  'DiffViewer',
  'AudioInput',
  'FilePicker',
  'Feedback',
  'SessionPanel',
  'HostActions',
] as const

export type ComponentToken = (typeof COMPONENT_TOKENS)[number]

export const SLOT_NAMES = [
  'header',
  'banner',
  'left',
  'right',
  'dialogs',
  'message-actions',
  'turn-footer',
  'diff-viewer',
  'header-actions',
] as const

export type FixedSlotName = (typeof SLOT_NAMES)[number]
export type SlotName = FixedSlotName | `tool-${string}`

export const CAPABILITIES = ['nativeAudio', 'nativeFilePicker', 'treeView', 'diffEditor', 'clipboard'] as const
export type CapabilityName = (typeof CAPABILITIES)[number]
