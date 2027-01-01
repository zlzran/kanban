import { syncCompatibilityMessage } from '../utils/syncCompatibility'
import { useFloatingMenu } from '../hooks/useContextMenuPosition'
import type { StatusColumn } from '../platform/statusColumns'
import { BellOff, Pause } from '../components/icons/Glyph'
import { useFocusHistory } from '../features/focus/FocusHistory'
import { focusBannerTargetTitle } from '../../../shared/utils/focusBanner'
import { focusItems, MAX_FOCUS_SESSIONS } from '../../../shared/utils/focusSessions'
import { focusDisplayMs } from '../../../shared/utils/focusClock'
import { CardFocusProvider, FocusSettings, DurationPicker, validFocusMinutes } from '../features/focus/CardFocusPanel'
import type { CardFocusOptions } from '../operations/boardAppOperations'
import { SyncConflictDialog } from '../features/settings/SyncConflicts'
import { subscribeEntities } from '../platform/entitySubscriptions'
import ReminderCenter from '../components/ReminderCenter'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'
import { idleOptions, usePrivacyTimeout } from '../hooks/usePrivacyTimeout'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import { CardActionIcon, CloudSyncIcon, FootprintIcon, UndoHistoryIcon, PrivacyLockIcon, ProjectFocusIcon, ReminderBellIcon, SearchIcon } from '../components/icons/AppIcons'
import { formatShortcut, shortcutMatches } from '../utils/shortcuts'
import { ProjectBar, ProjectInfoBar, ProjectName } from '../features/projects/ProjectComponents'
import { AppSidebar, FocusPanel, FocusSessionSummary, bannerProgress, type AppView, type VisitHistoryEntry } from './AppSidebar'
import { formatDuration as _formatDuration, formatFocusDecimal } from '../../../shared/utils'
import type { BoardLayoutTuning } from '../features/settings/BoardLayoutTuner'
import type { ProjectPrivacyState, SidebarItemId } from '../../../shared/types'
import { syncService } from '../platform/electronSyncService'
import { showAppAlert, showAppConfirm } from '../components/feedback/AppDialogPopover'
import { PROJECT_PRIVACY_SECURITY_QUESTION_IDS } from '../../../shared/constants'
import type { ProjectPrivacySecurityAnswer, ProjectPrivacySecurityQuestionId } from '../../../shared/types'

export interface AppLayoutSurfaceBrightness {
  project: number
  board: number
  card: number
}

type ReadHistory = import('../hooks/useUndoRedo').UseUndoRedoResult['readHistory']
export interface AppLayoutProps {
  readHistory: ReadHistory
  view: AppView
  fontSize: BoardState['displaySettings']['fontSize']
  surfaceThemeColor: string
  surfaceBrightness: AppLayoutSurfaceBrightness
  surfacePalette: { cornerRadius: number }
  defaultTheme: boolean
  boardLayoutTuning?: BoardLayoutTuning | null
  activeProjects: Project[]
  openProjects: Project[]
  pinnedProjectIds: ReadonlySet<string>
  onToggleProjectPin: (id: string) => void
  onCloseProjectTab: (id: string) => void
  focusProjects: Project[]
  activeProjectId: string | null
  requestedProjectRenameId: string | null
  selectedProject: Project | null
  visibleProjectCardCount: number
  projectFocusMinutes: number
  projectPomodoroCount: number
  visibleBoards: Board[]
  activeTags: CardTag[]
  statusColumns: StatusColumn[]
  onToggleStatusColumn: (status: StatusColumn) => void
  projectHasNotes: boolean
  tagViewSettings?: ProjectTagViewSettings
  focus: BoardState['focus']
  countUp: boolean
  onCountUpChange: (value: boolean) => void
  focusIndicators: FocusIndicators
  onFocusIndicatorChange: (key: keyof FocusIndicators, enabled: boolean) => void
  onFocusDurationChange: (minutes: number) => void
  pausedActions: { title: string; resume: () => void }[]
  globalFocusDurationMinutes: number
  focusHeading: string
  focusTargetTitle: string | null
  shortcuts: Pick<BoardState['shortcuts'], 'boards' | 'inboxView' | 'important' | 'habits' | 'plan' | 'tags' | 'settings' | 'projectTabs' | 'projectFocus' | 'syncWorkspace' | 'globalFocus'>
  searchShortcut: string
  visitHistoryShortcut: string
  onViewChange: (view: AppView) => void
  sidebarOrder: SidebarItemId[]
  sidebarPinned: SidebarItemId[]
  onSidebarLayoutChange: (order: SidebarItemId[], pinned: SidebarItemId[]) => void
  navigation: React.ReactNode
  locationStatus: React.ReactNode
  visitHistory: VisitHistoryEntry[]
  onVisitHistoryEntry: (key: string) => void
  projectFocusEnabled: boolean
  projectFocusIds: Set<string>
  onProjectFocusChange: (enabled: boolean, ids: Set<string>) => void
  onSelectActiveProject: (projectId: string) => void
  onAddProject: () => void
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
  canAddPrivateProject: boolean
  onPrivacyUpgrade: () => void
  onStartGlobalFocus: (durationMinutes?: number) => void
  onToggleFocusRun: () => void
  onStartTaskTimer: (id: string, options?: CardFocusOptions) => void
  directFocusSwitch: boolean
  onDirectFocusSwitch: (enabled: boolean) => void
  onStopFocus: (item?: NonNullable<BoardState['focus']>, discard?: boolean) => void
  onLocateFocusCard: (cardId: string) => void
  onOpenSearch: () => void
  onOpenReminderCard: (cardId: string) => void
  onFocusTargetPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  children: React.ReactNode
  overlays?: React.ReactNode
}

