import type React from 'react'

export function FlagIcon({ filled = false }: { filled?: boolean }): React.JSX.Element {
  return <svg className={filled ? 'bi bi-flag-fill' : 'bi bi-flag'} viewBox="0 0 16 16" aria-hidden="true">
    {filled
      ? <path d="M4 1.35C7.12-.18 9.7 3.08 14.5 1v7.1C9.7 10.18 7.12 6.92 4 8.45V15H3V1.72l1-.37Z" />
      : <path d="M14.778.085A.5.5 0 0 1 15 .5V8a.5.5 0 0 1-.314.464l-.032.013a12.44 12.44 0 0 1-.438.164c-.255.09-.683.228-1.26.368-1.156.28-2.834.559-4.956.559-1.207 0-2.218-.1-3-.242V14.5a.5.5 0 0 1-1 0V.5a.5.5 0 0 1 .757-.429C5.491.51 6.979 1 9 1c1.871 0 3.354-.243 4.369-.49A12.93 12.93 0 0 0 14.759.06l.019-.007.004-.002h.001L14.778.085ZM5 1.149v6.725c.74.157 1.721.266 3 .266 2.038 0 3.644-.267 4.72-.528A11.72 11.72 0 0 0 14 7.199V1.162c-.33.1-.717.2-1.162.308C11.745 1.735 10.184 2 8 2c-1.854 0-3.32-.393-4-.702v-.149Z" />}
  </svg>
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
  return <svg className="bi bi-clock" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.6" /><path d="M8 4.25V8l2.45 1.45" /></svg>
}

export function VersionHistoryIcon(): React.JSX.Element {
  return <svg className="bi bi-version-history" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3.15 3.55A6.1 6.1 0 1 1 1.9 8" /><path d="M1.8 3.1v3.15h3.15M8 4.45V8l2.35 1.4" />
  </svg>
}

export function OverdueIcon(): React.JSX.Element {
  return <svg className="overdue-nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.2v5.2l3.3 2M12 3.5V2M5.9 5.9 4.8 4.8" /></svg>
}

export function SearchIcon(): React.JSX.Element {
  return <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.5" /><path d="m15.7 15.7 4.1 4.1" /></svg>
}

export function FootprintIcon(): React.JSX.Element {
  return <svg className="visit-history-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M11 8.1c-2.55.2-4.65 2.35-4.95 5.3-.35 3.45 1.38 7.4 4.72 7.65 3.2.25 5.58-3.18 5.92-6.55.3-2.9-2.8-6.63-5.69-6.4Z" />
    <circle cx="6.35" cy="7.3" r="1.05" /><circle cx="7.2" cy="4.65" r="1.15" /><circle cx="9.35" cy="2.95" r="1.2" /><circle cx="11.95" cy="2.75" r="1.15" /><circle cx="14.25" cy="4.1" r="1.02" />
  </svg>
}

export function ReminderBellIcon(): React.JSX.Element {
  return <svg className="reminder-bell-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5.8 17.2h12.4c-1.25-1.45-1.75-3.15-1.75-5.3 0-2.9-1.72-5-4.45-5s-4.45 2.1-4.45 5c0 2.15-.5 3.85-1.75 5.3Z" />
    <path d="M9.7 19.15c.4 1.05 1.15 1.55 2.3 1.55s1.9-.5 2.3-1.55M10.55 4.65A1.6 1.6 0 0 1 12 3.7a1.6 1.6 0 0 1 1.45.95" />
  </svg>
}

export function ProjectFocusIcon(): React.JSX.Element {
  return <svg className="project-focus-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.4" />
    <path d="M12 2.2v3M12 18.8v3M2.2 12h3M18.8 12h3" />
  </svg>
}

export function PrivacyLockIcon({ unlocked = false, flat = false }: { unlocked?: boolean; flat?: boolean }): React.JSX.Element {
  return <svg className="privacy-lock-icon" viewBox="0 0 24 24" aria-hidden="true">
    {flat ? <>
      <path d="M6.75 11.25h10.5v8H6.75z" />
      {unlocked ? <path d="M9 11.25V8a3.5 3.5 0 0 1 6.5-1.8" /> : <path d="M8.5 11.25V8a3.5 3.5 0 0 1 7 0v3.25" />}
    </> : <>
      <rect x="5.5" y="10.2" width="13" height="10" rx="2.2" />
      {unlocked ? <path d="M9 10.2V7.7a3.5 3.5 0 0 1 6.55-1.72" /> : <path d="M8.3 10.2V7.7a3.7 3.7 0 0 1 7.4 0v2.5" />}
      <circle cx="12" cy="15.1" r="1.15" />
    </>}
  </svg>
}

