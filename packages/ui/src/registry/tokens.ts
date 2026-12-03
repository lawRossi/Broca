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

/**
 * Capability names an extension may declare in `requires`.
 *
 * `screenCapture` is a **browser** capability (not a native-host one): it is true only in a
 * secure context that exposes `navigator.mediaDevices.getDisplayMedia`. It lives next to the
 * native flags because `requires` has exactly one whitelist — adding a name here is the only
 * way to make `extension.json` accept it (see `packages/features/src/extensions/manifest.ts`).
 */
export const CAPABILITIES = [
  'nativeAudio',
  'nativeFilePicker',
  'treeView',
  'diffEditor',
  'clipboard',
  'screenCapture',
] as const
export type CapabilityName = (typeof CAPABILITIES)[number]
