import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SyncOutlined } from '@ant-design/icons'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import { CloudSyncIcon, FootprintIcon, ProjectFocusIcon, SearchIcon } from '../components/icons/AppIcons'
import { formatShortcut, shortcutMatches } from '../utils/shortcuts'
import { ProjectBar, ProjectInfoBar } from '../features/projects/ProjectComponents'
import { AppSidebar, FocusPanel, type AppView, type VisitHistoryEntry } from './AppSidebar'
import { formatDuration as _formatDuration } from '../../../shared/utils'
import type { BoardLayoutTuning } from '../features/settings/BoardLayoutTuner'
import { syncService } from '../platform/electronSyncService'
import { showAppAlert } from '../components/feedback/AppDialogPopover'

export interface AppLayoutSurfaceBrightness {
  project: number
  board: number
  card: number
}

export interface AppLayoutProps {
  view: AppView
  fontSize: BoardState['displaySettings']['fontSize']
  surfaceThemeColor: string
  surfaceBrightness: AppLayoutSurfaceBrightness
  surfacePalette: { cornerRadius: number }
  appleGlassTheme: boolean
  defaultTheme: boolean
  boardLayoutTuning?: BoardLayoutTuning | null
  activeProjects: Project[]
  focusProjects: Project[]
  activeProjectId: string | null
  requestedProjectRenameId: string | null
  selectedProject: Project | null
  visibleProjectCardCount: number
  projectFocusMinutes: number
  projectPomodoroCount: number
  visibleBoards: Board[]
  activeTags: CardTag[]
  tagViewSettings?: ProjectTagViewSettings
  focus: BoardState['focus']
  focusHeading: string
  focusTargetTitle: string | null
  inAppFocusBannerEnabled: boolean
  shortcuts: Pick<BoardState['shortcuts'], 'boards' | 'inboxView' | 'important' | 'plan' | 'tags' | 'settings' | 'projectFocus' | 'syncWorkspace'>
  searchShortcut: string
  visitHistoryShortcut: string
  onViewChange: (view: AppView) => void
  visitHistory: VisitHistoryEntry[]
  onVisitHistoryEntry: (key: string) => void
  projectFocusEnabled: boolean
  projectFocusIds: Set<string>
  onProjectFocusChange: (enabled: boolean, ids: Set<string>) => void
  onSelectActiveProject: (projectId: string) => void
  onAddProject: () => string | null
  onRenameProject: (projectId: string, title: string) => void
  onProjectRenameComplete: (projectId: string, confirmed: boolean) => void
  onReorderProjects: (draggedId: string, targetId: string) => void
  onRenameRequestHandled: () => void
  onTagViewChange: (projectId: string, settings: ProjectTagViewSettings) => void
  onViewPinValidationFailure: () => void
  onRenameRequest: (projectId: string) => void
  onArchiveProject: (projectId: string) => void
  onDeleteProject: (projectId: string) => void
  onStartProjectFocus: (projectId: string) => void
  onToggleFocusRun: () => void
  onStopFocus: () => void
  onLocateFocusCard?: () => void
  onOpenSearch: () => void
  onFocusTargetPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  children: React.ReactNode
  overlays?: React.ReactNode
}

