import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CalendarOutlined, CheckSquareOutlined, EllipsisOutlined, LineChartOutlined, MailOutlined, ProjectOutlined, PushpinFilled, PushpinOutlined, TagsOutlined } from '@ant-design/icons'
import { FlagIcon } from '../components/icons/AppIcons'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import { formatShortcut } from '../utils/shortcuts'
import type { AppView, ShortcutSettings, SidebarItemId, VisitHistoryDestination } from '../../../shared/types'

export type { AppView }
export type VisitHistoryEntry = Pick<VisitHistoryDestination, 'key' | 'label' | 'detail' | 'visitedAt'>

const DEFAULT_SIDEBAR_ORDER: SidebarItemId[] = ['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics']

export interface AppSidebarProps {
  view: AppView
  shortcuts: Pick<ShortcutSettings, 'boards' | 'inboxView' | 'important' | 'habits' | 'plan' | 'tags' | 'settings'>
  sidebarOrder: SidebarItemId[]
  sidebarPinned: SidebarItemId[]
  onViewChange: (view: AppView) => void
  onSidebarLayoutChange: (order: SidebarItemId[], pinned: SidebarItemId[]) => void
}

export const AppSidebar = memo(function AppSidebar({
  view, shortcuts, sidebarOrder, sidebarPinned, onViewChange, onSidebarLayoutChange
}: AppSidebarProps): React.JSX.Element {
  const [moreOpen, setMoreOpen] = useState(false)
  const [draggedItem, setDraggedItem] = useState<SidebarItemId | null>(null)
  const moreRootRef = useRef<HTMLDivElement>(null)
  // A renderer may already have hydrated an older workspace snapshot before a
  // newly added setting reaches the persisted-state normalizer. Keep the shell
  // usable during that compatibility window instead of reading from undefined.
  const effectiveOrder = Array.isArray(sidebarOrder)
    ? [...new Set([...sidebarOrder.filter((id) => DEFAULT_SIDEBAR_ORDER.includes(id)), ...DEFAULT_SIDEBAR_ORDER])]
    : [...DEFAULT_SIDEBAR_ORDER]
  const effectivePinned = Array.isArray(sidebarPinned)
    ? sidebarPinned.filter((id) => DEFAULT_SIDEBAR_ORDER.includes(id))
    : [...DEFAULT_SIDEBAR_ORDER]
  const shortcutTitle = (label: string, shortcut: string): string => formatLocalized(
    '{label} · {shortcut}', '{label} · {shortcut}', { label, shortcut: formatShortcut(shortcut) }
  )
  const items: Record<SidebarItemId, { label: string; view: AppView; title: string; icon: React.ReactNode; active: boolean }> = {
    boards: { label: localize('项目', 'Projects'), view: 'boards', title: shortcutTitle(localize('项目主页', 'Projects'), shortcuts.boards), icon: <ProjectOutlined className="projects-nav-icon" aria-hidden="true" />, active: view === 'boards' },
    inbox: { label: localize('收件箱', 'Inbox'), view: 'inbox', title: shortcutTitle(localize('收件箱', 'Inbox'), shortcuts.inboxView), icon: <MailOutlined className="inbox-nav-icon" />, active: view === 'inbox' },
    now: { label: localize('今天', 'Today'), view: 'now', title: localize('今天', 'Today'), icon: <FlagIcon />, active: view === 'now' || view === 'flagged' },
    overdue: { label: localize('计划', 'Plan'), view: 'overdue', title: shortcutTitle(localize('计划', 'Plan'), shortcuts.plan), icon: <CalendarOutlined className="schedule-nav-icon" aria-hidden="true" />, active: view === 'overdue' },
    habits: { label: localize('习惯', 'Habits'), view: 'habits', title: shortcutTitle(localize('习惯', 'Habits'), shortcuts.habits), icon: <CheckSquareOutlined className="habits-nav-icon" />, active: view === 'habits' },
    tags: { label: 'Tag', view: 'tags', title: shortcutTitle('Tag', shortcuts.tags), icon: <TagsOutlined className="tags-nav-icon" />, active: view === 'tags' },
    statistics: { label: localize('统计', 'Statistics'), view: 'statistics', title: localize('统计', 'Statistics'), icon: <LineChartOutlined className="statistics-nav-icon" />, active: view === 'statistics' }
  }
  const pinnedSet = new Set(effectivePinned)
  const navigateOnPointerDown = (nextView: AppView) => (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button === 0 && view !== nextView) onViewChange(nextView)
  }
  useEffect(() => {
    if (!moreOpen) return
    document.body.classList.add('sidebar-manager-open')
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (!moreRootRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer, true)
    return () => {
      document.body.classList.remove('sidebar-manager-open')
      document.removeEventListener('pointerdown', closeOnOutsidePointer, true)
    }
  }, [moreOpen])
  const togglePinned = (id: SidebarItemId): void => {
    const nextPinned = pinnedSet.has(id) ? effectivePinned.filter((item) => item !== id) : [...effectivePinned, id]
    onSidebarLayoutChange(effectiveOrder, nextPinned)
  }
  const moveBefore = (targetId: SidebarItemId): void => {
    if (!draggedItem || draggedItem === targetId) return
    const nextOrder = effectiveOrder.filter((id) => id !== draggedItem)
    nextOrder.splice(nextOrder.indexOf(targetId), 0, draggedItem)
    onSidebarLayoutChange(nextOrder, effectivePinned)
  }
  return <aside className="sidebar" onPointerDownCapture={() => window.dispatchEvent(new Event('yishankanban:dismiss-bottom-popovers'))}>
    <nav>
      {effectiveOrder.filter((id) => pinnedSet.has(id)).map((id) => {
        const item = items[id]
        return <button key={id} className={`${id === 'boards' ? 'brand-mark ' : 'nav-button '}${item.active ? 'active' : ''}`.trim()}
          onPointerDown={navigateOnPointerDown(item.view)} onClick={() => onViewChange(item.view)} title={item.title} aria-label={item.label}>
          {item.icon}
        </button>
      })}
    </nav>
    <div ref={moreRootRef} className="sidebar-more-wrap" onPointerDown={(event) => event.stopPropagation()}>
      {moreOpen && createPortal(<button type="button" className="sidebar-more-backdrop" aria-label={localize('关闭侧边栏管理', 'Close sidebar manager')}
        onPointerDown={() => setMoreOpen(false)} />, document.body)}
      <button className={moreOpen ? 'nav-button active' : 'nav-button'} onClick={() => setMoreOpen((current) => !current)}
        title={localize('管理侧边栏', 'Manage sidebar')} aria-label={localize('管理侧边栏', 'Manage sidebar')} aria-expanded={moreOpen}>
        <EllipsisOutlined className="more-nav-icon" />
      </button>
      {moreOpen && <div className="sidebar-more-menu" role="menu" aria-label={localize('管理侧边栏', 'Manage sidebar')}>
        <div className="sidebar-more-heading">{localize('侧边栏', 'Sidebar')}</div>
        {effectiveOrder.map((id) => {
          const item = items[id]
          const pinned = pinnedSet.has(id)
          return <div key={id} className={`sidebar-more-row${draggedItem === id ? ' dragging' : ''}`} draggable
            onDragStart={(event) => { setDraggedItem(id); event.dataTransfer.effectAllowed = 'move' }}
            onDragEnter={(event) => { event.preventDefault(); moveBefore(id) }}
            onDragOver={(event) => event.preventDefault()}
            onDragEnd={() => setDraggedItem(null)}>
            <button type="button" className="sidebar-more-link" role="menuitem" onClick={() => { setMoreOpen(false); onViewChange(item.view) }}>
              <span className="sidebar-more-drag" aria-hidden="true">⋮⋮</span>
              <span className="sidebar-more-item-icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
            <button type="button" className={`sidebar-more-pin${pinned ? ' pinned' : ''}`} onClick={() => togglePinned(id)}
              title={pinned ? localize('从侧边栏取消固定', 'Unpin from sidebar') : localize('固定到侧边栏', 'Pin to sidebar')}
              aria-label={pinned ? localize('从侧边栏取消固定', 'Unpin from sidebar') : localize('固定到侧边栏', 'Pin to sidebar')}>
              {pinned ? <PushpinFilled /> : <PushpinOutlined />}
            </button>
          </div>
        })}
      </div>}
    </div>
    <div className="sidebar-footer">
      <button className={view === 'settings' ? 'settings-button active' : 'settings-button'} onPointerDown={navigateOnPointerDown('settings')} onClick={() => onViewChange('settings')} title={shortcutTitle(localize('设置', 'Settings'), shortcuts.settings)} aria-label={localize('设置', 'Settings')}>
        <svg className="settings-gear" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.07-.94l2.03-1.58-1.92-3.32-2.39.96a7.3 7.3 0 0 0-1.62-.94L14.87 3h-3.84l-.37 3.18c-.58.24-1.12.56-1.62.94l-2.39-.96-1.92 3.32 2.03 1.58c-.04.31-.07.64-.07.94s.03.63.07.94l-2.03 1.58 1.92 3.32 2.39-.96c.5.39 1.04.7 1.62.94l.37 3.18h3.84l.36-3.18c.59-.24 1.13-.55 1.63-.94l2.39.96 1.92-3.32-2.03-1.58ZM12.95 15.3a3.3 3.3 0 1 1 0-6.6 3.3 3.3 0 0 1 0 6.6Z" />
        </svg>
      </button>
    </div>
  </aside>
})

