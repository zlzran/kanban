import { memo, useEffect, useState } from 'react'
import { CalendarOutlined, CheckSquareOutlined, LineChartOutlined, MailOutlined, ProjectOutlined, TagsOutlined } from '@ant-design/icons'
import { FlagIcon } from '../components/icons/AppIcons'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import { formatShortcut } from '../utils/shortcuts'
import type { AppView, ShortcutSettings, VisitHistoryDestination } from '../../../shared/types'

export type { AppView }
export type VisitHistoryEntry = Pick<VisitHistoryDestination, 'key' | 'label' | 'detail' | 'visitedAt'>

export interface AppSidebarProps {
  view: AppView
  shortcuts: Pick<ShortcutSettings, 'boards' | 'inboxView' | 'important' | 'plan' | 'tags' | 'settings'>
  onViewChange: (view: AppView) => void
}

export const AppSidebar = memo(function AppSidebar({ view, shortcuts, onViewChange }: AppSidebarProps): React.JSX.Element {
  const shortcutTitle = (label: string, shortcut: string): string => formatLocalized(
    '{label} · {shortcut}',
    '{label} · {shortcut}',
    { label, shortcut: formatShortcut(shortcut) }
  )
  const navigateOnPointerDown = (nextView: AppView) => (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button === 0 && view !== nextView) onViewChange(nextView)
  }
  return <aside className="sidebar" onPointerDownCapture={() => window.dispatchEvent(new Event('cardex:dismiss-bottom-popovers'))}>
    <button className={view === 'boards' ? 'brand-mark active' : 'brand-mark'} onPointerDown={navigateOnPointerDown('boards')} onClick={() => onViewChange('boards')} title={shortcutTitle(localize("项目主页", "Projects"), shortcuts.boards)} aria-label={localize("项目主页", "Projects")}>
      <ProjectOutlined className="projects-nav-icon" aria-hidden="true" />
    </button>
    <nav>
      <button className={view === 'inbox' ? 'nav-button active' : 'nav-button'} onPointerDown={navigateOnPointerDown('inbox')} onClick={() => onViewChange('inbox')} title={shortcutTitle(localize("收件箱", "Inbox"), shortcuts.inboxView)} aria-label={localize("收件箱", "Inbox")}>
        <MailOutlined className="inbox-nav-icon" />
      </button>
      <button className={view === 'overdue' ? 'nav-button overdue-nav-button active' : 'nav-button overdue-nav-button'} onPointerDown={navigateOnPointerDown('overdue')} onClick={() => onViewChange('overdue')} title={shortcutTitle(localize("计划", "Plan"), shortcuts.plan)} aria-label={localize("计划", "Plan")}>
        <CalendarOutlined className="schedule-nav-icon" aria-hidden="true" />
      </button>
      <button className={view === 'flagged' ? 'nav-button active' : 'nav-button'} onPointerDown={navigateOnPointerDown('flagged')} onClick={() => onViewChange('flagged')} title={shortcutTitle(localize("重要", "Important"), shortcuts.important)} aria-label={localize("重要", "Important")}><FlagIcon filled={view === 'flagged'} /></button>
      <button className={view === 'habits' ? 'nav-button active' : 'nav-button'} onPointerDown={navigateOnPointerDown('habits')} onClick={() => onViewChange('habits')} title={localize('习惯', 'Habits')} aria-label={localize('习惯', 'Habits')}>
        <CheckSquareOutlined className="habits-nav-icon" />
      </button>
      <button className={view === 'tags' ? 'nav-button active' : 'nav-button'} onPointerDown={navigateOnPointerDown('tags')} onClick={() => onViewChange('tags')} title={shortcutTitle(localize('Tag', 'Tag'), shortcuts.tags)} aria-label={localize('Tag', 'Tag')}>
        <TagsOutlined className="tags-nav-icon" />
      </button>
      <button className={view === 'statistics' ? 'nav-button active' : 'nav-button'} onPointerDown={navigateOnPointerDown('statistics')} onClick={() => onViewChange('statistics')} title={localize("统计", "Statistics")} aria-label={localize("统计", "Statistics")}>
        <LineChartOutlined className="statistics-nav-icon" />
      </button>
    </nav>
    <div className="sidebar-footer">
      <button className={view === 'settings' ? 'settings-button active' : 'settings-button'} onPointerDown={navigateOnPointerDown('settings')} onClick={() => onViewChange('settings')} title={shortcutTitle(localize("设置", "Settings"), shortcuts.settings)} aria-label={localize("设置", "Settings")}>
        <svg className="settings-gear" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.07-.94l2.03-1.58-1.92-3.32-2.39.96a7.3 7.3 0 0 0-1.62-.94L14.87 3h-3.84l-.37 3.18c-.58.24-1.12.56-1.62.94l-2.39-.96-1.92 3.32 2.03 1.58c-.04.31-.07.64-.07.94s.03.63.07.94l-2.03 1.58 1.92 3.32 2.39-.96c.5.39 1.04.7 1.62.94l.37 3.18h3.84l.36-3.18c.59-.24 1.13-.55 1.63-.94l2.39.96 1.92-3.32-2.03-1.58ZM12.95 15.3a3.3 3.3 0 1 1 0-6.6 3.3 3.3 0 0 1 0 6.6Z" />
        </svg>
      </button>
    </div>
  </aside>
})

export interface FocusPanelProps {
  running: boolean
  title: string
  endsAt: number
  pausedRemainingMs: number
  onToggleRun: () => void
  onStop: () => void
  onLocate?: () => void
  formatDuration: (ms: number) => string
}

export function FocusPanel({ running, title, endsAt, pausedRemainingMs, onToggleRun, onStop, onLocate, formatDuration }: FocusPanelProps): React.JSX.Element {
  const [clock, setClock] = useState(Date.now())

  useEffect(() => {
    if (!running) return
    setClock(Date.now())
    return window.api.onFocusTick(setClock)
  }, [running])

  const remainingMs = running ? Math.max(0, endsAt - clock) : pausedRemainingMs
  return <section className="focus-panel">
    <span className={running ? 'focus-pulse' : 'focus-pulse paused'} />
    <div className="focus-copy"><small>{running ? localize('正在推进', 'Focusing') : localize('推进已暂停', 'Focus paused')}</small>
      {onLocate
        ? <button type="button" className="focus-target-title" onClick={onLocate} title={localize('在项目中定位', 'Locate in project')}><strong>{title}</strong></button>
        : <strong>{title}</strong>}
    </div>
    <span className="focus-time">{formatDuration(remainingMs)}</span>
    <button onClick={onToggleRun}>{running ? localize('暂停', 'Pause') : localize('继续', 'Continue')}</button>
    <button className="icon-button" onClick={onStop}>×</button>
  </section>
}

export default AppSidebar