export function AppLayout(props: AppLayoutProps): React.JSX.Element {
  const {
    view, fontSize, surfaceThemeColor, surfaceBrightness, surfacePalette, appleGlassTheme, defaultTheme, boardLayoutTuning,
    activeProjects, focusProjects, activeProjectId, requestedProjectRenameId,
    selectedProject, visibleProjectCardCount, projectFocusMinutes, projectPomodoroCount, visibleBoards,
    activeTags, tagViewSettings,
    focus, focusHeading, focusTargetTitle, inAppFocusBannerEnabled, shortcuts, searchShortcut, visitHistoryShortcut,
    onViewChange, visitHistory, onVisitHistoryEntry, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
    onSelectActiveProject, onAddProject, onRenameProject, onProjectRenameComplete, onReorderProjects,
    onRenameRequestHandled, onTagViewChange, onViewPinValidationFailure, onRenameRequest, onArchiveProject, onDeleteProject, onStartProjectFocus,
    onToggleFocusRun, onStopFocus, onLocateFocusCard, onOpenSearch, onFocusTargetPointerDown,
    children, overlays
  } = props

  return (
    <div
      className={`app-shell font-${fontSize} surface-preview-enabled ${defaultTheme ? 'selection-default-theme' : 'selection-themed'}${appleGlassTheme ? ' theme-apple-glass' : ''}`}
      style={{
        '--preview-project-surface': appleGlassTheme ? 'rgba(238, 244, 244, .58)' : `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.project}%, white)`,
        '--preview-board-surface': appleGlassTheme ? 'rgba(255, 255, 255, .48)' : `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.board}%, white)`,
        '--preview-card-surface': appleGlassTheme ? 'rgba(255, 255, 255, .62)' : `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.card}%, white)`,
        '--preview-card-hover-surface': appleGlassTheme ? 'rgba(255, 255, 255, .78)' : `color-mix(in srgb, ${surfaceThemeColor} ${Math.min(35, 103 - surfaceBrightness.card)}%, white)`,
        '--surface-radius': `${surfacePalette.cornerRadius}px`,
        ...(boardLayoutTuning ? {
          '--layout-card-inset': `${boardLayoutTuning.cardInset}px`,
          '--layout-card-gap': `${boardLayoutTuning.cardGap}px`,
          '--layout-board-header-height': `${boardLayoutTuning.boardHeaderHeight}px`,
          '--board-gap': `${boardLayoutTuning.boardGap}px`
        } : {})
      } as React.CSSProperties}
    >
      <AppSidebar view={view} shortcuts={shortcuts} onViewChange={onViewChange} />
      <main className={`workspace page-workspace ${view}-workspace`} onPointerDownCapture={onFocusTargetPointerDown}>
        <div className={`page-frame ${view}-page-frame`}>
          {view === 'boards' && (
            <>
              <ProjectBar
                projects={activeProjects}
                activeProjectId={activeProjectId}
                requestedRenameId={requestedProjectRenameId}
                onRenameRequestHandled={onRenameRequestHandled}
                onSelect={onSelectActiveProject}
                onAdd={() => onAddProject()}
                onRename={onRenameProject}
                onRenameComplete={onProjectRenameComplete}
                onReorder={onReorderProjects}
              />
              <ProjectInfoBar
                project={selectedProject}
                projectCount={activeProjects.length}
                boardCount={visibleBoards.length}
                cardCount={visibleProjectCardCount}
                focusMinutes={projectFocusMinutes}
                pomodoroCount={projectPomodoroCount}
                focusActive={focus?.targetType === 'project' && focus.cardId === selectedProject?.id}
                tags={activeTags}
                tagViewSettings={tagViewSettings}
                onTagViewChange={onTagViewChange}
                onViewPinValidationFailure={onViewPinValidationFailure}
                onRenameRequest={onRenameRequest}
                onArchive={onArchiveProject}
                onDelete={onDeleteProject}
                onStartFocus={onStartProjectFocus}
              />
            </>
          )}
          {children}
          {inAppFocusBannerEnabled && focus && (
            <div className="page-focus-region">
              <FocusPanel
                running={focus.running}
                heading={focusHeading}
                title={focusTargetTitle}
                endsAt={focus.endsAt}
                pausedRemainingMs={focus.remainingMs}
                formatDuration={_formatDuration}
                onToggleRun={onToggleFocusRun}
                onStop={onStopFocus}
                onLocate={focus?.targetType !== 'board' && focus?.targetType !== 'project' ? onLocateFocusCard : undefined}
              />
            </div>
          )}
        </div>
      </main>
      <BottomBar entries={visitHistory} onOpenEntry={onVisitHistoryEntry} projects={focusProjects}
        projectFocusEnabled={projectFocusEnabled} projectFocusIds={projectFocusIds} onProjectFocusChange={onProjectFocusChange}
        visitHistoryShortcut={visitHistoryShortcut} projectFocusShortcut={shortcuts.projectFocus}
        syncWorkspaceShortcut={shortcuts.syncWorkspace} />
      <button
        type="button"
        className="global-search-trigger"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onOpenSearch}
        aria-label={localize("搜索", "Search")}
        title={formatLocalized('搜索 · {shortcut}', 'Search · {shortcut}', { shortcut: formatShortcut(searchShortcut) })}
      >
        <SearchIcon />
      </button>
      {overlays}
    </div>
  )
}