export interface FocusPanelProps {
  running: boolean
  heading: string
  title: string | null
  endsAt: number
  pausedRemainingMs: number
  onToggleRun: () => void
  onStop: () => void
  onLocate?: () => void
  formatDuration: (ms: number) => string
}

export function FocusPanel({ running, heading, title, endsAt, pausedRemainingMs, onToggleRun, onStop, onLocate, formatDuration }: FocusPanelProps): React.JSX.Element {
  const [clock, setClock] = useState(Date.now())
  useLayoutEffect(() => {
    if (running) setClock(Date.now())
  }, [endsAt, running])
  useEffect(() => {
    if (!running) return
    return window.api.onFocusTick(setClock)
  }, [running])
  const remainingMs = running ? Math.max(0, endsAt - clock) : pausedRemainingMs
  return <section className="focus-panel">
    <span className={running ? 'focus-pulse' : 'focus-pulse paused'} />
    <div className="focus-copy"><small>{heading}</small>
      {title && onLocate
        ? <button type="button" className="focus-target-title" onClick={onLocate} title={localize('在项目中定位', 'Locate in project')}><strong>{title}</strong></button>
        : title ? <strong>{title}</strong> : null}
    </div>
    <span className="focus-time">{formatDuration(remainingMs)}</span>
    <button onClick={onToggleRun}>{running ? localize('暂停', 'Pause') : localize('继续', 'Continue')}</button>
    <button onClick={onStop}>{localize('结束', 'End')}</button>
  </section>
}

export default AppSidebar
