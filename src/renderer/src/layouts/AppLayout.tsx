import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import { CardActionIcon, CloudSyncIcon, FootprintIcon, PrivacyLockIcon, ProjectFocusIcon, ReminderBellIcon, SearchIcon } from '../components/icons/AppIcons'
import { formatShortcut, shortcutMatches } from '../utils/shortcuts'
import { ProjectBar, ProjectInfoBar, ProjectName } from '../features/projects/ProjectComponents'
import { AppSidebar, FocusPanel, type AppView, type VisitHistoryEntry } from './AppSidebar'
import { formatDuration as _formatDuration, formatFocusDecimal } from '../../../shared/utils'
import type { BoardLayoutTuning } from '../features/settings/BoardLayoutTuner'
import type { ProjectPrivacyState, ReminderActivityPage, SidebarItemId } from '../../../shared/types'
import { syncService } from '../platform/electronSyncService'
import { showAppAlert } from '../components/feedback/AppDialogPopover'
import { PROJECT_PRIVACY_SECURITY_QUESTION_IDS } from '../../../shared/constants'
import type { ProjectPrivacySecurityAnswer, ProjectPrivacySecurityQuestionId } from '../../../shared/types'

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
  globalFocusDurationMinutes: number
  inAppFocusBannerEnabled: boolean
  globalFocusStatistics: { totalMinutes: number; totalPomodoros: number }
  focusHeading: string
  focusTargetTitle: string | null
  shortcuts: Pick<BoardState['shortcuts'], 'boards' | 'inboxView' | 'important' | 'habits' | 'plan' | 'tags' | 'settings' | 'projectTabs' | 'projectFocus' | 'syncWorkspace' | 'globalFocus'>
  searchShortcut: string
  visitHistoryShortcut: string
  onViewChange: (view: AppView) => void
  sidebarOrder: SidebarItemId[]
  sidebarPinned: SidebarItemId[]
  onSidebarLayoutChange: (order: SidebarItemId[], pinned: SidebarItemId[]) => void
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
  projectPrivacy: ProjectPrivacyState
  onProjectPrivacyChange: (state: ProjectPrivacyState) => void
  onStartProjectFocus: (projectId: string) => void
  onStartGlobalFocus: (durationMinutes?: number) => void
  onToggleFocusRun: () => void
  onStopFocus: () => void
  onLocateFocusCard?: () => void
  onOpenSearch: () => void
  onOpenReminderCard: (cardId: string) => void
  onFocusTargetPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  children: React.ReactNode
  overlays?: React.ReactNode
}

