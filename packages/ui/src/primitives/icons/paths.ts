import type { IconName } from './names.ts'

/** One drawable path: `filled` marks solid glyphs, the rest are stroked line art. */
export interface IconPath {
  readonly d: string
  readonly filled?: boolean
  /** Cut holes out of a solid glyph (e.g. the exclamation mark of WarningFilled). */
  readonly evenodd?: boolean
}

const RING = 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20'
const TRIANGLE = 'M12 3l10 18H2z'

/**
 * Simple geometric SVG path approximations, keyed by every IconName.
 * Coordinates use the shared 24x24 viewBox of UiIcon; no external assets.
 */
export const ICON_PATHS: Record<IconName, readonly IconPath[]> = {
  ArrowLeft: [{ d: 'M19 12H5' }, { d: 'M11 6l-6 6 6 6' }],
  ArrowRight: [{ d: 'M5 12h14' }, { d: 'M13 6l6 6-6 6' }],
  Bell: [{ d: 'M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9z' }, { d: 'M10 21h4' }],
  Calendar: [{ d: 'M4 5h16v16H4z' }, { d: 'M8 3v4' }, { d: 'M16 3v4' }, { d: 'M4 10h16' }],
  ChatDotRound: [
    { d: 'M21 12a9 9 0 0 1-13 8L3 21l1-5a9 9 0 1 1 17-4z' },
    { d: 'M7.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true },
    { d: 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true },
    { d: 'M14.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true },
  ],
  ChatRound: [{ d: 'M21 12a9 9 0 0 1-13 8L3 21l1-5a9 9 0 1 1 17-4z' }],
  Check: [{ d: 'M4 12l5 5L20 6' }],
  CircleCheck: [{ d: RING }, { d: 'M8 12l3 3 5-6' }],
  CircleClose: [{ d: RING }, { d: 'M9 9l6 6' }, { d: 'M15 9l-6 6' }],
  Clock: [{ d: RING }, { d: 'M12 7v5l4 2' }],
  Close: [{ d: 'M6 6l12 12' }, { d: 'M18 6L6 18' }],
  Connection: [
    { d: 'M5 12a3 3 0 1 0 0-6a3 3 0 1 0 0 6' },
    { d: 'M19 18a3 3 0 1 0 0-6a3 3 0 1 0 0 6' },
    { d: 'M7 10l10 6' },
  ],
  Delete: [{ d: 'M4 7h16' }, { d: 'M9 7V4h6v3' }, { d: 'M6 7l1 14h10l1-14z' }, { d: 'M10 11v6' }, { d: 'M14 11v6' }],
  Document: [{ d: 'M6 2h8l4 4v16H6z' }, { d: 'M14 2v5h4' }, { d: 'M9 12h6' }, { d: 'M9 16h6' }],
  Download: [{ d: 'M12 3v12' }, { d: 'M7 11l5 5 5-5' }, { d: 'M4 20h16' }],
  Edit: [{ d: 'M4 20l4-1L19 8l-3-3L5 16z' }, { d: 'M14 6l3 3' }],
  Folder: [{ d: 'M3 6h7l2 2h9v12H3z' }],
  FolderOpened: [{ d: 'M3 6h7l2 2h9v2' }, { d: 'M3 8h16l-2 10H5z' }],
  Headset: [
    { d: 'M4 14v-2a8 8 0 0 1 16 0v2' },
    { d: 'M4 13h3v6H6a2 2 0 0 1-2-2z' },
    { d: 'M20 13h-3v6h1a2 2 0 0 0 2-2z' },
  ],
  House: [{ d: 'M3 11l9-8 9 8' }, { d: 'M5 10v10h14V10' }, { d: 'M10 20v-6h4v6' }],
  InfoFilled: [{ d: RING }, { d: 'M12 11v6' }, { d: 'M11 6a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true }],
  Link: [{ d: 'M10 14a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1' }, { d: 'M14 10a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1' }],
  Loading: [{ d: 'M12 3a9 9 0 0 1 9 9' }, { d: 'M21 12a9 9 0 0 1-9 9' }],
  Message: [{ d: 'M4 4h16v12H8l-4 4z' }],
  MoreFilled: [
    { d: 'M5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', filled: true },
    { d: 'M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', filled: true },
    { d: 'M16 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', filled: true },
  ],
  Paperclip: [{ d: 'M9 7v10a3 3 0 0 0 6 0V6a4 4 0 0 0-8 0v11a5 5 0 0 0 10 0V7' }],
  Plus: [{ d: 'M12 5v14' }, { d: 'M5 12h14' }],
  QuestionFilled: [
    { d: RING },
    { d: 'M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4' },
    { d: 'M11 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true },
  ],
  Refresh: [
    { d: 'M20 11a8 8 0 0 0-14-4L4 9' },
    { d: 'M4 4v5h5' },
    { d: 'M4 13a8 8 0 0 0 14 4l2-2' },
    { d: 'M20 20v-5h-5' },
  ],
  Search: [{ d: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14' }, { d: 'M16 16l5 5' }],
  Setting: [
    { d: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8' },
    {
      d: 'M12 2l1.5 3 3.5.7 2.7-1.7 1.5 2.6-1.7 3.4 1.7 3.4-1.5 2.6-2.7-1.7-3.5.7L12 22l-1.5-3-3.5-.7-2.7 1.7-1.5-2.6 1.7-3.4-1.7-3.4 1.5-2.6 2.7 1.7 3.5-.7z',
    },
  ],
  StarFilled: [{ d: 'M12 2l3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5L7 14.5l-5-5 7-1z', filled: true }],
  Tools: [{ d: 'M14 6a4 4 0 0 0 5 5l-8 8-3-3z' }, { d: 'M5 4l4 4-2 2-4-4z' }, { d: 'M15 3l6 6-2 2-6-6z' }],
  Upload: [{ d: 'M12 21V9' }, { d: 'M7 13l5-5 5 5' }, { d: 'M4 4h16' }],
  User: [{ d: 'M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8' }, { d: 'M4 21c0-4 3.5-6 8-6s8 2 8 6' }],
  UserFilled: [
    { d: 'M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8', filled: true },
    { d: 'M4 21c0-4 3.5-6 8-6s8 2 8 6z', filled: true },
  ],
  VideoPause: [{ d: 'M3 5h18v14H3z' }, { d: 'M9 9v6' }, { d: 'M15 9v6' }],
  VideoPlay: [{ d: 'M3 5h18v14H3z' }, { d: 'M10 9l6 3-6 3z', filled: true }],
  Warning: [{ d: TRIANGLE }, { d: 'M12 9v5' }, { d: 'M11 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0', filled: true }],
  WarningFilled: [{ d: `${TRIANGLE} M11.2 9h1.6v5h-1.6z M11 16h2v2h-2z`, filled: true, evenodd: true }],
}

export const ICON_VIEW_BOX = '0 0 24 24'
