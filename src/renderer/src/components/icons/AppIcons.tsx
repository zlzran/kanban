import type React from 'react'
import { Glyph } from './Glyph'

export function FlagIcon({ filled = false }: { filled?: boolean }): React.JSX.Element {
  return <Glyph className={filled ? 'bi bi-flag-fill' : 'bi bi-flag'}><path d="M5 21V4q4-2 8 0t7 0v10q-3 2-7 0t-8 0" fill={filled ? 'currentColor' : 'none'} /></Glyph>
}

/** Matches the sparkle symbol used by the iOS Now entry. */
export function SparklesIcon(): React.JSX.Element {
  return <svg className="sparkles-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
    {/* Web trace of SF Symbols `sparkles`, used by the iOS Now tab. */}
    <path d="M14.45 6.15c.38 2.82 1.13 4.7 2.25 5.82 1.12 1.12 3 1.87 5.82 2.25-2.82.38-4.7 1.13-5.82 2.25-1.12 1.12-1.87 3-2.25 5.82-.38-2.82-1.13-4.7-2.25-5.82-1.12-1.12-3-1.87-5.82-2.25 2.82-.38 4.7-1.13 5.82-2.25 1.12-1.12 1.87-3 2.25-5.82Z" />
    <path d="M5.15 1.25c.19 1.43.57 2.38 1.14 2.95.57.57 1.52.95 2.95 1.14-1.43.19-2.38.57-2.95 1.14-.57.57-.95 1.52-1.14 2.95-.19-1.43-.57-2.38-1.14-2.95-.57-.57-1.52-.95-2.95-1.14 1.43-.19 2.38-.57 2.95-1.14.57-.57.95-1.52 1.14-2.95ZM3.9 9.45c.17 1.25.5 2.08 1 2.58.5.5 1.33.83 2.58 1-1.25.17-2.08.5-2.58 1-.5.5-.83 1.33-1 2.58-.17-1.25-.5-2.08-1-2.58-.5-.5-1.33-.83-2.58-1 1.25-.17 2.08-.5 2.58-1 .5-.5.83-1.33 1-2.58Z" />
  </svg>
}

export function ClockIcon(): React.JSX.Element {
  return <Glyph className="bi bi-clock"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></Glyph>
}

export function VersionHistoryIcon(): React.JSX.Element {
  return <Glyph className="bi bi-version-history"><path d="M3 5v5h5M3 10a9 9 0 1 1 .5 6M12 7v5l3 2" /></Glyph>
}

export function OverdueIcon(): React.JSX.Element {
  return <svg className="overdue-nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.2v5.2l3.3 2M12 3.5V2M5.9 5.9 4.8 4.8" /></svg>
}

export function SearchIcon(): React.JSX.Element {
  return <Glyph className="search-icon"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></Glyph>
}

export function UndoHistoryIcon(): React.JSX.Element {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v2" />
  </svg>
}

export function FootprintIcon(): React.JSX.Element {
  return <Glyph className="visit-history-icon"><path d="M3 5v5h5M3 10a9 9 0 1 1 .5 6M12 7v5l3 2" /></Glyph>
}

export function ReminderBellIcon(): React.JSX.Element {
  return <Glyph className="reminder-bell-icon"><path d="M5.5 10a6.5 6.5 0 0 1 13 0q0 4 2 7H3.5q2-3 2-7ZM10 20q2 2.5 4 0M12 2v1.5" /></Glyph>
}

export function ProjectFocusIcon(): React.JSX.Element {
  return <Glyph className="project-focus-icon"><path d="M3 4h18l-7 8v6l-4 2v-8Z" /></Glyph>
}

export function PrivacyLockIcon({ unlocked = false, flat = false }: { unlocked?: boolean; flat?: boolean }): React.JSX.Element {
  return <Glyph className="privacy-lock-icon">
    {flat ? <>
      <path d="M6.75 11.25h10.5v8H6.75z" />
      {unlocked ? <path d="M9 11.25V8a3.5 3.5 0 0 1 6.5-1.8" /> : <path d="M8.5 11.25V8a3.5 3.5 0 0 1 7 0v3.25" />}
    </> : <>
      <rect x="5.5" y="10.2" width="13" height="10" rx="2.2" />
      {unlocked ? <path d="M9 10.2V7.7a3.5 3.5 0 0 1 6.55-1.72" /> : <path d="M8.3 10.2V7.7a3.7 3.7 0 0 1 7.4 0v2.5" />}
      <circle cx="12" cy="15.1" r="1.15" />
    </>}
  </Glyph>
}

export function CloudSyncIcon({ state = 'idle' }: { state?: 'idle' | 'syncing' | 'success' | 'failed' }): React.JSX.Element {
  if (state === 'syncing') {
    return <Glyph className="cloud-sync-icon syncing">
      <g className="cloud-sync-spinner">
        <path d="M4.8 11.2A7.3 7.3 0 0 1 17.3 6.7" />
        <path d="m17.6 3.9-.15 3.5-3.5-.15" />
        <path d="M19.2 12.8A7.3 7.3 0 0 1 6.7 17.3" />
        <path d="m6.4 20.1.15-3.5 3.5.15" />
      </g>
    </Glyph>
  }
  return <Glyph className={`cloud-sync-icon ${state}`}>
    <path className="cloud-shape" d="M7 19h10a4.5 4.5 0 0 0 1-8.9A6.5 6.5 0 0 0 5.4 9 5.1 5.1 0 0 0 7 19Z" />
    {state === 'success'
      ? <path className="cloud-sync-mark" d="m9.1 13.25 1.9 1.9 4.15-4.25" />
      : state === 'failed'
        ? <path className="cloud-sync-mark" d="m10 11 4 4m0-4-4 4" />
        : null}
  </Glyph>
}