function BottomBar({ entries, onOpenEntry, projects, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
  visitHistoryShortcut, projectFocusShortcut, syncWorkspaceShortcut }: {
  entries: VisitHistoryEntry[]
  onOpenEntry: (key: string) => void
  projects: Project[]
  projectFocusEnabled: boolean
  projectFocusIds: Set<string>
  onProjectFocusChange: (enabled: boolean, ids: Set<string>) => void
  visitHistoryShortcut: string
  projectFocusShortcut: string
  syncWorkspaceShortcut: string
}): React.JSX.Element {
  const twoColumnProjects = navigator.platform.toLowerCase().includes('mac') && projects.length > 8
  const [open, setOpen] = useState(false)
  const [focusOpen, setFocusOpen] = useState(false)
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'success' | 'failed'>('idle')
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const focusButtonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLElement | null>(null)
  const focusPopoverRef = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: 78, bottom: 38 })
  const [focusPosition, setFocusPosition] = useState({ left: 112, bottom: 38 })

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return
    const rect = buttonRef.current.getBoundingClientRect()
    setPosition({ left: rect.left, bottom: Math.max(8, window.innerHeight - rect.top + 7) })
  }, [open])
  useLayoutEffect(() => {
    if (!focusOpen || !focusButtonRef.current) return
    const rect = focusButtonRef.current.getBoundingClientRect()
    setFocusPosition({ left: rect.left, bottom: Math.max(8, window.innerHeight - rect.top + 7) })
  }, [focusOpen])

  useEffect(() => {
    let eventReceived = false
    let active = true
    const unsubscribe = window.api.onSyncStateChanged((state) => {
      eventReceived = true
      if (active) setSyncState(state)
    })
    void window.api.getSyncRuntimeState().then((state) => {
      if (active && !eventReceived) setSyncState(state)
    }).catch(() => { /* live events remain authoritative */ })
    return () => { active = false; unsubscribe() }
  }, [])

  useEffect(() => {
    const closeOutside = (event: PointerEvent): void => {
      const path = event.composedPath()
      if (!path.includes(buttonRef.current as EventTarget) && !path.includes(popoverRef.current as EventTarget)) setOpen(false)
      if (!path.includes(focusButtonRef.current as EventTarget) && !path.includes(focusPopoverRef.current as EventTarget)) setFocusOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { setOpen(false); setFocusOpen(false) }
    }
    window.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [])

  const syncCurrentWorkspace = async (): Promise<void> => {
    if (syncState === 'syncing') return
    try {
      const info = await window.api.getDatabaseInfo()
      const [connection, settings] = await Promise.all([syncService.connection(), syncService.workspaceSettings()])
      const enabled = settings.some((setting) => setting.workspaceId === info.workspaceId && setting.enabled)
      if (!connection.configured || !enabled) {
        setSyncState('idle')
        await showAppAlert({
          title: localize('当前空间未启用同步', 'Sync is not enabled for this workspace'),
          message: localize('请先在设置的当前空间中开启“同步到远程”。', 'Open Settings and enable “Sync to cloud” for the current workspace first.')
        })
        return
      }
      setSyncState('syncing')
      if (!await syncService.runNow()) throw new Error('Sync runtime is unavailable')
      setSyncState('success')
    } catch (error) {
      console.error('Bottom bar workspace sync failed', error)
      setSyncState('failed')
      await showAppAlert({
        title: localize('同步失败', 'Sync failed'),
        message: localize('当前空间未能完成同步，请检查网络和云端连接后重试。', 'The current workspace could not be synced. Check the network and cloud connection, then try again.')
      })
    }
  }

  useEffect(() => {
    const handleBottomBarShortcut = (event: KeyboardEvent): void => {
      const target = event.target
      const isEditing = target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]') !== null)
      if (isEditing) return
      if (shortcutMatches(event, projectFocusShortcut)) {
        event.preventDefault()
        setFocusOpen((current) => !current)
        setOpen(false)
        return
      }
      if (shortcutMatches(event, syncWorkspaceShortcut)) {
        event.preventDefault()
        void syncCurrentWorkspace()
      }
    }
    window.addEventListener('keydown', handleBottomBarShortcut)
    return () => window.removeEventListener('keydown', handleBottomBarShortcut)
  }, [projectFocusShortcut, syncState, syncWorkspaceShortcut])

  useEffect(() => {
    const syncAfterNetworkRecovery = (): void => {
      void (async () => {
        if (syncState === 'syncing') return
        const info = await window.api.getDatabaseInfo()
        const [connection, settings] = await Promise.all([syncService.connection(), syncService.workspaceSettings()])
        if (!connection.configured || !settings.some((setting) => setting.workspaceId === info.workspaceId && setting.enabled)) return
        setSyncState('syncing')
        try { await syncService.runNow() } catch { setSyncState('failed') }
      })().catch(() => setSyncState('failed'))
    }
    window.addEventListener('online', syncAfterNetworkRecovery)
    return () => window.removeEventListener('online', syncAfterNetworkRecovery)
  }, [syncState])
  const syncTitle = syncState === 'syncing' ? localize('正在同步当前空间', 'Syncing current workspace')
    : syncState === 'success' ? localize('当前空间同步成功', 'Current workspace synced')
      : syncState === 'failed' ? localize('同步失败，点击重试', 'Sync failed; click to retry')
        : localize('立即同步当前空间', 'Sync current workspace now')

  useEffect(() => {
    const close = (): void => { setOpen(false); setFocusOpen(false) }
    window.addEventListener('cardex:dismiss-bottom-popovers', close)
    return () => window.removeEventListener('cardex:dismiss-bottom-popovers', close)
  }, [])

  useEffect(() => {
    const toggleHistory = (event: KeyboardEvent): void => {
      const target = event.target
      const isEditing = target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]') !== null)
      if (isEditing || !shortcutMatches(event, visitHistoryShortcut)) return
      event.preventDefault()
      setOpen((current) => !current)
      setFocusOpen(false)
    }
    window.addEventListener('keydown', toggleHistory)
    return () => window.removeEventListener('keydown', toggleHistory)
  }, [visitHistoryShortcut])

  useEffect(() => {
    document.documentElement.classList.toggle('bottom-popover-open', open || focusOpen)
    return () => document.documentElement.classList.remove('bottom-popover-open')
  }, [focusOpen, open])

  return <div className="app-bottom-bar">
    <button ref={buttonRef} type="button" className={open ? 'bottom-bar-history-button active' : 'bottom-bar-history-button'}
      onClick={() => { setOpen((current) => !current); setFocusOpen(false) }}
      title={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-label={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-expanded={open}>
      <FootprintIcon />
    </button>
    <button ref={focusButtonRef} type="button"
      className={projectFocusEnabled || focusOpen ? 'bottom-bar-project-focus-button active' : 'bottom-bar-project-focus-button'}
      onClick={() => { setFocusOpen((current) => !current); setOpen(false) }}
      title={formatLocalized('聚焦 · {shortcut}', 'Focus · {shortcut}', { shortcut: formatShortcut(projectFocusShortcut) })}
      aria-label={formatLocalized('聚焦 · {shortcut}', 'Focus · {shortcut}', { shortcut: formatShortcut(projectFocusShortcut) })} aria-expanded={focusOpen}>
      <ProjectFocusIcon />
      {projectFocusEnabled && <span>{projectFocusIds.size}</span>}
    </button>
    <button type="button" className={`bottom-bar-sync-button ${syncState}`} disabled={syncState === 'syncing'}
      onClick={() => void syncCurrentWorkspace()}
      title={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`}
      aria-label={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`} aria-live="polite">
      {syncState === 'syncing' ? <SyncOutlined className="bottom-bar-sync-repeat-icon" /> : <CloudSyncIcon state={syncState} />}
    </button>
    {open && createPortal(<section ref={popoverRef} className="visit-history-popover app-floating-menu app-floating-menu-portal"
      style={position} role="menu" aria-label={localize('最近访问', 'Recently visited')}>
      <strong>{localize('最近访问', 'Recently visited')}</strong>
      {entries.length === 0
        ? <span className="visit-history-empty">{localize('暂无访问记录', 'No visit history')}</span>
        : entries.map((entry) => <button type="button" role="menuitem" key={entry.key} onClick={() => {
          onOpenEntry(entry.key)
          setOpen(false)
        }}><span>{entry.label}</span></button>)}
    </section>, document.body)}
    {focusOpen && createPortal(<section ref={focusPopoverRef} className={`project-focus-popover app-floating-menu app-floating-menu-portal${twoColumnProjects ? ' two-columns' : ''}`}
      style={focusPosition} role="menu" aria-label={localize('聚焦', 'Focus')}>
      <header><strong>{localize('聚焦', 'Focus')}</strong></header>
      <button type="button" className="project-focus-all" onClick={() => onProjectFocusChange(false, new Set())}>
        {localize('取消聚焦', 'Clear focus')}
      </button>
      <div className={`project-focus-options${twoColumnProjects ? ' two-columns' : ''}`}>{projects.map((project) => <label key={project.id}>
        <input type="checkbox" checked={projectFocusIds.has(project.id)} onChange={() => {
          const next = new Set(projectFocusIds)
          if (next.has(project.id)) next.delete(project.id)
          else next.add(project.id)
          onProjectFocusChange(next.size > 0, next)
        }} />
        <span className="project-focus-color" style={{ background: project.color }} />
        <span>{project.title}</span>
      </label>)}</div>
    </section>, document.body)}
  </div>
}

export default AppLayout
