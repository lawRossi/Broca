/**
 * Single source of truth for the shared icon vocabulary.
 *
 * The names mirror the semantic names used by both applications before the
 * `el-icon` migration; `verify-icons.mjs` checks this list against the icons
 * actually referenced by the web and VS Code sources.
 */
export const ICON_NAMES = [
  'ArrowLeft',
  'ArrowRight',
  'Bell',
  'Calendar',
  'ChatDotRound',
  'ChatRound',
  'Check',
  'CircleCheck',
  'CircleClose',
  'Clock',
  'Close',
  'Connection',
  'Delete',
  'Document',
  'Download',
  'Edit',
  'Folder',
  'FolderOpened',
  'Headset',
  'House',
  'InfoFilled',
  'Link',
  'Loading',
  'Message',
  'MoreFilled',
  'Paperclip',
  'Plus',
  'QuestionFilled',
  'Refresh',
  'Search',
  'Setting',
  'StarFilled',
  'Tools',
  'Upload',
  'User',
  'UserFilled',
  'VideoPause',
  'VideoPlay',
  'Warning',
  'WarningFilled',
] as const

export type IconName = (typeof ICON_NAMES)[number]

export const ICON_NAME_SET: ReadonlySet<string> = new Set<string>(ICON_NAMES)