export function AppLayout(props: AppLayoutProps): React.JSX.Element {
  const {
    view, fontSize, surfaceThemeColor, surfaceBrightness, surfacePalette, defaultTheme, boardLayoutTuning,
    activeProjects, focusProjects, activeProjectId, requestedProjectRenameId,
    selectedProject, visibleProjectCardCount, projectFocusMinutes, projectPomodoroCount, visibleBoards,
    activeTags, tagViewSettings,
    focus, globalFocusDurationMinutes, inAppFocusBannerEnabled, globalFocusStatistics, focusHeading, focusTargetTitle, shortcuts, searchShortcut, visitHistoryShortcut,
    onViewChange, sidebarOrder, sidebarPinned, onSidebarLayoutChange, visitHistory, onVisitHistoryEntry, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
    onSelectActiveProject, onAddProject, onRenameProject, onProjectRenameComplete, onReorderProjects,
    onRenameRequestHandled, onTagViewChange, onViewPinValidationFailure, onRenameRequest, onArchiveProject, onDeleteProject, projectPrivacy, onProjectPrivacyChange, onStartProjectFocus, onStartGlobalFocus,
    onToggleFocusRun, onStopFocus, onLocateFocusCard, onOpenSearch, onOpenReminderCard, onFocusTargetPointerDown,
    children, overlays
  } = props
  const [privacyDialog, setPrivacyDialog] = useState<{ mode: 'setup' | 'unlock' | 'manage'; anchor: DOMRect; pendingProject?: { id: string; isPrivate: boolean } } | null>(null)

  const requestProjectPrivacy = (projectId: string, isPrivate: boolean, anchor: DOMRect): void => {
    if (!projectPrivacy.configured) { setPrivacyDialog({ mode: 'setup', anchor, pendingProject: { id: projectId, isPrivate } }); return }
    if (!projectPrivacy.unlocked) { setPrivacyDialog({ mode: 'unlock', anchor, pendingProject: { id: projectId, isPrivate } }); return }
    void window.api.setProjectPrivate(projectId, isPrivate).then(onProjectPrivacyChange).catch(() => showAppAlert({
      title: localize('无法更新隐私项目', 'Could not update private project'),
      message: localize('请重新解锁隐私空间后再试。', 'Unlock private space and try again.')
    }))
  }

  return (
    <div
      className={`app-shell font-${fontSize} surface-preview-enabled ${defaultTheme ? 'selection-default-theme' : 'selection-themed'}`}
      style={{
        '--preview-project-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.project}%, white)`,
        '--preview-board-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.board}%, white)`,
        '--preview-card-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.card}%, white)`,
        '--preview-card-hover-surface': `color-mix(in srgb, ${surfaceThemeColor} ${Math.min(35, 103 - surfaceBrightness.card)}%, white)`,
        '--surface-radius': `${surfacePalette.cornerRadius}px`,
        ...(boardLayoutTuning ? {
          '--layout-card-inset': `${boardLayoutTuning.cardInset}px`,
          '--layout-card-gap': `${boardLayoutTuning.cardGap}px`,
          '--layout-board-header-height': `${boardLayoutTuning.boardHeaderHeight}px`,
          '--board-gap': `${boardLayoutTuning.boardGap}px`
        } : {})
      } as React.CSSProperties}
    >
      <AppSidebar view={view} shortcuts={shortcuts} sidebarOrder={sidebarOrder} sidebarPinned={sidebarPinned}
        onViewChange={onViewChange} onSidebarLayoutChange={onSidebarLayoutChange} />
      <main className={`workspace page-workspace ${view}-workspace`} onPointerDownCapture={onFocusTargetPointerDown}>
        <div className={`page-frame ${view}-page-frame`}>
          {view === 'boards' && (
            <>
              <ProjectBar
                projects={activeProjects}
                privateProjectIds={new Set(projectPrivacy.privateProjectIds)}
                activeProjectId={activeProjectId}
                projectTabsShortcut={shortcuts.projectTabs}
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
                privateProjectIds={new Set(projectPrivacy.privateProjectIds)}
                onTogglePrivate={requestProjectPrivacy}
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
                onLocate={(focus?.targetType || 'card') === 'card' ? onLocateFocusCard : undefined}
              />
            </div>
          )}
        </div>
      </main>
      <BottomBar entries={visitHistory} onOpenEntry={onVisitHistoryEntry} projects={focusProjects}
        projectFocusEnabled={projectFocusEnabled} projectFocusIds={projectFocusIds} onProjectFocusChange={onProjectFocusChange}
        visitHistoryShortcut={visitHistoryShortcut} projectFocusShortcut={shortcuts.projectFocus}
        syncWorkspaceShortcut={shortcuts.syncWorkspace} globalFocusShortcut={shortcuts.globalFocus} projectPrivacy={projectPrivacy} focus={focus}
        globalFocusDurationMinutes={globalFocusDurationMinutes}
        globalFocusStatistics={globalFocusStatistics} onStartGlobalFocus={onStartGlobalFocus} onToggleFocusRun={onToggleFocusRun}
        onOpenReminderCard={onOpenReminderCard}
        onOpenPrivacy={(anchor) => setPrivacyDialog({ mode: projectPrivacy.configured ? projectPrivacy.unlocked ? 'manage' : 'unlock' : 'setup', anchor })} />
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
      {privacyDialog && <PrivacyPopover mode={privacyDialog.mode} anchor={privacyDialog.anchor} privacyState={projectPrivacy}
        onStateChange={async (next) => {
          onProjectPrivacyChange(next)
          if (privacyDialog.pendingProject) {
            const updated = await window.api.setProjectPrivate(privacyDialog.pendingProject.id, privacyDialog.pendingProject.isPrivate)
            onProjectPrivacyChange(updated)
          }
        }} onClose={() => setPrivacyDialog(null)} />}
    </div>
  )
}

