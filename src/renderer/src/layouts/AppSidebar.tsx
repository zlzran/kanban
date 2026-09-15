import { localize } from '../contexts/LanguageContext'
import { CalendarOutlined, LineChartOutlined, MailOutlined, ProjectOutlined, TagsOutlined } from '@ant-design/icons'
import { FlagIcon } from '../components/icons/AppIcons'

export type AppView = 'boards' | 'inbox' | 'flagged' | 'overdue' | 'tags' | 'statistics' | 'settings'

export interface AppSidebarProps {
  view: AppView
  onViewChange: (view: AppView) => void
}

export function AppSidebar({ view, onViewChange }: AppSidebarProps): React.JSX.Element {
  return <aside className="sidebar">
    <button className={view === 'boards' ? 'brand-mark active' : 'brand-mark'} onClick={() => onViewChange('boards')} title={localize("项目主页", "Projects")} aria-label={localize("项目主页", "Projects")}>
      <ProjectOutlined className="projects-nav-icon" aria-hidden="true" />
    </button>
    <nav>
      <button className={view === 'inbox' ? 'nav-button active' : 'nav-button'} onClick={() => onViewChange('inbox')} title={localize("收件箱", "Inbox")} aria-label={localize("收件箱", "Inbox")}>
        <MailOutlined className="inbox-nav-icon" />
      </button>
      <button className={view === 'overdue' ? 'nav-button overdue-nav-button active' : 'nav-button overdue-nav-button'} onClick={() => onViewChange('overdue')} title={localize("计划", "Plan")} aria-label={localize("计划", "Plan")}>
        <CalendarOutlined className="schedule-nav-icon" aria-hidden="true" />
      </button>
      <button className={view === 'flagged' ? 'nav-button active' : 'nav-button'} onClick={() => onViewChange('flagged')} title={localize("重要", "Important")} aria-label={localize("重要", "Important")}><FlagIcon filled={view === 'flagged'} /></button>
      <button className={view === 'tags' ? 'nav-button active' : 'nav-button'} onClick={() => onViewChange('tags')} title={localize('Tag', 'Tag')} aria-label={localize('Tag', 'Tag')}>
        <TagsOutlined className="tags-nav-icon" />
      </button>
      <button className={view === 'statistics' ? 'nav-button active' : 'nav-button'} onClick={() => onViewChange('statistics')} title={localize("统计", "Statistics")} aria-label={localize("统计", "Statistics")}>
        <LineChartOutlined className="statistics-nav-icon" />
      </button>
    </nav>
    <div className="sidebar-footer">
      <button className={view === 'settings' ? 'settings-button active' : 'settings-button'} onClick={() => onViewChange('settings')} title={localize("设置", "Settings")} aria-label={localize("设置", "Settings")}>
        <svg className="settings-gear" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.07-.94l2.03-1.58-1.92-3.32-2.39.96a7.3 7.3 0 0 0-1.62-.94L14.87 3h-3.84l-.37 3.18c-.58.24-1.12.56-1.62.94l-2.39-.96-1.92 3.32 2.03 1.58c-.04.31-.07.64-.07.94s.03.63.07.94l-2.03 1.58 1.92 3.32 2.39-.96c.5.39 1.04.7 1.62.94l.37 3.18h3.84l.36-3.18c.59-.24 1.13-.55 1.63-.94l2.39.96 1.92-3.32-2.03-1.58ZM12.95 15.3a3.3 3.3 0 1 1 0-6.6 3.3 3.3 0 0 1 0 6.6Z" />
        </svg>
      </button>
    </div>
  </aside>
}

export interface FocusPanelProps {
  running: boolean
  title: string
  remainingMs: number
  onToggleRun: () => void
  onStop: () => void
  formatDuration: (ms: number) => string
}

export function FocusPanel({ running, title, remainingMs, onToggleRun, onStop, formatDuration }: FocusPanelProps): React.JSX.Element {
  return <section className="focus-panel">
    <span className={running ? 'focus-pulse' : 'focus-pulse paused'} />
    <div className="focus-copy"><small>{running ? localize('正在推进', 'Focusing') : localize('推进已暂停', 'Focus paused')}</small><strong>{title}</strong></div>
    <span className="focus-time">{formatDuration(remainingMs)}</span>
    <button onClick={onToggleRun}>{running ? localize('暂停', 'Pause') : localize('继续', 'Continue')}</button>
    <button className="icon-button" onClick={onStop}>×</button>
  </section>
}

export default AppSidebar