export function AppLayout(props: AppLayoutProps): React.JSX.Element {
  const {
    view, fontSize, surfaceThemeColor, surfaceBrightness, surfacePalette, defaultTheme, boardLayoutTuning,
    activeProjects, openProjects, pinnedProjectIds, onToggleProjectPin, onCloseProjectTab, focusProjects, activeProjectId, requestedProjectRenameId,
    selectedProject, visibleProjectCardCount, projectFocusMinutes, projectPomodoroCount, visibleBoards,
    activeTags, statusColumns, onToggleStatusColumn, projectHasNotes, tagViewSettings,
    focus, globalFocusDurationMinutes, focusIndicators, focusHeading, focusTargetTitle, shortcuts, searchShortcut, visitHistoryShortcut,
    onViewChange, sidebarOrder, sidebarPinned, onSidebarLayoutChange, visitHistory, onVisitHistoryEntry, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
    onSelectActiveProject, onAddProject, onRenameProject, onProjectRenameComplete, onReorderProjects,
    onRenameRequestHandled, onTagViewChange, onViewPinValidationFailure, onRenameRequest, onArchiveProject, onDeleteProject, projectPrivacy, onProjectPrivacyChange, onStartGlobalFocus,
    onToggleFocusRun, onStopFocus, onLocateFocusCard, onOpenSearch, onOpenReminderCard, onFocusTargetPointerDown,
    children, overlays
  } = props
  // Local presentation only. Selecting a marker never switches the active clock.
  const [bannerMarker, setBannerMarker] = useState<string | null>()
  useLayoutEffect(() => setBannerMarker(undefined), [focus?.sessionId, focus?.cardId, focus?.targetType, focus?.untimed, focusIndicators.inAppFocusBannerEnabled])
  const showBanner = focusIndicators.inAppFocusBannerEnabled && (!focus?.untimed || bannerMarker !== null)
  const bannerSession = showBanner
    ? focus?.pausedSessions?.find(item => item.untimed && item.cardId === bannerMarker) ?? focus
    : undefined
  const [privacyDialog, setPrivacyDialog] = useState<{ mode: 'setup' | 'unlock' | 'manage'; anchor: DOMRect; pendingProject?: { id: string; isPrivate: boolean } } | null>(null)

  const lockPrivacy = useCallback(() => {
    const active = captureWorkspaceGuard()
    void window.api.lockProjectPrivacy().then((next) => {
      if (!active()) return
      onProjectPrivacyChange(next)
      setPrivacyDialog(null)
    }).catch(() => showAppAlert({
      title: localize('无法锁定隐私空间', 'Could not lock private space'),
      message: localize('请再次点击锁定。', 'Please click Lock again.')
    }))
  }, [onProjectPrivacyChange])
  const timeout = usePrivacyTimeout(projectPrivacy.unlocked, lockPrivacy)

  const requestProjectPrivacy = (projectId: string, isPrivate: boolean, anchor: DOMRect): void => {
    if (isPrivate && !props.canAddPrivateProject) return props.onPrivacyUpgrade()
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
      <div className="window-top-drag" aria-hidden="true" />
      <AppSidebar view={view} shortcuts={shortcuts} sidebarOrder={sidebarOrder} sidebarPinned={sidebarPinned}
        onViewChange={onViewChange} onSidebarLayoutChange={onSidebarLayoutChange} />
      <main className={`workspace page-workspace ${view}-workspace`} onPointerDownCapture={onFocusTargetPointerDown}>
        <div className={`page-frame ${view}-page-frame`}>
          {view === 'boards' && (
            <>
              <ProjectBar
                projects={openProjects}
                allProjects={activeProjects}
                pinnedProjectIds={pinnedProjectIds}
                onToggleProjectPin={onToggleProjectPin}
                onCloseTab={onCloseProjectTab}
                privateProjectIds={new Set(projectPrivacy.privateProjectIds)}
                activeProjectId={activeProjectId}
                projectTabsShortcut={shortcuts.projectTabs}
                requestedRenameId={requestedProjectRenameId}
                onRenameRequestHandled={onRenameRequestHandled}
                onSelect={onSelectActiveProject}
                onAdd={onAddProject}
                onRename={onRenameProject}
                onRenameComplete={onProjectRenameComplete}
                onReorder={onReorderProjects}
              />
              {!openProjects.length && activeProjects.length > 0 && !activeProjectId ? (
                <section className="project-tab-picker page-content-region">
                  <h2>{localize('打开项目', 'Open a project')}</h2>
                  <div>{activeProjects.map(project => <button key={project.id} onClick={() => onSelectActiveProject(project.id)}>
                    <span className="project-tab-dot" style={{ backgroundColor: project.color }} />
                    <ProjectName project={project} privateProjectIds={new Set(projectPrivacy.privateProjectIds)} />
                  </button>)}</div>
                </section>
              ) : <ProjectInfoBar
                project={selectedProject}
                projectCount={activeProjects.length}
                boardCount={visibleBoards.length}
                cardCount={visibleProjectCardCount}
                focusMinutes={projectFocusMinutes}
                pomodoroCount={projectPomodoroCount}
                tags={activeTags}
                statusColumns={statusColumns} onToggleStatusColumn={onToggleStatusColumn}
                projectHasNotes={projectHasNotes}
                tagViewSettings={tagViewSettings}
                onTagViewChange={onTagViewChange}
                onViewPinValidationFailure={onViewPinValidationFailure}
                onRenameRequest={onRenameRequest}
                onArchive={onArchiveProject}
                onDelete={onDeleteProject}
                privateProjectIds={new Set(projectPrivacy.privateProjectIds)}
                onTogglePrivate={requestProjectPrivacy}
              />}
            </>
          )}
          <CardFocusProvider settings={props}>{children}</CardFocusProvider>
          {showBanner && focus && (
            <div className="page-focus-region">
              <FocusPanel
                marker={bannerMarker} onMarkerChange={setBannerMarker}
                focus={focus}
                heading={focusHeading}
                pausedActions={props.pausedActions}
                title={focusTargetTitle}
                formatDuration={_formatDuration}
                onToggleRun={onToggleFocusRun}
                onStop={onStopFocus}
                onLocate={onLocateFocusCard}
              />
            </div>
          )}
        </div>
      </main>
      <BottomBar visibleMarker={bannerSession?.untimed ? bannerSession.cardId : undefined} onMarkerChange={setBannerMarker} navigation={props.navigation} locationStatus={props.locationStatus} readHistory={props.readHistory} entries={visitHistory} onOpenEntry={onVisitHistoryEntry} projects={focusProjects}
        projectFocusEnabled={projectFocusEnabled} projectFocusIds={projectFocusIds} onProjectFocusChange={onProjectFocusChange}
        visitHistoryShortcut={visitHistoryShortcut} projectFocusShortcut={shortcuts.projectFocus}
        syncWorkspaceShortcut={shortcuts.syncWorkspace} globalFocusShortcut={shortcuts.globalFocus} projectPrivacy={projectPrivacy} focus={focus}
        countUp={props.countUp} onCountUpChange={props.onCountUpChange}
        globalFocusDurationMinutes={globalFocusDurationMinutes} focusIndicators={focusIndicators}
        onFocusDurationChange={props.onFocusDurationChange} onFocusIndicatorChange={props.onFocusIndicatorChange}
        directFocusSwitch={props.directFocusSwitch} onDirectFocusSwitch={props.onDirectFocusSwitch}
        currentTitle={focus?.targetType === 'global' ? localize('快速推进', 'Quick focus') : focusTargetTitle}
        onLocateCurrent={focus && (focus.targetType || 'card') === 'card' ? () => onLocateFocusCard(focus.cardId) : undefined}
        onStopFocus={onStopFocus}
        pausedActions={props.pausedActions} onStartGlobalFocus={onStartGlobalFocus} onToggleFocusRun={onToggleFocusRun}
        onOpenReminderCard={onOpenReminderCard}
        onOpenPrivacy={(anchor) => {
          if (!projectPrivacy.pending && !projectPrivacy.configured && !props.canAddPrivateProject) return props.onPrivacyUpgrade()
          setPrivacyDialog({ mode: projectPrivacy.pending ? 'unlock' : projectPrivacy.configured ? projectPrivacy.unlocked ? 'manage' : 'unlock' : 'setup', anchor })
        }} />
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
      <SyncConflictDialog locked={projectPrivacy.configured && !projectPrivacy.unlocked} />
      {privacyDialog && <PrivacyPopover timeout={timeout} onLock={lockPrivacy} mode={privacyDialog.mode} anchor={privacyDialog.anchor} privacyState={projectPrivacy}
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

type FocusIndicators = Pick<BoardState['displaySettings'], 'dockTimerEnabled' | 'statusBarTimerEnabled' | 'inAppFocusBannerEnabled'>

function BottomBar({ visibleMarker, onMarkerChange, navigation, locationStatus, currentTitle, onLocateCurrent, directFocusSwitch, onDirectFocusSwitch, countUp, onCountUpChange, focusIndicators, onFocusIndicatorChange, onFocusDurationChange, onStopFocus, readHistory, entries, onOpenEntry, projects, projectFocusEnabled, projectFocusIds, onProjectFocusChange,
  visitHistoryShortcut, projectFocusShortcut, syncWorkspaceShortcut, globalFocusShortcut, projectPrivacy, focus, pausedActions, globalFocusDurationMinutes, onStartGlobalFocus, onToggleFocusRun, onOpenReminderCard, onOpenPrivacy }: {
  visibleMarker: string | undefined
  onMarkerChange: (id: string | null) => void
  readHistory: ReadHistory
  entries: VisitHistoryEntry[]
  currentTitle: string | null
  onLocateCurrent?: () => void
  navigation: React.ReactNode
  locationStatus: React.ReactNode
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
  countUp: boolean
  onCountUpChange: (value: boolean) => void
  focusIndicators: FocusIndicators
  onFocusIndicatorChange: (key: keyof FocusIndicators, enabled: boolean) => void
  onFocusDurationChange: (minutes: number) => void
  directFocusSwitch: boolean
  onDirectFocusSwitch: (enabled: boolean) => void
  onStopFocus: (item?: NonNullable<BoardState['focus']>, discard?: boolean) => void
  pausedActions: { title: string; resume: () => void }[]
  globalFocusDurationMinutes: number
  onStartGlobalFocus: (durationMinutes?: number) => void
  onToggleFocusRun: () => void
  onOpenReminderCard: (cardId: string) => void
  onOpenPrivacy: (anchor: DOMRect) => void
}): React.JSX.Element {
  const twoColumnProjects = projects.length > 8
  const [open, setOpen] = useState(false)
  const [actions, setActions] = useState<ReturnType<ReadHistory> | null>(null)
  const actionsButton = useRef<HTMLButtonElement>(null)
  const actionsPanel = useFloatingMenu<HTMLElement>(actions ? actionsButton : null, 'start', 'above')
  type Range = { direction: 'undo' | 'redo'; count: number }
  const [direction, setDirection] = useState<Range['direction']>('undo')
  const [preview, setPreview] = useState<Range | null>(null)
  const [pendingRange, setPendingRange] = useState<Range | null>(null)
  const historyOpen = actions !== null
  useLayoutEffect(() => {
    if (!historyOpen) return
    const refresh = (): void => {
      setPendingRange(null)
      setPreview(null)
      setActions(readHistory())
    }
    window.addEventListener('yishankanban:history-changed', refresh)
    return () => window.removeEventListener('yishankanban:history-changed', refresh)
  }, [historyOpen, readHistory])
  const range = pendingRange ?? preview
  const applyRange = ({ direction, count }: Range): void => {
    const item = actions?.[direction][count - 1]
    setPreview(null)
    setPendingRange(null)
    item?.apply()
  }
  const [focusOpen, setFocusOpen] = useState(false)
  const [allMinutes, setAllMinutes] = useState(0)
  const [globalMinutes, setGlobalMinutes] = useState(0)
  const [latest, setLatest] = useState<import('../../../shared/types').GlobalFocusStatistics['latest']>()
  const assignLatest = async (projectId: string): Promise<void> => {
    const project = projects.find(item => item.id === projectId)
    if (!project || !latest) return
    const active = captureWorkspaceGuard()
    setGlobalFocusOpen(false)
    const time = new Date(latest.completedAt).toLocaleString()
    if (!await showAppConfirm({
      title: localize('分配快速推进', 'Assign quick focus'),
      message: localize('将这次推进计入项目？', 'Credit this session to the project?') +
        ' ' + project.title + ' · ' + time + ' · ' + formatFocusDecimal(latest.minutes) + ' min'
    }) || !active()) return
    try {
      await workspaceRepository.assignGlobalFocusRecord(latest.id, 'project', project.id)
      if (active()) setLatest(current => current?.id === latest.id ? undefined : current)
    } catch {
      if (active()) void showAppAlert({
        title: localize('未能分配推进', 'Could not assign focus'),
        message: localize('请核对推进记录和项目状态后重试。', 'Check the session and project, then try again.')
      })
    }
  }
  useEffect(() => {
    let generation = 0
    const refresh = (): void => {
      const request = ++generation
      void workspaceRepository.loadGlobalFocusStatistics()
        .then(value => { if (request === generation) { setAllMinutes(value.allMinutes ?? value.totalMinutes); setGlobalMinutes(value.totalMinutes); setLatest(value.latest) } })
        .catch(error => console.error('加载快速推进统计失败', error))
    }
    const stop = subscribeEntities(['focus_record'], refresh)
    const switched = (): void => { setAllMinutes(0); setGlobalMinutes(0); setLatest(undefined); refresh() }
    window.addEventListener('yishankanban:workspace-switched', switched)
    refresh()
    return () => {
      generation++
      stop()
      window.removeEventListener('yishankanban:workspace-switched', switched)
    }
  }, [])
  const [globalFocusOpen, setGlobalFocusOpen] = useState(false)
  useEffect(() => window.api.onFocusListAction((target) => {
    if (target?.end && focus && focus.cardId === target.cardId && focus.endsAt === target.endsAt
      && (focus.targetType || 'card') === (target.targetType || 'card')) {
      setGlobalFocusOpen(false)
      onStopFocus()
      return
    }
    if (target && !target.end) {
      const index = focus?.pausedSessions?.findIndex(item => item.cardId === target.cardId &&
        (item.targetType || 'card') === (target.targetType || 'card') && item.endsAt === target.endsAt)
      if (index != null && index >= 0) {
        setGlobalFocusOpen(false)
        pausedActions[index].resume()
        return
      }
    }
    setReminderOpen(false)
    setFocusOpen(false)
    setOpen(false)
    setGlobalFocusOpen(true)
  }), [focus, pausedActions, onStopFocus])
  const [historyRequest, setHistoryRequest] = useState(0)
  useEffect(() => {
    const openHistory = (): void => {
      setHistoryRequest(value => value + 1)
      setReminderOpen(true)
      setOpen(false)
      setFocusOpen(false)
      setGlobalFocusOpen(false)
    }
    window.addEventListener('open-reminder-history', openHistory)
    return () => window.removeEventListener('open-reminder-history', openHistory)
  }, [])
  const [reminderOpen, setReminderOpen] = useState(false)
  const [remindersMuted, setRemindersMuted] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  const [clock, setClock] = useState(Date.now())
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'success' | 'failed'>('idle')

  useLayoutEffect(() => {
    if (!focus?.running || (focus.targetType !== 'global' && focusIndicators.inAppFocusBannerEnabled && !globalFocusOpen)) return
    setClock(Date.now())
    const timer = window.setInterval(() => setClock(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [focus?.endsAt, focus?.running, focus?.targetType, focusIndicators.inAppFocusBannerEnabled, globalFocusOpen])
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const focusButtonRef = useRef<HTMLButtonElement | null>(null)
  const reminderButtonRef = useRef<HTMLButtonElement | null>(null)
  const globalFocusButtonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLElement>(open ? buttonRef : null, 'start', 'above')
  const focusPopoverRef = useFloatingMenu<HTMLElement>(focusOpen ? focusButtonRef : null, 'start', 'above')
  const reminderPopoverRef = useFloatingMenu<HTMLElement>(reminderOpen ? reminderButtonRef : null, 'start', 'above')
  const openFocusHistory = useFocusHistory()
  useEffect(() => {
    const records = () => openFocusHistory({})
    window.addEventListener('open-focus-records', records)
    return () => window.removeEventListener('open-focus-records', records)
  }, [openFocusHistory])
  const globalFocusPopoverRef = useFloatingMenu<HTMLElement>(globalFocusOpen ? globalFocusButtonRef : null, 'start', 'above')

  const [workspaceVersion, setWorkspaceVersion] = useState(0)
  useEffect(() => {
    const reset = (): void => {
      setReminderOpen(false)
      setUnreadCount(0)
      setWorkspaceVersion((value) => value + 1)
    }
    window.addEventListener('yishankanban:workspace-switched', reset)
    return () => window.removeEventListener('yishankanban:workspace-switched', reset)
  }, [])

  useEffect(() => {
    if (reminderOpen) return
    let version = 0
    const refresh = (): void => {
      const request = ++version
      void workspaceRepository.remindersMuted().then((muted) => {
        if (request === version) setRemindersMuted(muted)
      }).catch(() => { /* Keep the last known state. */ })
      void workspaceRepository.loadReminderActivity(1, false).then((page) => {
        if (request === version) setUnreadCount(page.unreadCount)
      }).catch(() => { /* Retry on the next activity change or open. */ })
    }
    refresh()
    const unsubscribe = window.api.onReminderActivityChanged(refresh)
    return () => { version++; unsubscribe() }
  }, [reminderOpen, projectPrivacy.unlocked, workspaceVersion])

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
      if (!path.includes(actionsButton.current as EventTarget) && !path.includes(actionsPanel.current as EventTarget)) setActions(null)
      if (!path.includes(buttonRef.current as EventTarget) && !path.includes(popoverRef.current as EventTarget)) setOpen(false)
      if (!path.includes(focusButtonRef.current as EventTarget) && !path.includes(focusPopoverRef.current as EventTarget)) setFocusOpen(false)
      if (!(event.target as Element).closest?.('.themed-picker-popover')
        && !path.includes(reminderButtonRef.current as EventTarget) && !path.includes(reminderPopoverRef.current as EventTarget)) setReminderOpen(false)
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
        message: syncCompatibilityMessage(error) ?? localize('当前空间未能完成同步，请检查网络和云端连接后重试。', 'The current workspace could not be synced. Check the network and cloud connection, then try again.')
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
        if (!event.repeat) toggleFocusPopover()
      }
    }
    window.addEventListener('keydown', handleBottomBarShortcut, true)
    return () => window.removeEventListener('keydown', handleBottomBarShortcut, true)
  }, [globalFocusShortcut, projectFocusShortcut, syncState, syncWorkspaceShortcut])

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
  function toggleFocusPopover(): void {
    setGlobalFocusOpen(current => !current)
    setOpen(false)
    setFocusOpen(false)
    setReminderOpen(false)
  }
  const focusTime = focus ? _formatDuration(focusDisplayMs(focus, clock)) : ''
  const count = focus ? pausedActions.length + 1 : 0
  const [quickMinutes, setQuickMinutes] = useState(String(globalFocusDurationMinutes))
  useEffect(() => {
    if (!globalFocusOpen) setQuickMinutes(String(globalFocusDurationMinutes))
  }, [globalFocusOpen, globalFocusDurationMinutes])
  const startQuick = () => {
    if (!countUp && !validFocusMinutes(quickMinutes)) return
    setGlobalFocusOpen(false)
    onStartGlobalFocus(countUp ? undefined : Number(quickMinutes))
  }
  const items = focusItems(focus)
  const quick = items.find(item => item.targetType === 'global')
  const focusPanelTitle = localize('快速推进', 'Quick focus')
  const globalFocusActionTitle = focus ? localize('推进控制与设置', 'Focus controls and settings') : localize('开始快速推进', 'Start quick focus')
  const globalFocusTitle = [globalFocusActionTitle + ' · ' + formatShortcut(globalFocusShortcut),
    formatLocalized('总推进时长 {minutes} 分钟', 'Total focus: {minutes} min', { minutes: formatFocusDecimal(allMinutes) }),
    formatLocalized('快速推进时长 {minutes} 分钟', 'Quick focus: {minutes} min', { minutes: formatFocusDecimal(globalMinutes) })
  ].join('\n')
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
    <nav className="page-navigation" aria-label={localize('页面导航', 'Page navigation')}>{navigation}</nav>
    <button ref={buttonRef} type="button" className={open ? 'bottom-bar-history-button active' : 'bottom-bar-history-button'}
      onClick={() => { setOpen((current) => !current); setFocusOpen(false); setReminderOpen(false); setGlobalFocusOpen(false) }}
      title={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-label={formatLocalized('足迹 · {shortcut}', 'Visit history · {shortcut}', { shortcut: formatShortcut(visitHistoryShortcut) })}
      aria-expanded={open}>
      <FootprintIcon />
    </button>
    <button ref={actionsButton} type="button" className={'bottom-bar-history-button' + (actions ? ' active' : '')}
      title={localize('撤销历史', 'Undo history')} aria-label={localize('撤销历史', 'Undo history')}
      aria-expanded={!!actions} onClick={() => {
        setPreview(null)
        setPendingRange(null)
        const next = actions ? null : readHistory()
        setDirection(next?.redo.length && !next.undo.length ? 'redo' : 'undo')
        setActions(next)
      }}>
      <UndoHistoryIcon />
    </button>
    {actions && createPortal(<section ref={actionsPanel} className="visit-history-popover undo-history app-floating-menu app-floating-menu-portal"
      style={{ maxHeight: 'min(430px, calc(100vh - 46px))' }} role="menu" aria-label={localize('撤销历史', 'Undo history')}>
      <div className="history-tabs" role="tablist" aria-label={localize('操作类型', 'Action type')}>
        {(['undo', 'redo'] as const).map(key => <button key={key} type="button" role="tab"
          aria-selected={direction === key} disabled={!!pendingRange}
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            event.stopPropagation()
            const other = event.currentTarget.parentElement?.querySelectorAll('button')[key === 'undo' ? 1 : 0]
            other?.focus()
            other?.click()
          }}
          onClick={() => { setPreview(null); setDirection(key) }}>
          {key === 'undo' ? localize('撤销', 'Undo') : localize('重做', 'Redo')} ({actions[key].length})
        </button>)}
      </div>
      {(actions.undo.length > 0 || actions.redo.length > 0) && !pendingRange && <button type="button" className="clear-local-history"
        onClick={async () => {
          setActions(null)
          if (await showAppConfirm({
            title: localize('清空操作历史？', 'Clear history?'),
            message: localize('将清空当前工作区在本机的撤销和重做记录，已保存的内容保持不变。', 'Clear undo and redo on this device for this workspace. Saved content will stay unchanged.'),
            confirmLabel: localize('确认清空', 'Clear history')
          })) actions.clear()
        }}>{localize('清空历史', 'Clear history')}</button>}
      <div key={direction} className="history-rows" role="tabpanel" aria-label={direction === 'undo' ? localize('撤销', 'Undo') : localize('重做', 'Redo')}>
        {!actions[direction].length && <span className="visit-history-empty">{direction === 'undo'
          ? localize('暂无可撤销的操作', 'Nothing to undo') : localize('暂无可重做的操作', 'Nothing to redo')}</span>}
        {actions[direction].map((item, i) => <button type="button" role="menuitem" key={i}
          data-in-range={range?.direction === direction && i < range.count}
          disabled={!!pendingRange}
          onMouseEnter={() => setPreview({ direction, count: i + 1 })}
          onFocus={() => setPreview({ direction, count: i + 1 })}
          onMouseLeave={() => setPreview(null)}
          onBlur={() => setPreview(null)}
          onClick={() => {
            const selection = { direction, count: i + 1 }
            if (selection.count > 5) setPendingRange(selection)
            else applyRange(selection)
          }}>
          <span>{item.label}</span><time>{new Date(item.createdAt).toLocaleTimeString()}</time>
          {item.detail && (!projectPrivacy.configured || projectPrivacy.unlocked
            || item.projectIds?.every(id => !projectPrivacy.privateProjectIds.includes(id))) && <small>{item.detail}</small>}
        </button>)}
      </div>
      {(actions[direction].length > 0) && <div className="history-range">
        <span role="status">{!range ? localize('选择操作以预览范围', 'Select an action to preview')
          : range.direction === 'undo'
            ? formatLocalized('撤销以上 {count} 项操作', 'Undo top {count}', { count: range.count })
            : formatLocalized('重做以上 {count} 项操作', 'Redo top {count}', { count: range.count })}</span>
        {pendingRange && <>
          <button type="button" onClick={() => {
            setPendingRange(null)
            setPreview(null)
          }}>{localize('取消', 'Cancel')}</button>
          <button type="button" onClick={() => applyRange(pendingRange)}>{pendingRange.direction === 'undo'
            ? localize('确认撤销', 'Confirm undo') : localize('确认重做', 'Confirm redo')}</button>
        </>}
      </div>}
    </section>, document.body)}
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
      }} title={localize('提醒中心', 'Reminder center')} aria-label={localize('提醒中心', 'Reminder center')}
      aria-description={remindersMuted ? localize('勿扰模式已开启', 'Do Not Disturb is on') : undefined} aria-expanded={reminderOpen}>
      {remindersMuted ? <BellOff className="reminder-bell-icon" /> : <ReminderBellIcon />}
      {unreadCount > 0 && <span className="bottom-bar-reminder-count">
        {unreadCount > 99 ? '99+' : unreadCount}
      </span>}
    </button>
    <button type="button" className={`bottom-bar-sync-button ${syncState}`} disabled={syncState === 'syncing'}
      onClick={() => void syncCurrentWorkspace()}
      title={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`}
      aria-label={`${syncTitle} · ${formatShortcut(syncWorkspaceShortcut)}`} aria-live="polite">
      <CloudSyncIcon state={syncState} />
    </button>
    <button ref={globalFocusButtonRef} type="button" className={`bottom-bar-global-focus-button${focus || globalFocusOpen ? ' active' : ''}`}
      onClick={toggleFocusPopover} title={globalFocusTitle} aria-label={globalFocusTitle} aria-haspopup="dialog" aria-expanded={globalFocusOpen}>
      <CardActionIcon name="focus" />
      {count > 1 && <span className="focus-count">{count}</span>}
      {focus && !focus.untimed && !focus.running && <span className="focus-pause-label">{localize('已暂停', 'Paused')}</span>}
      {focus && !focus.untimed && (focus.targetType === 'global' || !focusIndicators.inAppFocusBannerEnabled) &&
        <span className="bottom-bar-global-focus-time">{focusTime}</span>}
    </button>
    {locationStatus}
    <button type="button" className={`bottom-bar-privacy-button${projectPrivacy.unlocked ? ' active' : ''}`}
      onClick={(event) => onOpenPrivacy(event.currentTarget.getBoundingClientRect())} title={projectPrivacy.unlocked ? localize('管理隐私空间', 'Manage private space') : localize('解锁隐私空间', 'Unlock private space')}
      aria-label={projectPrivacy.unlocked ? localize('管理隐私空间', 'Manage private space') : localize('解锁隐私空间', 'Unlock private space')}>
      <PrivacyLockIcon unlocked={projectPrivacy.unlocked} />
    </button>
    {open && createPortal(<section ref={popoverRef} className="visit-history-popover app-floating-menu app-floating-menu-portal"
      role="menu" aria-label={localize('最近访问', 'Recently visited')}>
      <strong>{localize('最近访问', 'Recently visited')}</strong>
      {entries.length === 0
        ? <span className="visit-history-empty">{localize('暂无访问记录', 'No visit history')}</span>
        : entries.map((entry) => <button type="button" role="menuitem" key={entry.key} aria-label={entry.label} title={entry.label.replaceAll(' > ', ' › ')} onClick={() => {
          onOpenEntry(entry.key)
          setOpen(false)
        }}>
          {entry.label.split(' > ').map((part, index) =>
            <span className="visit-history-crumb" key={index}>{part}</span>)}
        </button>)}
    </section>, document.body)}
    {globalFocusOpen && createPortal(<section ref={globalFocusPopoverRef}
      className="global-focus-duration-popover app-floating-menu app-floating-menu-portal"
      role="dialog" aria-label={focusPanelTitle}>
      <header><strong>{focusPanelTitle}{focus && ` · ${count}/${MAX_FOCUS_SESSIONS}`}</strong><kbd>{formatShortcut(globalFocusShortcut)}</kbd></header>
      {count >= MAX_FOCUS_SESSIONS && <small>{localize('推进列表已满，结束一项后可新增。', 'End a session to make room for a new one.')}</small>}
      {!focus && latest && projects.length > 0 && <select value="" aria-label={localize('分配最近一次快速推进', 'Assign latest quick focus')}
        onChange={event => { void assignLatest(event.target.value) }}>
        <option value="" disabled>{localize('分配最近一次快速推进', 'Assign latest quick focus')} · {formatLocalized('{n} 分钟', '{n} min', { n: formatFocusDecimal(latest.minutes) })}</option>
        {projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
      </select>}
      {quick ? <>
        <div className="focus-session-status" data-live={quick.running}>
          <span>{quick.running ? localize('快速推进中', 'Quick focus in progress') : localize('快速推进已暂停', 'Quick focus paused')}</span>
          <time role="timer">{_formatDuration(focusDisplayMs(quick, clock))}</time>
          {quick.elapsedMs == null && <progress className="focus-progress" aria-label={localize('推进进度', 'Focus progress')}
            max={Math.max(1, quick.durationMs)} value={Math.max(0, quick.durationMs - focusDisplayMs(quick, clock))} />}
        </div>
        <div className="focus-session-actions">
          <button type="button" onClick={() => {
            if (quick === focus) onToggleFocusRun()
            else { setGlobalFocusOpen(false); onStartGlobalFocus() }
          }}>{!quick.running && <Pause className="focus-resume-icon" />}{quick.running ? localize('暂停', 'Pause') : localize('继续', 'Resume')}</button>
          <button type="button" onClick={() => { setGlobalFocusOpen(false); onStopFocus(quick) }}>
            {localize('结束推进', 'End focus')}
          </button>
        </div>
      </> : count < MAX_FOCUS_SESSIONS && <>
        <div className="focus-session-actions focus-mode" role="group" aria-label={localize('计时方式', 'Timer mode')}>
          <button type="button" aria-pressed={!countUp} onClick={() => onCountUpChange(false)}>{localize('倒计时', 'Countdown')}</button>
          <button type="button" aria-pressed={countUp} onClick={() => onCountUpChange(true)}>{localize('正计时', 'Stopwatch')}</button>
        </div>
        {!countUp && <DurationPicker minutes={quickMinutes} setMinutes={setQuickMinutes}
          start={startQuick} presets={[20, 40, 60, 120]} />}
        <button type="button" className="focus-start-default" onClick={startQuick}
          disabled={!countUp && !validFocusMinutes(quickMinutes)}>
          <CardActionIcon name="focus" />
          {localize('开始快速推进', 'Start quick focus')}
        </button>
      </>}
      {items.some(item => item !== quick) && (
        <div className="focus-queue">
          {items.map((item, index) => {
            if (item === quick) return null
            const action = pausedActions[index - 1]
            const visible = item.cardId === visibleMarker
            const bannerLabel = visible ? localize('隐藏推进条', 'Hide focus banner') : localize('显示推进条', 'Show focus banner')
            const kind = item.targetType || 'card'
            const name = focusBannerTargetTitle(kind, action ? action.title : currentTitle)
            const time = focusDisplayMs(item, clock)
            const locate = !action ? onLocateCurrent : kind === 'card' ? () => onOpenReminderCard(item.cardId) : undefined
            return <div className="focus-session-row focus-queue-row" data-live={item.running || !!item.untimed} key={kind + ':' + item.cardId}>
              <FocusSessionSummary session={item} name={name} duration={_formatDuration(time)} current={!action}
                percent={bannerProgress(item, time)} onLocate={locate ? () => { setGlobalFocusOpen(false); locate() } : undefined} />
              {item.untimed && focusIndicators.inAppFocusBannerEnabled &&
                <button type="button" title={bannerLabel} aria-label={bannerLabel + ' ' + name}
                  onClick={() => { onMarkerChange(visible ? null : item.cardId); setGlobalFocusOpen(false) }}>
                  {visible ? localize('隐藏', 'Hide') : localize('显示', 'Show')}
                </button>}
              {!action && !item.untimed && (!item.running || !focusIndicators.inAppFocusBannerEnabled) &&
                <button type="button" onClick={() => onToggleFocusRun()}>
                  {!item.running && <Pause className="focus-resume-icon" />}{item.running ? localize('暂停', 'Pause') : localize('继续', 'Resume')}
                </button>}
              {(action || item.untimed || !focusIndicators.inAppFocusBannerEnabled) && <>
                {action && !item.untimed && <button type="button" aria-label={localize('继续', 'Resume') + ' ' + name}
                  onClick={() => { setGlobalFocusOpen(false); action.resume() }}><Pause className="focus-resume-icon" />{localize('继续', 'Resume')}</button>}
                <button type="button" aria-label={localize('结束', 'End') + ' ' + name}
                  onClick={() => { setGlobalFocusOpen(false); onStopFocus(item) }}>{localize('结束', 'End')}</button>
                <button type="button" className="focus-discard" aria-label={localize('放弃', 'Discard') + ' ' + name}
                  title={localize('放弃本次推进', 'Discard this session')}
                  onClick={() => { setGlobalFocusOpen(false); onStopFocus(item, true) }}>×</button>
              </>}
            </div>
          })}
        </div>
      )}
      <button type="button" className="focus-current-title" onClick={() => { setGlobalFocusOpen(false); openFocusHistory({}) }}>
        {localize('查看推进记录', 'View focus history')}
      </button>
      <FocusSettings {...{ directFocusSwitch, onDirectFocusSwitch, focusIndicators, onFocusIndicatorChange,
        focus: quick ?? null, countUp, globalFocusDurationMinutes, onFocusDurationChange }} />
    </section>, document.body)}
    {reminderOpen && createPortal(<section ref={reminderPopoverRef} className="reminder-center-popover app-floating-menu app-floating-menu-portal"
      aria-label={localize('提醒中心', 'Reminder center')}>
      <ReminderCenter onMuted={setRemindersMuted} key={String(projectPrivacy.unlocked) + historyRequest} onUnread={setUnreadCount}
        onLocate={(id) => { setReminderOpen(false); onOpenReminderCard(id) }} />
    </section>, document.body)}
    {focusOpen && createPortal(<section ref={focusPopoverRef} className={`project-focus-popover app-floating-menu app-floating-menu-portal${twoColumnProjects ? ' two-columns' : ''}`}
      role="menu" aria-label={localize('聚焦', 'Focus')}>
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

function PrivacyPopover({ timeout, onLock, mode: initialMode, anchor, privacyState, onStateChange, onClose }: {
  mode: 'setup' | 'unlock' | 'manage'
  anchor: DOMRect
  timeout: ReturnType<typeof usePrivacyTimeout>
  onLock: () => void
  privacyState: ProjectPrivacyState
  onStateChange: (state: ProjectPrivacyState) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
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
  const popoverRef = useFloatingMenu<HTMLElement>(passwordModal ? null : anchor, 'end', 'below')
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

  const approvePolicy = privacyState.pending && (!privacyState.configured || privacyState.unlocked)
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
        const result = await window.api.unlockProjectPrivacy(password, approvePolicy)
        await onStateChange(result)
        if (result.pending) { setPassword(''); return }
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
      role="dialog" aria-modal={passwordModal}
      aria-labelledby={mode === 'manage' ? undefined : 'privacy-dialog-title'} aria-label={mode === 'manage' ? localize('隐私空间', 'Private space') : undefined}
      onPointerDown={(event) => event.stopPropagation()}>
      {mode !== 'manage' && <header><h2 id="privacy-dialog-title">{mode === 'setup' ? localize('设置隐私空间', 'Set up private space')
          : mode === 'unlock' ? approvePolicy ? localize('输入同步后的密码并应用隐私设置', 'Enter the synced password to apply privacy settings') : localize('解锁隐私空间', 'Unlock private space')
            : mode === 'recover' ? localize('通过安全问题重置密码', 'Reset password with security questions')
              : mode === 'security-questions' ? localize('设置安全问题', 'Set security questions')
                : mode === 'change-password' ? localize('更改隐私密码', 'Change privacy password')
              : localize('隐私空间', 'Private space')}</h2>
        <button type="button" className="icon-button privacy-dialog-close" onClick={onClose} aria-label={localize('关闭', 'Close')}>×</button>
      </header>}
      <div className="modal-body privacy-dialog-body">{mode === 'manage' ? <>
        <div className="privacy-management-menu" role="menu">
          <button type="button" role="menuitem" className="board-menu-action" onClick={onLock}>{localize('锁定', 'Lock')}</button>
          <button type="button" role="menuitem" className="board-menu-action" onClick={() => { setMode('security-questions'); setCurrentPassword(''); setAnswerOne(''); setAnswerTwo(''); setError('') }}>{localize('更改安全问题', 'Change security questions')}</button>
          <button type="button" role="menuitem" className="board-menu-action" onClick={() => { setMode('change-password'); setPassword(''); setCurrentPassword(''); setConfirmation(''); setError('') }}>{localize('更改密码', 'Change password')}</button>
          <label className="board-menu-action" style={{ justifyContent: 'space-between' }}>
            {localize('无操作后自动锁定', 'Auto-lock after inactivity')}
            <select value={timeout.minutes} onChange={(event) => timeout.changeMinutes(Number(event.target.value))}>
              {idleOptions.map(value => <option key={value} value={value}>
                {value ? localize(`${value} 分钟`, value === 1 ? '1 minute' : `${value} minutes`) : localize('永不', 'Never')}
              </option>)}
            </select>
          </label>
        </div>
      </> : <>
        {mode === 'setup' && <>
          <p>{localize('隐私空间只在应用内隐藏项目，不加密文件。密码和安全问题答案不保存原文。', 'Private space hides projects without encrypting files. Plaintext passwords and security answers are never stored.')}</p>
          <div className="privacy-risk-notice" role="alert">
            <strong>{localize('忘记密码可能导致无法解锁', 'A forgotten password may prevent unlocking')}</strong>
            <span>{localize('忘记密码后，需要同时正确回答两个安全问题才能重置密码。请设置你能长期记住、他人不易猜到的答案。', 'If you forget the password, both security questions must be answered correctly to reset it. Choose answers you can remember but others cannot easily guess.')}</span>
          </div>
        </>}
        {mode !== 'unlock' && <p>{localize(
          '这些设置只属于当前工作空间。启用同步后，题目编号和加盐校验值随空间同步，解锁状态仅在本机生效。',
          'These settings belong to this workspace. Sync shares question IDs and salted verifiers. Unlocking applies only on this device.'
        )}</p>}
        {mode !== 'unlock' && <p><strong>{localize(
          '忘记密码且无法正确回答两道安全问题，可能永久无法解锁。开发者不提供人工找回或代为解锁。请妥善保管密码与答案。',
          'If you forget your password and cannot answer both questions, you may permanently lose access. The developer cannot recover your credentials or unlock private space for you. Keep your password and answers safe.'
        )}</strong></p>}
        {mode === 'security-questions' && <p>{privacyState.needsSecurityQuestions
          ? localize('现有隐私空间需要升级：请验证当前密码并设置两个安全问题。', 'Upgrade the existing private space by verifying your password and setting two security questions.')
          : localize('更改安全问题需要验证当前密码。保存后，原来的问题和答案立即失效。', 'Verify the current password to change security questions. Previous questions and answers become invalid immediately.')}</p>}
        {mode === 'change-password' && <input type="password" value={currentPassword} autoFocus placeholder={localize('当前密码', 'Current password')} onChange={(event) => setCurrentPassword(event.target.value)} />}
        {mode === 'security-questions' && <input type="password" value={currentPassword} autoFocus placeholder={localize('当前密码', 'Current password')} onChange={(event) => setCurrentPassword(event.target.value)} />}
        {(mode === 'setup' || mode === 'recover' || mode === 'security-questions') && <div className="privacy-security-questions">
          <label><span>{localize('安全问题 1', 'Security question 1')}</span><select disabled={mode === 'recover'} value={questionOne} onChange={(event) => setQuestionOne(event.target.value as ProjectPrivacySecurityQuestionId)}>{PROJECT_PRIVACY_SECURITY_QUESTION_IDS.map((id) => <option key={id} value={id}>{questionLabel(id)}</option>)}</select></label>
          <input type="password" autoComplete="off" value={answerOne} placeholder={localize('答案 1', 'Answer 1')} onChange={(event) => setAnswerOne(event.target.value)} />
          <label><span>{localize('安全问题 2', 'Security question 2')}</span><select disabled={mode === 'recover'} value={questionTwo} onChange={(event) => setQuestionTwo(event.target.value as ProjectPrivacySecurityQuestionId)}>{PROJECT_PRIVACY_SECURITY_QUESTION_IDS.map((id) => <option key={id} value={id}>{questionLabel(id)}</option>)}</select></label>
          <input type="password" autoComplete="off" value={answerTwo} placeholder={localize('答案 2', 'Answer 2')} onChange={(event) => setAnswerTwo(event.target.value)} />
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