export function CloudSyncIcon({ state = 'idle' }: { state?: 'idle' | 'syncing' | 'success' | 'failed' }): React.JSX.Element {
  if (state === 'syncing') {
    return <svg className="cloud-sync-icon syncing" viewBox="0 0 24 24" aria-hidden="true">
      <g className="cloud-sync-spinner">
        <path d="M4.8 11.2A7.3 7.3 0 0 1 17.3 6.7" />
        <path d="m17.6 3.9-.15 3.5-3.5-.15" />
        <path d="M19.2 12.8A7.3 7.3 0 0 1 6.7 17.3" />
        <path d="m6.4 20.1.15-3.5 3.5.15" />
      </g>
    </svg>
  }
  return <svg className={`cloud-sync-icon ${state}`} viewBox="0 0 24 24" aria-hidden="true">
    <path className="cloud-shape" d="M7.1 18.2h10.15a4.05 4.05 0 0 0 .58-8.06A6.2 6.2 0 0 0 6.1 8.75a4.75 4.75 0 0 0 1 9.45Z" />
    {state === 'success'
      ? <path className="cloud-sync-mark" d="m9.1 13.25 1.9 1.9 4.15-4.25" />
      : state === 'failed'
        ? <path className="cloud-sync-mark" d="m10 11 4 4m0-4-4 4" />
        : null}
  </svg>
}

export function MoreIcon(): React.JSX.Element {
  return <svg className="more-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
}

export function EyeIcon(): React.JSX.Element {
  return <svg className="bi bi-eye" viewBox="0 0 16 16" aria-hidden="true"><path d="M16 8s-3-5.5-8-5.5S0 8 0 8s3 5.5 8 5.5S16 8 16 8ZM1.17 8a13.1 13.1 0 0 1 1.66-2.04C4.12 4.67 5.88 3.5 8 3.5s3.88 1.17 5.17 2.46A13.1 13.1 0 0 1 14.83 8a13.1 13.1 0 0 1-1.66 2.04C11.88 11.33 10.12 12.5 8 12.5s-3.88-1.17-5.17-2.46A13.1 13.1 0 0 1 1.17 8Z" /><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM6.5 8a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0Z" /></svg>
}

export function CardTextIcon(): React.JSX.Element {
  return <svg className="bi bi-card-text" viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="2" width="14" height="12" rx="1.5" /><path d="M3.5 5.5h9M3.5 8h6M3.5 10.5h7.5" /></svg>
}

export function AssignIcon(): React.JSX.Element {
  return <svg className="assign-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5h8.5v4H20M16.5 7l3.5 3.5-3.5 3.5M4 10.5v7h12v-3" /></svg>
}

/** Compact paired symbols for kanban execution modes. */
export function ExecutionModeIcon({ mode }: { mode: 'parallel' | 'serial' }): React.JSX.Element {
  if (mode === 'serial') return <svg className="execution-mode-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="4" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="20" cy="12" r="2" />
    <path d="M6.5 12h3M14.5 12h3" />
  </svg>
  return <svg className="execution-mode-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 8h16M4 16h16" />
  </svg>
}

export function RepeatIcon(): React.JSX.Element {
  return <span className="status-letter-icon repeat-letter-icon" aria-hidden="true" />
}

export function WaitingIcon(): React.JSX.Element {
  return <span className="status-letter-icon waiting-letter-icon" aria-hidden="true" />
}

export function CardActionIcon({ name }: { name: 'focus' | 'delete' | 'cancel' }): React.JSX.Element {
  if (name === 'focus') return <svg className="tomato-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 8.2-2.4 2.3-.8 3.6.9 3.5 2.8 2.5 4.5.8 4.5-.8 2.8-2.5.9-3.5-.8-3.6L17 8.2" /><path d="m12 8.8-2.5 1.4.7-2.8-3.1-.8 3-1.1-1.8-2.2 3.4 1.2L12.5 2l1 2.5 3.2-1.2-1.8 2.2 3 1.1-3.1.8.7 2.8L12 8.8Z" /></svg>
  if (name === 'cancel') return <svg className="cancel-card-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.75" />
    <path d="m8.75 8.75 6.5 6.5m0-6.5-6.5 6.5" />
  </svg>
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9 7V4.5h6V7m3 0-.7 12H6.7L6 7m4 4v5m4-5v5" /></svg>
}

export function OverflowIcon({ direction }: { direction: 'right' | 'down' }): React.JSX.Element {
  return <svg className={`bi bi-chevron-double-${direction}`} viewBox="0 0 16 16" aria-hidden="true">
    {direction === 'right' ? <><path d="m1.5 3 5 5-5 5" /><path d="m9 3 5 5-5 5" /></> : <><path d="m3 1.5 5 5 5-5" /><path d="m3 9 5 5 5-5" /></>}
  </svg>
}