export function KanbanIcon(): React.JSX.Element {
  return <Glyph size={16}>
    <path d="M6 2.5H18Q20 2.5 20 4.5V19.5Q20 21.5 18 21.5H6Q4 21.5 4 19.5V4.5Q4 2.5 6 2.5Z M8 3V21 M11.5 8H16.5" />
  </Glyph>
}

export function AddKanbanIcon(): React.JSX.Element {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v5M7.5 8v7M11.5 8v4M15.5 8v2" />
    <path d="M18 14v8m-4-4h8" strokeWidth="2.2" />
  </svg>
}

export function ViewManagementIcon(): React.JSX.Element {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7" rx="1.6" />
    <rect x="14" y="3" width="7" height="7" rx="1.6" />
    <rect x="3" y="14" width="7" height="7" rx="1.6" />
    <path d="M14 15.5h7M14 19.5h7M16 14v3M19 18v3" />
  </svg>
}

export function MoreIcon(): React.JSX.Element {
  return <Glyph className="more-icon" weight={3.4}><path d="M5 12h.1M12 12h.1M19 12h.1" /></Glyph>
}

export function EyeIcon(): React.JSX.Element {
  return <Glyph className="bi bi-eye"><path d="M2 12q10-16 20 0-10 16-20 0Z" /><circle cx="12" cy="12" r="3" /></Glyph>
}

export function CardTextIcon(): React.JSX.Element {
  return <Glyph className="bi bi-card-text"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 9h10M7 14h6" /></Glyph>
}

export function AssignIcon(): React.JSX.Element {
  return <Glyph className="assign-icon"><path d="M4 5h6v6h11m-4-4 4 4-4 4M4 19h6v-8" /></Glyph>
}

/** Compact paired symbols for kanban execution modes. */
export function ExecutionModeIcon({ mode }: { mode: 'parallel' | 'serial' }): React.JSX.Element {
  if (mode === 'serial') return <Glyph className="execution-mode-icon">
    <circle cx="4" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="20" cy="12" r="2" />
    <path d="M6.5 12h3M14.5 12h3" />
  </Glyph>
  return <Glyph className="execution-mode-icon">
    <path d="M4 8h16M4 16h16" />
  </Glyph>
}

export function RepeatIcon(): React.JSX.Element {
  return <span className="status-letter-icon repeat-letter-icon" aria-hidden="true" />
}

export function WaitingIcon(): React.JSX.Element {
  return <span className="status-letter-icon waiting-letter-icon" aria-hidden="true" />
}

export function CardActionIcon({ name }: { name: 'focus' | 'delete' | 'cancel' }): React.JSX.Element {
  return name === 'focus' ? <Glyph className="focus-session-icon">
    <path d="M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 8l6 4-6 4Z" />
  </Glyph> : name === 'cancel' ? <Glyph className="cancel-card-icon">
    <circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" />
  </Glyph> : <Glyph><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" /></Glyph>
}

export function OverflowIcon({ direction }: { direction: 'right' | 'down' }): React.JSX.Element {
  return <svg className={`bi bi-chevron-double-${direction}`} viewBox="0 0 16 16" aria-hidden="true">
    {direction === 'right' ? <><path d="m1.5 3 5 5-5 5" /><path d="m9 3 5 5-5 5" /></> : <><path d="m3 1.5 5 5 5-5" /><path d="m3 9 5 5 5-5" /></>}
  </svg>
}

// A single template silhouette for desktop and iOS, including a transparent tick.
export function TaskStateIcon({ state }: { state: import('../../../../shared/types/card').CardStatus | 'waiting' }): React.JSX.Element {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    {state === 'done'
      ? <path fill="currentColor" stroke="none" fillRule="evenodd"
          d="M10 1a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM5.4 10.4a.9.9 0 0 1 1.3-1.3l2.1 2.1 4.6-4.6a.9.9 0 0 1 1.3 1.3l-5.25 5.25a.9.9 0 0 1-1.3 0Z" />
      : <circle cx="10" cy="10" r="8.2" strokeDasharray={state === 'staged' ? '3.15 3.29' : undefined} />}
    {state === 'waiting' && <path d="M10 5.5V10l3 1.8" />}
    {state === 'abandoned' && <path strokeWidth="2" d="M8 7.4v5.2m4-5.2v5.2" />}
    {state === 'deleted' && <path d="M7 10h6" />}
  </svg>
}

export function NoteOutlineIcon() {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M3 4h14M3 10h2m3 0h9M3 16h2m3 0h9" />
        </svg>
}

export function NoteRecentsIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v4M7 8h7M7 12h3" />
            <circle cx="17" cy="16.5" r="5.5" /><path d="M17 13.5v3l2 1" />
          </svg>
}