function BottomBar({ entries, onOpenEntry, projects, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
  visitHistoryShortcut, projectFocusShortcut, syncWorkspaceShortcut, globalFocusShortcut, projectPrivacy, focus, globalFocusDurationMinutes, globalFocusStatistics, onStartGlobalFocus, onToggleFocusRun, onOpenReminderCard, onOpenPrivacy }: {
  entries: VisitHistoryEntry[]
  onOpenEntry: (key: string) => void
  projects: Project[]
  projectFocusEnabled: boolean
  projectFocusIds: Set<string>
  onProjectFocusChange: (enabled: boolean, ids: Set<string>) => void
  visitHistoryShortcut: string
  projectFocusShortcut: string
  syncWorkspaceShortcut: string
  globalFocusShortcut: string
  projectPrivacy: ProjectPrivacyState
  focus: BoardState['focus']
  globalFocusDurationMinutes: number
  globalFocusStatistics: { totalMinutes: number; totalPomodoros: number }
  onStartGlobalFocus: (durationMinutes?: number) => void
  onToggleFocusRun: () => void
  onOpenReminderCard: (cardId: string) => void
  onOpenPrivacy: (anchor: DOMRect) => void
}): React.JSX.Element {
  const twoColumnProjects = navigator.platform.toLowerCase().includes('mac') && projects.length > 8
  const [open, setOpen] = useState(false)
  const [focusOpen, setFocusOpen] = useState(false)
  const [globalFocusOpen, setGlobalFocusOpen] = useState(false)
  const [reminderOpen, setReminderOpen] = useState(false)
  const [reminderActivity, setReminderActivity] = useState<ReminderActivityPage>({ items: [], unreadCount: 0 })
  const [clock, setClock] = useState(Date.now())
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'success' | 'failed'>('idle')

  useLayoutEffect(() => {
    if (focus?.targetType !== 'global' || !focus.running) return
    setClock(Date.now())
    const timer = window.setInterval(() => setClock(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [focus?.endsAt, focus?.running, focus?.targetType])
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const focusButtonRef = useRef<HTMLButtonElement | null>(null)
  const reminderButtonRef = useRef<HTMLButtonElement | null>(null)
  const globalFocusButtonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLElement | null>(null)
  const focusPopoverRef = useRef<HTMLElement | null>(null)
  const reminderPopoverRef = useRef<HTMLElement | null>(null)
  const globalFocusPopoverRef = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: 78, bottom: 38 })
  const [focusPosition, setFocusPosition] = useState({ left: 112, bottom: 38 })
  const [reminderPosition, setReminderPosition] = useState({ left: 146, bottom: 38 })
  const [globalFocusPosition, setGlobalFocusPosition] = useState({ left: 214, bottom: 38 })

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
  useLayoutEffect(() => {
    if (!reminderOpen || !reminderButtonRef.current) return
    const rect = reminderButtonRef.current.getBoundingClientRect()
    setReminderPosition({ left: rect.left, bottom: Math.max(8, window.innerHeight - rect.top + 7) })
  }, [reminderOpen])
  useLayoutEffect(() => {
    if (!globalFocusOpen || !globalFocusButtonRef.current) return
    const rect = globalFocusButtonRef.current.getBoundingClientRect()
    setGlobalFocusPosition({ left: Math.max(8, rect.left), bottom: Math.max(8, window.innerHeight - rect.top + 7) })
  }, [globalFocusOpen])

  const refreshReminderActivity = (): void => {
    void window.api.loadReminderActivity(50).then(setReminderActivity)
      .catch((error) => console.error('加载提醒记录失败', error))
  }

  useEffect(() => {
    refreshReminderActivity()
    return window.api.onReminderActivityChanged(refreshReminderActivity)
  }, [])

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
      if (!path.includes(reminderButtonRef.current as EventTarget) && !path.includes(reminderPopoverRef.current as EventTarget)) setReminderOpen(false)
      if (!path.includes(globalFocusButtonRef.current as EventTarget) && !path.includes(globalFocusPopoverRef.current as EventTarget)) setGlobalFocusOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { setOpen(false); setFocusOpen(false); setReminderOpen(false); setGlobalFocusOpen(false) }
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
      if (shortcutMatches(event, projectFocusShortcut)) {
        event.preventDefault()
        setFocusOpen((current) => !current)
        setOpen(false)
        setReminderOpen(false)
        return
      }
      const target = event.target
      const isEditing = target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]') !== null)
      if (isEditing) return
      if (shortcutMatches(event, syncWorkspaceShortcut)) {
        event.preventDefault()
        void syncCurrentWorkspace()
        return
      }
      if (shortcutMatches(event, globalFocusShortcut)) {
        event.preventDefault()
        if (focus?.targetType === 'global') onToggleFocusRun()
        else { setGlobalFocusOpen((current) => !current); setOpen(false); setFocusOpen(false); setReminderOpen(false) }
      }
    }
    window.addEventListener('keydown', handleBottomBarShortcut, true)
    return () => window.removeEventListener('keydown', handleBottomBarShortcut, true)
  }, [focus?.targetType, globalFocusShortcut, onToggleFocusRun, projectFocusShortcut, syncState, syncWorkspaceShortcut])

  useEffect(() => {
    const syncAfterNetworkRecovery = (): void => {
      void (async () => {
        if (syncState === 'syncing') return
        const info = await window.api.getDatabaseInfo()
        const [connection, settings] = await Promise.all([syncService.connection(), syncService.workspaceSettings()])
        if (!connection.configured || !settings.some((setting) => setting.workspaceId === info.workspaceId && setting.enabled)) return
        setSyncState('syncing')
        try {
          if (!await syncService.runNow()) throw new Error('Sync runtime is unavailable')
          setSyncState('success')
        } catch {
          setSyncState('failed')
        }
      })().catch(() => setSyncState('failed'))
    }
    window.addEventListener('online', syncAfterNetworkRecovery)
    return () => window.removeEventListener('online', syncAfterNetworkRecovery)
  }, [syncState])
  const syncTitle = syncState === 'syncing' ? localize('正在同步当前空间', 'Syncing current workspace')
    : syncState === 'success' ? localize('当前空间同步成功', 'Current workspace synced')
      : syncState === 'failed' ? localize('同步失败，点击重试', 'Sync failed; click to retry')
        : localize('立即同步当前空间', 'Sync current workspace now')
  const globalFocusActionTitle = focus?.targetType === 'global'
    ? focus.running ? localize('暂停全局推进', 'Pause global focus') : localize('继续全局推进', 'Continue global focus')
    : localize('开始全局推进', 'Start global focus')
  const globalFocusTitle = `${globalFocusActionTitle} · ${formatShortcut(globalFocusShortcut)}\n${formatLocalized('总时长 {minutes} 分钟 · 番茄数 {pomodoros}', 'Total {minutes} min · {pomodoros} pomodoros', {
    minutes: formatFocusDecimal(globalFocusStatistics.totalMinutes),
    pomodoros: formatFocusDecimal(globalFocusStatistics.totalPomodoros)
  })}`
  useEffect(() => {
    const close = (): void => { setOpen(false); setFocusOpen(false); setReminderOpen(false); setGlobalFocusOpen(false) }
    window.addEventListener('yishankanban:dismiss-bottom-popovers', close)
    return () => window.removeEventListener('yishankanban:dismiss-bottom-popovers', close)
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
      setReminderOpen(false)
    }
    window.addEventListener('keydown', toggleHistory)
    return () => window.removeEventListener('keydown', toggleHistory)
  }, [visitHistoryShortcut])

  useEffect(() => {
    document.documentElement.classList.toggle('bottom-popover-open', open || focusOpen || reminderOpen || globalFocusOpen)
    return () => document.documentElement.classList.remove('bottom-popover-open')
  }, [focusOpen, globalFocusOpen, open, reminderOpen])

  return <div className="app-bottom-bar">
    <button ref={buttonRef} type="button" className={open ? 'bottom-bar-history-button active' : 'bottom-bar-history-button'}
      onClick={() => { setOpen((current) => !current); setFocusOpen(false); setReminderOpen(false); setGlobalFocusOpen(false) }}
      title={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-label={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-expanded={open}>
      <FootprintIcon />
    </button>
    <button ref={focusButtonRef} type="button"
      className={projectFocusEnabled || focusOpen ? 'bottom-bar-project-focus-button active' : 'bottom-bar-project-focus-button'}
      onClick={() => { setFocusOpen((current) => !current); setOpen(false); setReminderOpen(false); setGlobalFocusOpen(false) }}
      title={formatLocalized('聚焦 · {shortcut}', 'Focus · {shortcut}', { shortcut: formatShortcut(projectFocusShortcut) })}
      aria-label={formatLocalized('聚焦 · {shortcut}', 'Focus · {shortcut}', { shortcut: formatShortcut(projectFocusShortcut) })} aria-expanded={focusOpen}>
      <ProjectFocusIcon />
      {projectFocusEnabled && <span>{projectFocusIds.size}</span>}
    </button>
    <button ref={reminderButtonRef} type="button"
      className={reminderOpen ? 'bottom-bar-reminder-button active' : 'bottom-bar-reminder-button'}
      onClick={() => {
        const next = !reminderOpen
        setReminderOpen(next); setOpen(false); setFocusOpen(false); setGlobalFocusOpen(false)
        if (next) {
          void window.api.markReminderActivityRead().then(() => {
            return window.api.loadReminderActivity(50)
          }).then(setReminderActivity).catch(() => {
            setReminderActivity((current) => ({ ...current, unreadCount: 0,
              items: current.items.map((item) => ({ ...item, read: true })) }))
          })
        }
      }} title={localize('提醒中心', 'Reminder center')} aria-label={localize('提醒中心', 'Reminder center')}
      aria-expanded={reminderOpen}>
      <ReminderBellIcon />
      {reminderActivity.unreadCount > 0 && <span className="bottom-bar-reminder-count">
        {reminderActivity.unreadCount > 99 ? '99+' : reminderActivity.unreadCount}
      </span>}
    </button>
    <button type="button" className={`bottom-bar-sync-button ${syncState}`} disabled={syncState === 'syncing'}
      onClick={() => void syncCurrentWorkspace()}
      title={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`}
      aria-label={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`} aria-live="polite">
      <CloudSyncIcon state={syncState} />
    </button>
    <button ref={globalFocusButtonRef} type="button" className={`bottom-bar-global-focus-button${focus?.targetType === 'global' || globalFocusOpen ? ' active' : ''}`}
      onClick={() => {
        if (focus?.targetType === 'global') { onToggleFocusRun(); setGlobalFocusOpen(false); return }
        setGlobalFocusOpen((current) => !current); setOpen(false); setFocusOpen(false); setReminderOpen(false)
      }} title={globalFocusTitle} aria-label={globalFocusTitle} aria-expanded={focus?.targetType === 'global' ? undefined : globalFocusOpen}>
      <CardActionIcon name="focus" />
      {focus?.targetType === 'global' && <span className="bottom-bar-global-focus-time">{_formatDuration(focus.running ? Math.max(0, focus.endsAt - clock) : focus.remainingMs)}</span>}
    </button>
    <button type="button" className={`bottom-bar-privacy-button${projectPrivacy.unlocked ? ' active' : ''}`}
      onClick={(event) => onOpenPrivacy(event.currentTarget.getBoundingClientRect())} title={projectPrivacy.unlocked ? localize('管理隐私空间', 'Manage private space') : localize('解锁隐私空间', 'Unlock private space')}
      aria-label={projectPrivacy.unlocked ? localize('管理隐私空间', 'Manage private space') : localize('解锁隐私空间', 'Unlock private space')}>
      <PrivacyLockIcon unlocked={projectPrivacy.unlocked} />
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
    {globalFocusOpen && focus?.targetType !== 'global' && createPortal(<section ref={globalFocusPopoverRef}
      className="global-focus-duration-popover app-floating-menu app-floating-menu-portal" style={globalFocusPosition}
      role="menu" aria-label={localize('选择全局推进时长', 'Choose global focus duration')}>
      {[
        { key: 'current', minutes: undefined, label: formatLocalized('推进 | {minutes}分钟（当前设置）', 'Focus | {minutes} minutes (current setting)', { minutes: globalFocusDurationMinutes }) },
        { key: '20', minutes: 20, label: localize('推进 | 20分钟', 'Focus | 20 minutes') },
        { key: '40', minutes: 40, label: localize('推进 | 40分钟', 'Focus | 40 minutes') },
        { key: '60', minutes: 60, label: localize('推进 | 1小时', 'Focus | 1 hour') },
        { key: '120', minutes: 120, label: localize('推进 | 2小时', 'Focus | 2 hours') }
      ].map((option) => <button type="button" role="menuitem" key={option.key} onClick={() => {
        setGlobalFocusOpen(false)
        onStartGlobalFocus(option.minutes)
      }}>{option.label}</button>)}
    </section>, document.body)}
    {reminderOpen && createPortal(<section ref={reminderPopoverRef} className="reminder-center-popover app-floating-menu app-floating-menu-portal"
      style={reminderPosition} aria-label={localize('提醒中心', 'Reminder center')}>
      <header><strong>{localize('提醒中心', 'Reminder center')}</strong>
        {reminderActivity.items.length > 0 && <button type="button" onClick={() => {
          void window.api.clearReminderActivity().then(() => setReminderActivity({ items: [], unreadCount: 0 }))
        }}>{localize('清空', 'Clear')}</button>}
      </header>
      {reminderActivity.items.length === 0
        ? <span className="reminder-center-empty">{localize('暂无提醒记录', 'No reminder activity')}</span>
        : <div className="reminder-center-list">{reminderActivity.items.map((item) => {
          const status = item.kind === 'missed' ? localize('已错过', 'Missed')
            : item.kind === 'snoozed' ? localize('稍后提醒', 'Snoozed') : localize('已投递', 'Delivered')
          const anchor = item.anchor === 'start' ? localize('开始', 'Start') : localize('截止', 'Due')
          const displayedAt = item.kind === 'snoozed' ? item.occurredAt : item.scheduledAt
          return <button type="button" key={item.id} onClick={() => { onOpenReminderCard(item.cardId); setReminderOpen(false) }}>
            <span className={`reminder-center-status ${item.kind}`}>{status}</span>
            <strong>{item.title || localize('未命名卡片', 'Untitled card')}</strong>
            <small>{anchor} · {new Date(displayedAt).toLocaleString()}</small>
          </button>
        })}</div>}
    </section>, document.body)}
    {focusOpen && createPortal(<section ref={focusPopoverRef} className={`project-focus-popover app-floating-menu app-floating-menu-portal${twoColumnProjects ? ' two-columns' : ''}`}
      style={focusPosition} role="menu" aria-label={localize('聚焦', 'Focus')}>
      <header>
        <strong>{localize('聚焦', 'Focus')}</strong>
        <button type="button" className="project-focus-all" onClick={() => onProjectFocusChange(false, new Set())}>
          {localize('取消聚焦', 'Clear focus')}
        </button>
      </header>
      <div className={`project-focus-options${twoColumnProjects ? ' two-columns' : ''}`}>{projects.map((project) => <label key={project.id}>
        <input type="checkbox" checked={projectFocusIds.has(project.id)} onChange={() => {
          const next = new Set(projectFocusIds)
          if (next.has(project.id)) next.delete(project.id)
          else next.add(project.id)
          onProjectFocusChange(next.size > 0, next)
        }} />
        <span className="project-focus-color" style={{ background: project.color }} />
        <ProjectName project={project} privateProjectIds={new Set(projectPrivacy.privateProjectIds)} />
      </label>)}</div>
    </section>, document.body)}
  </div>
}

function PrivacyPopover({ mode: initialMode, anchor, privacyState, onStateChange, onClose }: {
  mode: 'setup' | 'unlock' | 'manage'
  anchor: DOMRect
  privacyState: ProjectPrivacyState
  onStateChange: (state: ProjectPrivacyState) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const popoverRef = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: Math.max(8, anchor.left), top: Math.max(8, anchor.bottom + 7) })
  const [mode, setMode] = useState<'setup' | 'unlock' | 'manage' | 'recover' | 'security-questions' | 'change-password'>(initialMode)
  const [password, setPassword] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [questionOne, setQuestionOne] = useState<ProjectPrivacySecurityQuestionId>(privacyState.securityQuestionIds[0] || PROJECT_PRIVACY_SECURITY_QUESTION_IDS[0])
  const [questionTwo, setQuestionTwo] = useState<ProjectPrivacySecurityQuestionId>(privacyState.securityQuestionIds[1] || PROJECT_PRIVACY_SECURITY_QUESTION_IDS[1])
  const [answerOne, setAnswerOne] = useState('')
  const [answerTwo, setAnswerTwo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const passwordModal = mode !== 'manage'

  const questionLabel = (id: ProjectPrivacySecurityQuestionId): string => ({
    first_school: localize('你就读的第一所学校叫什么？', 'What was the name of your first school?'),
    childhood_nickname: localize('你小时候最常用的昵称是什么？', 'What was your most common childhood nickname?'),
    first_pet: localize('你的第一只宠物叫什么？', 'What was the name of your first pet?'),
    favorite_teacher: localize('你学生时代最喜欢的老师姓什么？', 'What was the surname of your favorite teacher?'),
    childhood_street: localize('你童年居住的街道叫什么？', 'What street did you live on as a child?'),
    memorable_city: localize('你第一次独自旅行去了哪个城市？', 'Which city did you first travel to alone?')
  })[id]
  const securityAnswers = (): ProjectPrivacySecurityAnswer[] => [
    { questionId: questionOne, answer: answerOne },
    { questionId: questionTwo, answer: answerTwo }
  ]

  useLayoutEffect(() => {
    const popover = popoverRef.current
    if (!popover) return
    const rect = popover.getBoundingClientRect()
    const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, anchor.right - rect.width))
    const below = anchor.bottom + 7
    const top = below + rect.height <= window.innerHeight - 8
      ? below
      : Math.max(8, anchor.top - rect.height - 7)
    setPosition({ left, top })
  }, [anchor, mode])

  useEffect(() => {
    if (passwordModal) return
    const closeOutside = (event: PointerEvent): void => {
      if (!popoverRef.current?.contains(event.target as Node)) onClose()
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [onClose, passwordModal])

  const run = async (): Promise<void> => {
    setError('')
    if ((mode === 'setup' || mode === 'recover' || mode === 'change-password') && password !== confirmation) {
      setError(localize('两次输入的密码不一致', 'The passwords do not match'))
      return
    }
    if ((mode === 'setup' || mode === 'recover' || mode === 'change-password') && password.length < 8) {
      setError(localize('密码至少需要 8 个字符', 'Password must contain at least 8 characters'))
      return
    }
    if ((mode === 'setup' || mode === 'recover' || mode === 'security-questions')
      && (questionOne === questionTwo || answerOne.trim().length < 2 || answerTwo.trim().length < 2)) {
      setError(questionOne === questionTwo
        ? localize('请选择两个不同的安全问题', 'Choose two different security questions')
        : localize('两个安全问题都需要填写答案，且至少 2 个字符', 'Answer both security questions using at least 2 characters'))
      return
    }
    setBusy(true)
    try {
      if (mode === 'setup') {
        await onStateChange(await window.api.setupProjectPrivacy(password, securityAnswers()))
        onClose()
      } else if (mode === 'unlock') {
        const result = await window.api.unlockProjectPrivacy(password)
        await onStateChange(result)
        if (result.needsSecurityQuestions) {
          setCurrentPassword(password); setPassword(''); setMode('security-questions')
        } else onClose()
      } else if (mode === 'recover') {
        await onStateChange(await window.api.recoverProjectPrivacy(securityAnswers(), password))
        onClose()
      } else if (mode === 'security-questions') {
        await onStateChange(await window.api.setProjectPrivacySecurityQuestions(currentPassword || password, securityAnswers()))
        onClose()
      } else if (mode === 'change-password') {
        await onStateChange(await window.api.changeProjectPrivacyPassword(currentPassword, password))
        onClose()
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught || '')
      const invalidPassword = message.includes('INVALID_PASSWORD')
      const invalidSecurityAnswers = message.includes('INVALID_SECURITY_ANSWERS')
      const invalidSecurityQuestions = message.includes('INVALID_SECURITY_QUESTIONS')
      const unavailable = message.includes('is not a function') || message.includes('No handler registered') || message.includes('not registered')
      setError(unavailable ? localize('隐私服务尚未更新，请完全退出并重新打开应用后再试', 'The privacy service has not been updated. Quit and reopen the app, then try again.')
        : invalidPassword ? localize('当前密码不正确', 'The current password is incorrect')
          : invalidSecurityAnswers ? localize('安全问题答案不正确', 'The security answers are incorrect')
            : invalidSecurityQuestions ? localize('请完整设置两个不同的安全问题', 'Set two different security questions and answer both')
            : localize('隐私操作未能完成，请重试', 'The privacy operation could not be completed. Try again.'))
    } finally { setBusy(false) }
  }

  const panel = <section ref={popoverRef}
      className={passwordModal ? 'board-settings-modal privacy-dialog' : 'privacy-dialog app-floating-menu app-floating-menu-portal'}
      style={passwordModal ? undefined : position} role="dialog" aria-modal={passwordModal}
      aria-labelledby={mode === 'manage' ? undefined : 'privacy-dialog-title'} aria-label={mode === 'manage' ? localize('隐私空间', 'Private space') : undefined}
      onPointerDown={(event) => event.stopPropagation()}>
      {mode !== 'manage' && <header><h2 id="privacy-dialog-title">{mode === 'setup' ? localize('设置隐私空间', 'Set up private space')
          : mode === 'unlock' ? localize('解锁隐私空间', 'Unlock private space')
            : mode === 'recover' ? localize('通过安全问题重置密码', 'Reset password with security questions')
              : mode === 'security-questions' ? localize('设置安全问题', 'Set security questions')
                : mode === 'change-password' ? localize('更改隐私密码', 'Change privacy password')
              : localize('隐私空间', 'Private space')}</h2>
        <button type="button" className="icon-button privacy-dialog-close" onClick={onClose} aria-label={localize('关闭', 'Close')}>×</button>
      </header>}
      <div className="modal-body privacy-dialog-body">{mode === 'manage' ? <>
        <div className="privacy-management-menu" role="menu">
          <button type="button" role="menuitem" className="board-menu-action" onClick={async () => { await onStateChange(await window.api.lockProjectPrivacy()); onClose() }}>{localize('锁定', 'Lock')}</button>
          <button type="button" role="menuitem" className="board-menu-action" onClick={() => { setMode('security-questions'); setCurrentPassword(''); setAnswerOne(''); setAnswerTwo(''); setError('') }}>{localize('更改安全问题', 'Change security questions')}</button>
          <button type="button" role="menuitem" className="board-menu-action" onClick={() => { setMode('change-password'); setPassword(''); setCurrentPassword(''); setConfirmation(''); setError('') }}>{localize('更改密码', 'Change password')}</button>
          <button type="button" role="menuitem" className="board-menu-action" onClick={() => void showAppAlert({
            title: localize('自动锁定设置', 'Automatic lock settings'),
            message: localize('入口已添加，自动锁定的触发条件和时间规则将在后续确定。', 'The entry is ready. Automatic-lock triggers and timing rules will be decided later.')
          })}>{localize('自动锁定设置', 'Automatic lock settings')}</button>
        </div>
      </> : <>
        {mode === 'setup' && <>
          <p>{localize('此功能只在应用内隐藏项目，不会加密 SQLite 文件。密码和安全问题答案原文都不会保存。', 'This hides projects inside the app only; it does not encrypt the SQLite file. Plaintext passwords and security answers are never stored.')}</p>
          <div className="privacy-risk-notice" role="alert">
            <strong>{localize('忘记密码可能导致无法解锁', 'A forgotten password may prevent unlocking')}</strong>
            <span>{localize('忘记密码后，需要同时正确回答两个安全问题才能重置密码。请设置你能长期记住、他人不易猜到的答案。', 'If you forget the password, both security questions must be answered correctly to reset it. Choose answers you can remember but others cannot easily guess.')}</span>
          </div>
        </>}
        {mode === 'security-questions' && <p>{privacyState.needsSecurityQuestions
          ? localize('现有隐私空间需要升级：请验证当前密码并设置两个安全问题。', 'Upgrade the existing private space by verifying your password and setting two security questions.')
          : localize('更改安全问题需要验证当前密码。保存后，原来的问题和答案立即失效。', 'Verify the current password to change security questions. Previous questions and answers become invalid immediately.')}</p>}
        {mode === 'change-password' && <input type="password" value={currentPassword} autoFocus placeholder={localize('当前密码', 'Current password')} onChange={(event) => setCurrentPassword(event.target.value)} />}
        {mode === 'security-questions' && <input type="password" value={currentPassword} autoFocus placeholder={localize('当前密码', 'Current password')} onChange={(event) => setCurrentPassword(event.target.value)} />}
        {(mode === 'setup' || mode === 'recover' || mode === 'security-questions') && <div className="privacy-security-questions">
          <label><span>{localize('安全问题 1', 'Security question 1')}</span><select value={questionOne} onChange={(event) => setQuestionOne(event.target.value as ProjectPrivacySecurityQuestionId)}>{PROJECT_PRIVACY_SECURITY_QUESTION_IDS.map((id) => <option key={id} value={id}>{questionLabel(id)}</option>)}</select></label>
          <input type="text" value={answerOne} placeholder={localize('答案 1', 'Answer 1')} onChange={(event) => setAnswerOne(event.target.value)} />
          <label><span>{localize('安全问题 2', 'Security question 2')}</span><select value={questionTwo} onChange={(event) => setQuestionTwo(event.target.value as ProjectPrivacySecurityQuestionId)}>{PROJECT_PRIVACY_SECURITY_QUESTION_IDS.map((id) => <option key={id} value={id}>{questionLabel(id)}</option>)}</select></label>
          <input type="text" value={answerTwo} placeholder={localize('答案 2', 'Answer 2')} onChange={(event) => setAnswerTwo(event.target.value)} />
        </div>}
        {mode !== 'security-questions' && <input type="password" value={password} autoFocus={mode !== 'recover' && mode !== 'change-password'} placeholder={mode === 'unlock' ? localize('当前密码', 'Current password') : localize('新密码（至少 8 个字符）', 'New password (at least 8 characters)')} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && mode === 'unlock') void run() }} />}
        {(mode === 'setup' || mode === 'recover' || mode === 'change-password') && <input type="password" value={confirmation} placeholder={localize('再次输入新密码', 'Enter new password again')} onChange={(event) => setConfirmation(event.target.value)} />}
        {error && <p className="privacy-dialog-error" role="alert">{error}</p>}
        <div className="privacy-dialog-actions">
          {mode === 'unlock' && !privacyState.needsSecurityQuestions && <button type="button" className="secondary-button" onClick={() => { setMode('recover'); setPassword(''); setError('') }}>{localize('忘记密码', 'Forgot password')}</button>}
          {mode === 'recover' && <button type="button" className="secondary-button" onClick={() => { setMode('unlock'); setError('') }}>{localize('返回', 'Back')}</button>}
          <button type="button" className="primary-button" disabled={busy} onClick={() => void run()}>{busy ? localize('正在验证…', 'Verifying…') : mode === 'unlock' ? localize('解锁', 'Unlock') : localize('确认', 'Confirm')}</button>
        </div>
      </>}</div>
    </section>
  return createPortal(passwordModal
    ? <div className="modal-backdrop privacy-password-backdrop" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>{panel}</div>
    : panel, document.body)
}

export default AppLayout
