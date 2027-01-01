import { formatFocusBannerHeading, focusBannerTargetTitle } from '../../../shared/utils/focusBanner'
import { focusItems } from '../../../shared/utils/focusSessions'
import { focusDisplayMs } from '../../../shared/utils/focusClock'
import { anchorMenu } from '../components/anchorMenu'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PushpinFilled, PushpinOutlined } from '../components/icons/Glyph'
import { SidebarIcon } from '../components/icons/SidebarIcon'
import '../styles/sidebar.css'
import { formatLocalized, localize, useLanguage } from '../contexts/LanguageContext'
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
    boards: { label: localize('项目', 'Projects'), view: 'boards', title: shortcutTitle(localize('项目主页', 'Projects'), shortcuts.boards), icon: <SidebarIcon name="boards" />, active: view === 'boards' },
    inbox: { label: localize('收件箱', 'Inbox'), view: 'inbox', title: shortcutTitle(localize('收件箱', 'Inbox'), shortcuts.inboxView), icon: <SidebarIcon name="inbox" />, active: view === 'inbox' },
    now: { label: localize('今天', 'Today'), view: 'now', title: localize('今天', 'Today'), icon: <SidebarIcon name="now" />, active: view === 'now' || view === 'flagged' },
    overdue: { label: localize('日历', 'Calendar'), view: 'overdue', title: shortcutTitle(localize('日历', 'Calendar'), shortcuts.plan), icon: <SidebarIcon name="overdue" />, active: view === 'overdue' },
    habits: { label: localize('习惯', 'Habits'), view: 'habits', title: shortcutTitle(localize('习惯', 'Habits'), shortcuts.habits), icon: <SidebarIcon name="habits" />, active: view === 'habits' },
    tags: { label: localize('Tag', 'Tags'), view: 'tags', title: shortcutTitle(localize('Tag', 'Tags'), shortcuts.tags), icon: <SidebarIcon name="tags" />, active: view === 'tags' },
    statistics: { label: localize('统计', 'Statistics'), view: 'statistics', title: localize('统计', 'Statistics'), icon: <SidebarIcon name="statistics" />, active: view === 'statistics' }
  }
  const pinnedSet = new Set(effectivePinned)
  const visibleIds = effectiveOrder.filter(id => pinnedSet.has(id))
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
      {visibleIds.map((id) => {
        const item = items[id]
        return <button key={id} className={`${id === 'boards' ? 'brand-mark ' : 'nav-button '}${item.active ? 'active' : ''}`.trim()}
          aria-current={item.active ? 'page' : undefined} onPointerDown={navigateOnPointerDown(item.view)} onClick={() => onViewChange(item.view)} title={item.title} aria-label={item.label}>
          {item.icon}
        </button>
      })}
    </nav>
    <div ref={moreRootRef} className="sidebar-more-wrap" onPointerDown={(event) => event.stopPropagation()}>
      {moreOpen && createPortal(<button type="button" className="sidebar-more-backdrop" aria-label={localize('关闭侧边栏管理', 'Close sidebar manager')}
        onPointerDown={() => setMoreOpen(false)} />, document.body)}
      <button className={moreOpen ? 'nav-button active' : 'nav-button'} onClick={() => setMoreOpen((current) => !current)}
        title={localize('管理侧边栏', 'Manage sidebar')} aria-label={localize('管理侧边栏', 'Manage sidebar')} aria-expanded={moreOpen}>
        <SidebarIcon name="more" />
      </button>
      {moreOpen && <div popover="manual" ref={anchorMenu} className="sidebar-more-menu" role="menu" aria-label={localize('管理侧边栏', 'Manage sidebar')}>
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
        <SidebarIcon name="settings" />
      </button>
    </div>
  </aside>
})

export interface FocusPanelProps {
  marker: string | null | undefined
  onMarkerChange: (id: string | null | undefined) => void
  focus: import('../../../shared/types').FocusSession
  pausedActions: { title: string; resume: () => void }[]
  heading: string
  title: string | null
  onToggleRun: () => void
  onStop: (item?: FocusPanelProps['focus']) => void
  onLocate: (cardId: string) => void
  formatDuration: (ms: number) => string
}

export function bannerProgress(focus: FocusPanelProps['focus'], remainingMs: number): number | undefined {
  return focus.elapsedMs == null
    ? Math.min(100, Math.max(0, (1 - remainingMs / Math.max(1, focus.durationMs)) * 100))
    : undefined
}

