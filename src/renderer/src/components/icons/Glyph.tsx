import type { ReactNode } from 'react'
import './icons.css'

export function Glyph({ children, className, size = 16, weight = 1.75 }: {
  children: ReactNode; className?: string; size?: number | string; weight?: number
}): React.JSX.Element {
  return <svg aria-hidden="true" className={className} viewBox="0 0 24 24" width={size} height={size}>
    <g fill="none" stroke="currentColor" strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round">{children}</g>
  </svg>
}

function lineIcon(path: string, filled = false, weight = 1.8) {
  return function Icon({ className = '' }: { className?: string }): React.JSX.Element {
    return <span className={`anticon yishan-icon ${className}`} aria-hidden="true">
      <Glyph size="1em" weight={weight}><path d={path} fill={filled ? 'currentColor' : 'none'} /></Glyph>
    </span>
  }
}

export const BoldIcon = lineIcon('M6 4h7a4 4 0 0 1 0 8H6Zm0 8h8a4 4 0 0 1 0 8H6Z', false, 2.5)
export const ItalicIcon = lineIcon('M10 4h9M5 20h9M15 4 9 20')
export const StrikeIcon = lineIcon('M18 7c-2-5-13-4-11 2M3 12h18m-4 3c2 6-9 7-11 2')
export const HighlightIcon = lineIcon('m5 13 6 6 10-10-6-6ZM7 15l-4 4h6l1-1M3 22h17')
export const QuoteIcon = lineIcon('M4 6h6v7l-4 5H4l3-6H4ZM14 6h6v7l-4 5h-2l3-6h-3Z')
export const PlusOutlined = lineIcon('M5 12h14M12 5v14')
export const RightOutlined = lineIcon('m9 5 7 7-7 7')
export const DownOutlined = lineIcon('m5 9 7 7 7-7')
export const CheckOutlined = lineIcon('m4 12 5 5L20 6')
export const ArrowUpOutlined = lineIcon('M12 20V4m-7 7 7-7 7 7')
export const ArrowDownOutlined = lineIcon('M12 4v16m-7-7 7 7 7-7')
export const FolderOutlined = lineIcon('M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z')
export const FileTextOutlined = lineIcon('M6 2.5h8l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4q0-1.5 1-1.5ZM13.5 3v5H19M9 12h6m-6 4h4')
export const TagOutlined = lineIcon('M3 5q0-2 2-2h7l8.5 8.5q1.5 1.5 0 3l-6 6q-1.5 1.5-3 0L3 12ZM8 8h.5')
export const TagsOutlined = lineIcon('M2 6h8l8 8-7 7-9-9ZM7 11h.5M7 2h5l10 10')
export const SyncOutlined = lineIcon('M4 10a8 8 0 0 1 14-3l2 2m0-5v5h-5M20 14a8 8 0 0 1-14 3l-2-2m0 5v-5h5')
export const RecurrenceRuleIcon = lineIcon(
  'M8.5 21H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v3M7 2v4m9-4v4M3 9h17' +
  'M21.5 15.5a5 5 0 1 0 0 4M21.5 12v3.5H18'
)
export const HourglassOutlined = lineIcon('M5 3h14M5 21h14M7 3v3q0 3 5 6-5 3-5 6v3M17 3v3q0 3-5 6 5 3 5 6v3M10 7h4m-4 10h4')
export const ProjectOutlined = lineIcon('M3 3h18v18H3ZM7.5 7v9M12 7v5m4.5-5v7')
export const PushpinOutlined = lineIcon('m14 3 7 7-3 1-4 4-.5 4.5-9-9L9 10l4-4ZM9 15l-6 6')
export const FormOutlined = lineIcon('M11 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-6M9 15l1-4 9-9 3 3-9 9Z')
export const AppstoreAddOutlined = lineIcon('M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 17.5h7M17.5 14v7')
export const EyeInvisibleOutlined = lineIcon('M3 3l18 18M9 5.5Q16 3 22 12l-3 4M5 8l-3 4q6 9 14 6M10 10a3 3 0 0 0 4 4')
export const MenuFoldOutlined = lineIcon('M3 4h18v16H3ZM9 4v16m8-11-3 3 3 3')
export const MenuUnfoldOutlined = lineIcon('M3 4h18v16H3ZM9 4v16m5-11 3 3-3 3')
export const MoreOutlined = lineIcon('M12 5v.2M12 12v.2M12 19v.2', false, 3.2)
export const LinkOutlined = lineIcon('m9 15 6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M7 10l-2 2a5 5 0 0 0 7 7l2-2')
export const PictureOutlined = lineIcon('M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 5-6 4 5M9 8h.4')
export const CheckSquareOutlined = lineIcon('M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3Zm1 9 3.5 3.5L17 9')
export const UnorderedListOutlined = lineIcon('M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1')
export const OrderedListOutlined = lineIcon('M10 7h11M10 17h11M3 5l2-1v6m-2 5q2-3 3 0 0 1-3 4h3')
export const UndoOutlined = lineIcon('M4 5v6h6M4 11q4-6 10-4t6 11')
export const RedoOutlined = lineIcon('M20 5v6h-6m6 0q-4-6-10-4T4 18')
export const AimOutlined = lineIcon('M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v4m0 12v4M2 12h4m12 0h4m-10 0h.1')
export const PlayCircleOutlined = lineIcon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 8l6 4-6 4Z')
export const PushpinFilled = lineIcon('m14 3 7 7-3 1-4 4-.5 4.5-9-9L9 10l4-4ZM9 15l-6 6', true)

// Shared utility glyphs for controls without a dedicated product icon.
export const Archive = lineIcon('M3 4h18v5H3zM5 9v11h14V9M10 13h4')
export const Branch = lineIcon('M6 3v18M6 15q12 0 12-10m-4 4 4-4 4 4')
export const Sort = lineIcon('M7 20V4L3 8m4-4 4 4M17 4v16l-4-4m4 4 4-4')
export const BellOff = lineIcon('M3 3l18 18M9 5q9-4 9 7v2M6 8q0 6-2 9h13M10 20q2 2 4 0')
export const Done = lineIcon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6')
export const Empty = lineIcon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z')
export const Left = lineIcon('m15 5-7 7 7 7')
export const Up = lineIcon('m5 15 7-7 7 7')
export const Warning = lineIcon('M12 3 2 20h20ZM12 9v5m0 3v.1')
export const Storage = lineIcon('M3 13h18v7H3ZM3 13l3-9h12l3 9M16 16.5h1')
export const Info = lineIcon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 8v.1m0 3v5')
export const FilterActive = lineIcon('M3 4h18l-7 8v6l-4 2v-8Z', true)
export const BrokenLink = lineIcon('M9 5V2M5 9H2m13 10v3m4-7h3M8 11l-4 4a4 4 0 0 0 5 5l4-4m3-3 4-4a4 4 0 0 0-5-5l-4 4')
export const Pause = lineIcon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 9v6m4-6v6')
export const Close = lineIcon('M6 6l12 12M6 18 18 6')
export const Display = lineIcon('M3 4h18v13H3ZM12 17v3m-4 0h8')
export const Keyboard = lineIcon('M2 5h20v14H2ZM6 9h.1m4 0h.1m4 0h.1m4 0h.1M6 12h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8')
