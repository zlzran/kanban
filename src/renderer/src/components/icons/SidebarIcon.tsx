import type { SidebarItemId } from '../../../../shared/types'

type IconName = SidebarItemId | 'more' | 'settings'

const shapes: Record<IconName, React.JSX.Element> = {
  boards: <><rect x="2.5" y="3" width="19" height="18" rx="3" /><path className="rail-cutout" d="M7.5 7.5v9m4.5-9v4m4.5-4v6.5" /></>,
  inbox: <><path d="M3 12.5 6.5 5h11l3.5 7.5V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path className="rail-cutout" d="M4 12.5h4l1.5 3h5l1.5-3h4" /></>,
  now: <path d="M2 16h20M6 20h12M6 16a6 6 0 0 1 12 0M12 3v3M4 6.5 6 8.5M20 6.5l-2 2" />,
  overdue: <><rect x="3" y="5" width="18" height="16" rx="3" /><path className="rail-cutout" d="M7.5 3v4m9-4v4M3 10h18M7.5 15h3" /></>,
  habits: <><circle cx="12" cy="12" r="9.25" /><path className="rail-cutout" d="m7.5 12 3 3 6-6" /></>,
  tags: <><path d="M3 5a2 2 0 0 1 2-2h7l9 9a1.6 1.6 0 0 1 0 2.2L14.2 21a1.6 1.6 0 0 1-2.2 0l-9-9z" /><circle className="rail-cutout" cx="8" cy="8" r="1.25" /></>,
  statistics: <path d="M10 3.5a9 9 0 1 0 10.5 10.5H10zM14 2.5V10h7.5A9 9 0 0 0 14 2.5Z" />,
  more: <path strokeWidth="3.2" d="M5 12h.01M12 12h.01M19 12h.01" />,
  settings: <><path d="m10 2-1 3-2 .9-3-.4-2 3.4 2.1 2.3v1.6L2 15.1l2 3.4 3-.4 2 .9 1 3h4l1-3 2-.9 3 .4 2-3.4-2.1-2.3v-1.6L22 8.9l-2-3.4-3 .4-2-.9-1-3z" /><circle className="rail-cutout" cx="12" cy="12" r="3.3" /></>
}

export function SidebarIcon({ name }: { name: IconName }): React.JSX.Element {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{shapes[name]}</svg>
}