export function FocusSessionSummary({ session, name, duration, percent, current, onLocate, showPulse = true }: {
  session: FocusPanelProps['focus']
  name: string | null
  duration: string
  showPulse?: boolean
  percent?: number
  current?: boolean
  onLocate?: () => void
}): React.JSX.Element {
  const { language } = useLanguage()
  const kind = session.targetType || 'card'
  return <>
    {showPulse && <span className={session.running || session.untimed ? 'focus-pulse' : 'focus-pulse paused'} />}
    <span className="focus-copy">
      <small>{session.untimed ? localize('卡片推进中 · 不计时', 'Card focus · Untimed') : formatFocusBannerHeading(kind, session.running, language)}
        {session.elapsedMs != null && localize(' · 正计时', ' · Stopwatch')}</small>
      {name && (onLocate
        ? <button type="button" className="focus-target-title" onClick={onLocate} title={name}><strong>{name}</strong></button>
        : <strong title={name}>{name}</strong>)}
    </span>
    {current && <small>{localize('当前', 'Current')}</small>}
    {!session.untimed && <time className="focus-time">{duration}</time>}
    {!session.untimed && <span className="focus-banner-progress" aria-hidden="true"
      aria-valuenow={percent} data-paused={!session.running}>
      <span style={percent == null ? undefined : { width: percent + '%' }} />
    </span>}
  </>
}

export function FocusPanel({ marker, onMarkerChange, focus, pausedActions, heading, title, onToggleRun, onStop, onLocate, formatDuration }: FocusPanelProps): React.JSX.Element {
  const selected = focus.pausedSessions?.find(item => item.untimed && item.cardId === marker)
  const shown = selected ?? focus
  const shownTitle = selected ? pausedActions[focus.pausedSessions!.indexOf(selected)].title : title
  const { running, endsAt } = focus
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => open ? anchorMenu(menu.current) : undefined, [open])
  const switchLabel = localize('切换推进记录', 'Switch focus session')
  const [clock, setClock] = useState(Date.now())
  useLayoutEffect(() => {
    if (running) setClock(Date.now())
  }, [endsAt, running])
  useEffect(() => {
    if (!running) return
    return window.api.onFocusTick(setClock)
  }, [running])
  const remainingMs = focusDisplayMs(focus, clock)
  const progress = bannerProgress(focus, remainingMs)
  return <section className="focus-panel" data-live={running || !!shown.untimed}>
    <div className="focus-copy"><small>{shown.untimed ? localize('卡片推进中 · 不计时', 'Card focus · Untimed') : heading}{!shown.untimed && focus.elapsedMs != null && localize(' · 正计时', ' · Stopwatch')}</small>
      {shownTitle && (shown.targetType || 'card') === 'card'
        ? <button type="button" className="focus-target-title" onClick={() => onLocate(shown.cardId)} title={localize('在项目中定位', 'Locate in project')}><strong>{shownTitle}</strong></button>
        : shownTitle ? <strong>{shownTitle}</strong> : null}
    </div>
    <button type="button" className="focus-switch" popoverTarget="focus-sessions"
      aria-label={switchLabel} aria-expanded={open} title={switchLabel}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="1.6" fill="none" />
      </svg>
    </button>
    <div id="focus-sessions" ref={menu} popover="auto" className="focus-sessions" role="group"
      aria-label={switchLabel} onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))}>
      {open && focusItems(focus).map((session, index) => {
        const action = pausedActions[index - 1]
        const kind = session.targetType || 'card'
        const name = index ? focusBannerTargetTitle(kind, action.title) : title
        const time = focusDisplayMs(session, clock)
        const percent = bannerProgress(session, time)
        return <button type="button" className="focus-session-row" data-live={session.running || !!session.untimed} key={kind + ':' + session.cardId}
          aria-current={shown === session} disabled={shown === session && (session.running || !!session.untimed)} onClick={() => {
            menu.current?.hidePopover()
            onMarkerChange(session.untimed ? session.cardId : undefined)
            if (action && !session.untimed) action.resume()
            else if (!action && !session.running && !session.untimed) onToggleRun()
          }}>
          <FocusSessionSummary showPulse={false} session={session} name={name} duration={formatDuration(time)} current={session === shown} percent={percent} />
        </button>
      })}
    </div>
    {!shown.untimed && <span className="focus-time">{formatDuration(remainingMs)}</span>}
    {!shown.untimed && <button onClick={onToggleRun}>{running ? localize('暂停', 'Pause') : localize('继续', 'Continue')}</button>}
    <button onClick={() => onStop(shown)}>{localize('结束', 'End')}</button>
    {shown.untimed && <button type="button" className="focus-hide" onClick={() => onMarkerChange(null)}
      title={localize('隐藏推进条', 'Hide focus banner')} aria-label={localize('隐藏推进条', 'Hide focus banner')}>{localize('隐藏', 'Hide')}</button>}
    {!shown.untimed && <div className="focus-banner-progress" role="progressbar" aria-label={localize('推进进度', 'Focus progress')}
      aria-valuenow={progress} data-paused={!running}>
      <span style={progress == null ? undefined : { width: progress + '%' }} />
    </div>}
  </section>
}

export default AppSidebar
