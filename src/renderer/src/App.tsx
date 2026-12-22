import { nextFrame, type HistoryFrame } from './domain/historyFrames'
import { activateLanguage, formatLocalized, localize, localizeGeneratedName } from './contexts/LanguageContext'
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cardExecutionPresentation, cardFilterStatus, cardStartBlockersFromExecutionContext, dateTimeInputValue, defaultRepeatStartValue } from './domain/cardLifecycle'
import { resolveProjectContentId } from './domain/projectNavigation'
import { resolveProjectFilter } from './domain/projectFilter'
import { useBoardAppOperations } from './operations/boardAppOperations'
import type { ActiveWorkspaceCounts, BoardCardPageCursor, BoardCardPageQuery, BoardShell, CardExecutionContext, DataManagementLocateTarget, DataManagementRecord, FocusStatisticsSummary, GlobalCardPage, GlobalCardPageCursor, GlobalFocusStatistics, HabitStatisticsSummary, ProjectPrivacyState, ProjectStatusCardQuery, SearchResultType, TaskStatisticsSummary, VisitHistoryDestination } from '../../shared/types'
import { executionContextBatches, replaceExecutionContexts } from '../../shared/utils/executionContexts'
import { isCardStatusPlacementReusable, type CardStatusPlacement } from '../../shared/utils/executionPresentation'
import { DEFAULT_FILTER, DEFAULT_PAGE_FILTER_SETTINGS, DEFAULT_THEME_PALETTE, DEFAULT_SHORTCUTS, INBOX_BOARD_ID, COLORS, NOTES_VIEW_ID, REPEAT_CHILD_DEFAULT_FILTER, STATUS_VIEW_ID, STATUS_VIEW_STATUSES, PRO_PRODUCT_ID, isProjectInboxBoardId, projectInboxBoardId } from '../../shared/constants'
import { nextRepeatOccurrence, uid } from '../../shared/utils'
import { childPageStatuses, isCardVisible } from '../../shared/utils/cardModel'
import { boardCardPageQueryKey } from '../../shared/utils/cardPageQuery'
import { focusBannerTargetTitle, formatFocusBannerHeading } from '../../shared/utils/focusBanner'
import { useAppBootstrap } from './hooks/useAppBootstrap'
import { useAutosave } from './hooks/useAutosave'
import { useBoardsViewport } from './hooks/useBoardsViewport'
import { PageRequests } from './domain/pageRequests'
import { affectsAggregates } from './domain/aggregateInvalidation'
import { useWorkspaceIndexes } from './hooks/useWorkspaceIndexes'
import { useFocusTimer } from './hooks/useFocusTimer'
import { useHoverTooltip, type HoverTooltip } from './hooks/useHoverTooltip'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { ShortcutSettingsProvider } from './contexts/ShortcutSettingsContext'
import { useRepeatExpander } from './hooks/useRepeatExpander'
import { useUndoRedo } from './hooks/useUndoRedo'
import { CardEditorPopover } from './features/boards/CardEditorPopover'
import { CardInfoModal } from './features/boards/CardInfoModal'
import { NoteCardEditModal } from './features/notes/NoteCardEditModal'
import { NoteVersionPanel } from './features/notes/NoteVersionPanel'
import { requestBlockReveal, type ReferenceNavigationTarget } from './features/notes/referenceNavigation'
import { BatchAddCardsModal, type BatchCardInput } from './features/boards/BatchAddCardsModal'
import { BoardEditorModal } from './features/boards/BoardEditorModal'
import { ProjectManagerModal } from './features/projects/ProjectManagerModal'
import { ProjectRenameModal } from './features/projects/ProjectRenameModal'
import { ThemeEditorModal } from './features/themes/ThemeEditorModal'
import { BoardLayoutTuner, DEFAULT_BOARD_LAYOUT_TUNING, type BoardLayoutTuning } from './features/settings/BoardLayoutTuner'
import { BoardsView } from './features/boards/BoardsView'
import { HistoryNotice, HoverTooltipPortal } from './layouts/GlobalOverlays'
import { OverflowIcon } from './components/icons/AppIcons'
import { CalendarAddCardModal } from './features/overdue/CalendarAddCardModal'
import { type AppView } from './layouts/AppSidebar'
import { AppLayout, type AppLayoutSurfaceBrightness } from './layouts/AppLayout'
import { ScheduleSettingsProvider } from './contexts/ScheduleSettingsContext'
import { LanguageProvider } from './contexts/LanguageContext'
import type { BoardParentDisplay } from './features/boards/cardDisplayUtils'
import { mergeRepeatedCards } from './features/boards/cardDisplayUtils'
import { AppDialogPopoverHost, showAppAlert, showAppConfirm } from './components/feedback/AppDialogPopover'
import { boardListDescription, cardCountDescription } from './domain/deletionImpact'
import { createControlPalette } from './domain/controlPalette'
import { CardStatusFeedbackProvider } from './contexts/CardStatusFeedbackContext'
import { AssignmentDestinationProvider } from './contexts/AssignmentDestinationContext'
import { captureWorkspaceGuard, workspaceRepository } from './platform/electronWorkspaceRepository'
import type { SettingsLocation, SettingsTab } from './features/settings/SettingsPage'

const SearchDialog = lazy(() => import('./features/search/SearchDialog').then((module) => ({ default: module.SearchDialog })))
const NotesView = lazy(() => import('./features/notes/NotesView').then((module) => ({ default: module.NotesView })))
const InboxView = lazy(() => import('./features/inbox/InboxView'))
const ImportantView = lazy(() => import('./features/important/ImportantView'))
const NowView = lazy(() => import('./features/now/NowView'))
const ScheduleView = lazy(() => import('./features/overdue/ScheduleView'))
const HabitsPage = lazy(() => import('./pages/HabitsPage'))
const TagsView = lazy(() => import('./features/tags/TagsView'))
const SettingsView = lazy(() => import('./layouts/SettingsAndStats'))
const StatisticsView = lazy(() => import('./layouts/SettingsAndStats').then((module) => ({ default: module.StatisticsView })))

function App(): React.JSX.Element {
  const [frame, setFrame] = useState<HistoryFrame>({ state: null })
  const state = frame.state
  const setState = useCallback<React.Dispatch<React.SetStateAction<BoardState | null>>>((update) => {
    const dispatch = {}
    setFrame(parent => nextFrame(parent, typeof update === 'function' ? update(parent.state) : update, dispatch))
  }, [])
  const stateRef = useRef<BoardState | null>(null)
  stateRef.current = state
  // Bumped on every bootstrap effect mount so the in-flight workspace load can
  // detect when it has been superseded by a newer mount. StrictMode/dev
  // double-invocation previously caused the older in-flight load to either
  // drop the newer result or be dropped by the newer effect's cancelled flag,
  // leaving state stuck at null and the renderer on the loading screen.
  const loadGenerationRef = useRef(0)
  const [purchaseStatus, setPurchaseStatus] = useState<PurchaseStatus>({
    productId: PRO_PRODUCT_ID, isPro: false, available: false, canMakePayments: false,
    state: 'free', localizedTitle: null, formattedPrice: null, error: null
  })
  const [projectPrivacy, setProjectPrivacy] = useState<ProjectPrivacyState | null>(null)
  useEffect(() => {
    let active = true
    void window.api.getProjectPrivacyState().then((value) => { if (active) setProjectPrivacy(value) })
      .catch((error) => { console.error('加载隐私项目状态失败', error); if (active) setProjectPrivacy({ configured: false, unlocked: false, privateProjectIds: [], securityQuestionIds: [], needsSecurityQuestions: false }) })
    return () => { active = false }
  }, [state?.projects])
  const [view, setView] = useState<AppView>('boards')
  const [nowViewMounted, setNowViewMounted] = useState(false)
  useEffect(() => { if (view === 'now') setNowViewMounted(true) }, [view])
  const [visitHistory, setVisitHistory] = useState<VisitHistoryDestination[]>([])
  useEffect(() => setVisitHistory(state?.visitHistory || []), [state?.visitHistory])
  const [pendingCalendarRange, setPendingCalendarRange] = useState<{ startAt: string; dueAt: string } | null>(null)
  const [editingCard, setEditingCard] = useState<BoardCard | null>(null)
  const [editingCardAnchor, setEditingCardAnchor] = useState<DOMRect | null>(null)
  const [infoCardId, setInfoCardId] = useState<string | null>(null)
  const [versionHistoryNoteId, setVersionHistoryNoteId] = useState<string | null>(null)
  const [infoCardContext, setInfoCardContext] = useState<CardExecutionContext | null>(null)
  const [editingCardExecutionContext, setEditingCardExecutionContext] = useState<CardExecutionContext | null>(null)
  const [editingBoard, setEditingBoard] = useState<{ id: string | null; title: string } | null>(null)
  const [batchAddTarget, setBatchAddTarget] = useState<{ boardId: string; parentId: string | null; name: string; kind?: BoardCard['kind'] } | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchSessionRef = useRef({ query: '', resultScrollTop: 0 })
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)
  const [locatedSearchResult, setLocatedSearchResult] = useState<{ type: SearchResultType; id: string; returnable?: boolean } | null>(null)
  const locatedSearchResultRef = useRef(locatedSearchResult)
  locatedSearchResultRef.current = locatedSearchResult
  const [dataManagementLocateTarget, setDataManagementLocateTarget] = useState<DataManagementLocateTarget | null>(null)
  const [projectManagerOpen, setProjectManagerOpen] = useState(false)
  const [themeEditor, setThemeEditor] = useState<{ themeId: string | null; previousActiveThemeId: string; previousDraft: ThemePalette } | null>(null)
  const [boardLayoutTunerOpen, setBoardLayoutTunerOpen] = useState(false)
  const [boardLayoutTuning, setBoardLayoutTuning] = useState<BoardLayoutTuning>(DEFAULT_BOARD_LAYOUT_TUNING)
  const [requestedProjectRenameId, setRequestedProjectRenameId] = useState<string | null>(null)
  const [pendingBoardProjectId, setPendingBoardProjectId] = useState<string | null>(null)
  const [completedProjectRenameId, setCompletedProjectRenameId] = useState<string | null>(null)
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [activeViewIds, setActiveViewIds] = useState<Record<string, string | null>>({})
  const locationReturnTargetRef = useRef<{
    view: AppView
    activeProjectId: string | null
    activeViewIds: Record<string, string | null>
    storedActiveViewIds: Record<string, string | null>
    selectedTagId: string | null
    searchOpen: boolean
  } | null>(null)
  const dataManagementReturnTargetRef = useRef<{
    view: AppView
    activeProjectId: string | null
    activeViewIds: Record<string, string | null>
    storedActiveViewIds: Record<string, string | null>
    selectedTagId: string | null
    searchOpen: boolean
  } | null>(null)
  const [selectedTagIdOverride, setSelectedTagIdOverride] = useState<string | null | undefined>(undefined)
  const selectedTagIdRef = useRef<string | null>(null)
  const [filterBoardId, setFilterBoardId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [, setBoardDisplaySelections] = useState<Record<string, BoardParentDisplay>>({})
  const [dragCardId, setDragCardId] = useState<string | null>(null)
  const [dragCardTargetId, setDragCardTargetId] = useState<string | null>(null)
  const [dragCardTargetBoardId, setDragCardTargetBoardId] = useState<string | null>(null)
  const [dragBoardId, setDragBoardId] = useState<string | null>(null)
  const [dragBoardTargetId, setDragBoardTargetId] = useState<string | null>(null)
  const dragBoardIdRef = useRef<string | null>(null)
  const dragBoardTargetIdRef = useRef<string | null>(null)
  const pageFocusTargetsRef = useRef<BoardState['pageFilterSettings']['pageFocusTargets']>({})
  const pageFocusTargetsSourceRef = useRef<BoardState['pageFilterSettings']['pageFocusTargets'] | null>(null)
  const selectedPageElementsRef = useRef<HTMLElement[]>([])
  const visiblePageCardElementsRef = useRef<HTMLElement[] | null>(null)
  const pageFilterSettingsRef = useRef<BoardState['pageFilterSettings']>(DEFAULT_PAGE_FILTER_SETTINGS)
  const scheduleTabRef = useRef<BoardState['pageFilterSettings']['scheduleTab']>(DEFAULT_PAGE_FILTER_SETTINGS.scheduleTab)
  const pageFilterSettingsHydratedRef = useRef(false)
  const settingsLocationHydratedRef = useRef(false)
  const collapsedCardsHydratedRef = useRef(false)
  const persistedCollapsedCardsKeyRef = useRef('')
  const [, setPageFocusRenderVersion] = useState(0)
  const [inlineEditingCardId, setInlineEditingCardId] = useState<string | null>(null)
  const [inlineEditingCardField, setInlineEditingCardField] = useState<'title' | 'content'>('title')
  const [inlineEditingBoardId, setInlineEditingBoardId] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const [focusStatistics, setFocusStatistics] = useState<FocusStatisticsSummary | null>(null)
  const [globalFocusStatistics, setGlobalFocusStatistics] = useState<GlobalFocusStatistics>({ totalMinutes: 0, totalPomodoros: 0 })
  const [taskStatistics, setTaskStatistics] = useState<TaskStatisticsSummary | null>(null)
  const [habitStatistics, setHabitStatistics] = useState<HabitStatisticsSummary | null>(null)
  const [workspaceSummary, setWorkspaceSummary] = useState<ActiveWorkspaceCounts | null>(null)
  const [workspaceSummaryError, setWorkspaceSummaryError] = useState(false)
  const [systemInboxStatistics, setSystemInboxStatistics] = useState<import('../../shared/types').BoardStatistics | null>(null)
  const [activeProjectBoardStatistics, setActiveProjectBoardStatistics] = useState<Record<string, import('../../shared/types').BoardStatistics> | null>(null)
  const [workspaceSummaryVersion, setWorkspaceSummaryVersion] = useState(0)
  const [statisticsVersion, setStatisticsVersion] = useState(0)
  const [inboxStatisticsVersion, setInboxStatisticsVersion] = useState(0)
  const [projectStatisticsVersion, setProjectStatisticsVersion] = useState(0)
  const workspaceSummaryRequestGenerationRef = useRef(0)
  const [scheduleActiveTab, setScheduleActiveTabState] = useState<BoardState['pageFilterSettings']['scheduleTab']>(DEFAULT_PAGE_FILTER_SETTINGS.scheduleTab)
  const [scheduleAnchorDate, setScheduleAnchorDate] = useState(() => dateTimeInputValue(new Date()).slice(0, 10))
  const [calendarHistoryDate, setCalendarHistoryDate] = useState(() => dateTimeInputValue(new Date()).slice(0, 10))
  const [calendarCursorRequest, setCalendarCursorRequest] = useState<{ date: string; requestId: number } | undefined>(undefined)
  const [settingsLocation, setSettingsLocation] = useState<SettingsLocation>({ tab: 'data', dataTab: 'archived' })
  const [databaseStatusCards, setDatabaseStatusCards] = useState<BoardCard[]>([])
  const [databaseStatusCursor, setDatabaseStatusCursor] = useState<GlobalCardPageCursor | null>(null)
  const [databaseStatusCounts, setDatabaseStatusCounts] = useState<Record<'waiting' | 'staged' | 'in_progress' | 'done' | 'abandoned', number>>({
    waiting: 0, staged: 0, in_progress: 0, done: 0, abandoned: 0
  })
  const [, setDatabaseStatusLoading] = useState(false)
  const statusQueryGenerationRef = useRef(0)
  const statusLoadingRef = useRef(false)
  const statusCursorRef = useRef<GlobalCardPageCursor | null>(null)
  const statusLoadMoreRef = useRef<(() => void) | null>(null)
  const statusCountRefreshRef = useRef<(() => void) | null>(null)
  const statusCountRefreshTimerRef = useRef<number | null>(null)
  const statusQueryScopeRef = useRef<string | null>(null)
  const [databaseTagViewCards, setDatabaseTagViewCards] = useState<BoardCard[]>([])
  const [databaseTagViewCursor, setDatabaseTagViewCursor] = useState<GlobalCardPageCursor | null>(null)
  const tagViewQueryGenerationRef = useRef(0)
  const tagViewLoadingRef = useRef(false)
  const tagViewCursorRef = useRef<GlobalCardPageCursor | null>(null)
  const tagViewLoadMoreRef = useRef<(() => void) | null>(null)
  const statusPlacementRef = useRef(new Map<string, CardStatusPlacement>())
  const globalInteractionIds = useMemo(() => new Set<string>(), [])
  const [exactExecutionContextsById, setExactExecutionContextsById] = useState<Record<string, CardExecutionContext>>({})
  const exactExecutionContextsRef = useRef<Record<string, CardExecutionContext>>({})
  exactExecutionContextsRef.current = exactExecutionContextsById
  const loadingExecutionContextIdsRef = useRef(new Set<string>())
  const calendarDataVersion = 0
  const [statusFeedback, setStatusFeedback] = useState<Record<string, keyof BoardFilter>>({})
  const statusFeedbackTimersRef = useRef(new Map<string, number>())
  const blockerNow = Math.floor(now / 60_000) * 60_000
  const databaseQueryNow = dateTimeInputValue(new Date(blockerNow))
  const [storageSwitching, setStorageSwitching] = useState(false)
  const [hasMoreBoardsRight, setHasMoreBoardsRight] = useState(false)
  const [hasMoreBoardsBelow, setHasMoreBoardsBelow] = useState(false)
  const boardsViewportRef = useRef<HTMLDivElement | null>(null)
  const flushPendingSaveRef = useRef<(() => void) | null>(null)
  // Kanban shells stay resident once their project has been visited. Cards
  // inside each shell remain independently paged from SQLite.
  const boardProjectRef = useRef(new Map<string, string>())
  const boardRequests = useRef(new PageRequests())
  const boardPageCommitSequenceRef = useRef(0)
  const pendingBoardPageSettlementsRef = useRef(new Map<string, { version: number; finish: () => void; onSettled?: () => void }>())
  const [boardPageCommitVersion, setBoardPageCommitVersion] = useState(0)
  const [projectShellRetryVersion, setProjectShellRetryVersion] = useState(0)
  const [projectShellErrorId, setProjectShellErrorId] = useState<string | null>(null)
  const readyProjectIdRef = useRef<string | null>(null)
  const childRequestTokens = useRef(new Map<string, symbol>())
  const loadingChildPagesRef = useRef(new Set<string>())
  const childPageCommitSequenceRef = useRef(0)
  const pendingChildPageSettlementsRef = useRef(new Map<string, {
    version: number
    firstPage: boolean
    hasMore: boolean
    onFirstPage?: () => void
    onSettled?: (hasMore?: boolean) => void
  }>())
  const [childPageCommitVersion, setChildPageCommitVersion] = useState(0)
  const childPageCursorsRef = useRef(new Map<string, BoardCardPageCursor | null>())
  const childPageQueryKeysRef = useRef(new Map<string, string>())
  const cardPageQueryRef = useRef<(boardId: string, parentId?: string) => BoardCardPageQuery | undefined>(() => undefined)
  const globalInjectedCardIdsRef = useRef(new Set<string>())
  const globalInjectedBoardIdsRef = useRef(new Set<string>())
  const globallyPromotedCardIdsRef = useRef(new Set<string>())
  const globallyPromotedBoardIdsRef = useRef(new Set<string>())
  const shortcutNoticeTimerRef = useRef<number | null>(null)
  const refreshAffectedExecutionContexts = useCallback((changedCardIds: Set<string>, changedBoardIds = new Set<string>()): void => {
    if (!changedCardIds.size && !changedBoardIds.size) return
    const affectedIds = Object.entries(exactExecutionContextsRef.current).flatMap(([targetId, context]) => {
      if (changedBoardIds.has(context.board.id)
        || changedCardIds.has(targetId)
        || context.board.cards.some((card) => changedCardIds.has(card.id))
        || context.unfinishedDependencies.some((card) => changedCardIds.has(card.id))) {
        return loadingExecutionContextIdsRef.current.has(targetId) ? [] : [targetId]
      }
      return []
    })
    if (!affectedIds.length) return
    const affected = new Set(affectedIds)
    for (const cardId of affected) loadingExecutionContextIdsRef.current.add(cardId)
    const chunks = executionContextBatches(affectedIds)
    // Keep the previous facts on screen until their replacements arrive. The
    // in-flight id set synchronously coalesces the paired IPC mutation event.
    void Promise.all(chunks.map((chunk) => workspaceRepository.loadCardExecutionContexts(chunk))).then((parts) => {
      const contexts = Object.assign({}, ...parts) as Record<string, CardExecutionContext>
      // Keep the previous visual column stable while SQLite is reading. Only
      // invalidate placement when the replacement facts are ready, avoiding a
      // transient jump through “In progress” during parent edits.
      for (const cardId of affected) statusPlacementRef.current.delete(cardId)
      // A card that no longer has any exact blocker candidates is deliberately
      // omitted by the narrow SQLite batch read. Remove its previous context
      // before merging so a resolved blocker cannot remain cached forever.
      const merged = replaceExecutionContexts(exactExecutionContextsRef.current, affected, contexts)
      exactExecutionContextsRef.current = merged
      setExactExecutionContextsById(merged)
    }).catch((error) => console.error('刷新卡片执行上下文失败', error)).finally(() => {
      for (const cardId of affected) loadingExecutionContextIdsRef.current.delete(cardId)
    })
  }, [])
  const childDisplaySelections = state?.pageFilterSettings.childDisplaySettings || DEFAULT_PAGE_FILTER_SETTINGS.childDisplaySettings
  const setChildDisplaySelections = useCallback<React.Dispatch<React.SetStateAction<Record<string, ChildDisplay>>>>((value) => {
    const current = stateRef.current
    if (!current) return
    const selections = typeof value === 'function'
      ? value(current.pageFilterSettings.childDisplaySettings)
      : value
    if (selections === current.pageFilterSettings.childDisplaySettings) return
    void workspaceRepository.patchPageFilterSettings({ childDisplaySettings: selections }).then(() => {
      setState((latest) => latest ? {
        ...latest,
        pageFilterSettings: { ...latest.pageFilterSettings, childDisplaySettings: selections },
        incrementalPersistenceVersion: (latest.incrementalPersistenceVersion || 0) + 1
      } : latest)
    }).catch((error) => console.error('保存子卡片筛选失败', error))
  }, [])

  const hoverTooltip: HoverTooltip | null = useHoverTooltip()
  const {
    undo: undoLastOperation,
    redo: redoLastOperation,
    clearHistory: clearOperationHistory,
    historyNotice,
    showNotice,
    showCardCompletionNotice,
    showImportantNotice,
    importantNotice,
    markSnapshotIgnoredNext
  } = useUndoRedo({ frame, setState, setBoardDisplaySelections, uid })

  const residentOwnersRef = useRef<{ boards: Board[]; owners: ReadonlyMap<string, string> } | null>(null)
  useAppBootstrap({
    state, view, setState, setView, residentOwnersRef,
    setBoardDisplaySelections:
      setBoardDisplaySelections as unknown as React.Dispatch<React.SetStateAction<Record<string, unknown>>>,
    setActiveProjectId, activeProjectId,
    loadGenerationRef
  })
  useEffect(() => {
    void window.api.getPurchaseStatus().then(setPurchaseStatus).catch(() => undefined)
    return window.api.onPurchaseStatusChanged(setPurchaseStatus)
  }, [])
  useAutosave(state, storageSwitching, flushPendingSaveRef)
  const loadNextBoardCardPage = useCallback((boardId: string, onSettled?: () => void): void => {
    const current = stateRef.current
    const query = cardPageQueryRef.current(boardId)
    // A serial kanban changes the derived waiting placement used by the
    // database query, even if the user has not changed any filter checkbox.
    // Its cursor cannot be reused after an execution-mode switch.
    const executionMode = current?.boards.find((board) => board.id === boardId)?.executionMode
    const queryKey = boardCardPageQueryKey(query, executionMode)
    const queryChanged = !boardRequests.current.matches(boardId, queryKey)
    const needsFirstPage = Boolean(current?.deferredBoardIds?.includes(boardId))
    const cursor = queryChanged ? null : current?.boardPageCursors?.[boardId] || null
    if (!current || (!needsFirstPage && !cursor && !queryChanged)) {
      onSettled?.()
      return
    }
    const request = boardRequests.current.start(boardId, queryKey)
    if (!request) { onSettled?.(); return }
    const active = captureWorkspaceGuard()
    const valid = () => active() && request.valid()
    void workspaceRepository.loadBoardCardPage(boardId, cursor, 12, query).then((page) => {
      if (!valid()) { if (active()) onSettled?.(); return }
      // Publish the bounded card page immediately. Execution classification is
      // supplementary state and may involve recursive SQLite checks; waiting
      // for every check here left the whole kanban as an empty shell whenever
      // one check was slow. Unclassified rows already render with disabled,
      // fixed-height execution controls until the contexts arrive.
      const commitVersion = boardPageCommitSequenceRef.current + 1
      boardPageCommitSequenceRef.current = commitVersion
      pendingBoardPageSettlementsRef.current.set(boardId, { version: commitVersion, finish: request.finish, onSettled })
      startTransition(() => {
        setState((latest) => {
          if (!latest || !valid()) return latest
          const boardPageCursors = { ...(latest.boardPageCursors || {}), [boardId]: page.nextCursor }
          return {
          ...latest,
          boards: latest.boards.map((board) => {
            if (board.id !== boardId) return board
            const existingIndexes = new Map(board.cards.map((card, index) => [card.id, index]))
            const added = page.cards.filter((card) => !existingIndexes.has(card.id))
            let cards = board.cards
            for (const incoming of page.cards) {
              const index = existingIndexes.get(incoming.id)
              if (index === undefined) continue
              const existing = cards[index]
              const newer = (incoming.recordVersion || 0) > (existing.recordVersion || 0)
              const childCountChanged = incoming.directChildCount !== undefined
                && incoming.directChildCount !== existing.directChildCount
              if (!newer && !childCountChanged) continue
              if (cards === board.cards) cards = [...board.cards]
              cards[index] = newer ? incoming : { ...existing, directChildCount: incoming.directChildCount }
            }
            if (added.length) cards = [...cards, ...added]
            if (cards === board.cards) return board
            return { ...board, cards }
          }),
          deferredBoardIds: (latest.deferredBoardIds || []).filter((id) => id !== boardId),
          pagedBoardIds: page.nextCursor
            ? [...new Set([...(latest.pagedBoardIds || []), boardId])]
            : (latest.pagedBoardIds || []).filter((id) => id !== boardId),
          boardPageCursors,
          deferredHydrationVersion: (latest.deferredHydrationVersion || 0) + 1
          }
        })
        setBoardPageCommitVersion((currentVersion) => Math.max(currentVersion, commitVersion))
      })

      const executionIds = page.cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
      void Promise.all(executionContextBatches(executionIds)
        .map((ids) => workspaceRepository.loadCardExecutionContexts(ids)))
        .then((parts) => Object.assign({}, ...parts) as Record<string, CardExecutionContext>)
        .then((contexts) => {
          if (executionIds.length && valid()) {
            setExactExecutionContextsById((current) => valid() ? replaceExecutionContexts(current, executionIds, contexts) : current)
          }
        })
        .catch((error) => console.error('加载看板分页执行上下文失败', error))
    }).catch((error) => {
      if (!active()) return
      request.finish()
      onSettled?.()
      console.error('加载下一页卡片失败', error)
    })
  }, [])
  useEffect(() => {
    for (const [boardId, pending] of pendingBoardPageSettlementsRef.current) {
      if (pending.version > boardPageCommitVersion) continue
      pendingBoardPageSettlementsRef.current.delete(boardId)
      pending.finish()
      pending.onSettled?.()
    }
  }, [boardPageCommitVersion])
  const loadMoreCardsForBoard = useCallback((boardId: string, onSettled?: () => void): void => {
    if (boardId.startsWith(`${STATUS_VIEW_ID}:`)) {
      statusLoadMoreRef.current?.()
      return
    }
    if (boardId.startsWith('__tag_view__:')) {
      tagViewLoadMoreRef.current?.()
      return
    }
    loadNextBoardCardPage(boardId, onSettled)
  }, [loadNextBoardCardPage])
  const ensureProjectBoardShells = useCallback((projectId: string): void => {
    const active = captureWorkspaceGuard()
    void workspaceRepository.loadProjectBoardShells(projectId).then((shells) => {
      if (!active()) return
      for (const shell of shells) boardProjectRef.current.set(shell.id, projectId)
      startTransition(() => setState((current) => {
        if (!current || !active()) return current
        const existingIds = new Set(current.boards.map((board) => board.id))
        const newBoards = shells.filter((shell) => !existingIds.has(shell.id))
          .map(({ rootCardCount: _rootCardCount, cardCount: _cardCount, ...metadata }) => ({ ...metadata, cards: [] }))
        const nonEmptyShellIds = shells.filter((shell) => shell.cardCount > 0 && !existingIds.has(shell.id)).map((shell) => shell.id)
        const boardCardCounts = { ...(current.boardCardCounts || {}) }
        for (const shell of shells) boardCardCounts[shell.id] = shell.cardCount
        return {
          ...current,
          boards: newBoards.length ? [...current.boards, ...newBoards] : current.boards,
          backgroundProjectIds: (current.backgroundProjectIds || []).filter((id) => id !== projectId),
          deferredBoardIds: [...new Set([...(current.deferredBoardIds || []), ...nonEmptyShellIds])],
          pagedBoardIds: [...new Set([...(current.pagedBoardIds || []), ...nonEmptyShellIds])],
          boardCardCounts,
          deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
        }
      }))
    }).catch((error) => console.error('加载目标项目看板失败', error))
  }, [])
  const loadCardChildren = useCallback((parentId: string, onFirstPage?: () => void,
    onSettled?: (hasMore?: boolean) => void): void => {
    // The active request owns the shared renderer loading state. Calling a
    // duplicate request's settled callback here would clear that state while
    // the original request is still in flight, making the child sentinel
    // alternate between idle and loading.
    if (loadingChildPagesRef.current.has(parentId)) return
    const query = cardPageQueryRef.current('', parentId)
    const queryKey = JSON.stringify(query ? { statuses: query.statuses, cardTypes: query.cardTypes } : null)
    if (childPageQueryKeysRef.current.get(parentId) !== queryKey) {
      childPageCursorsRef.current.delete(parentId)
      childPageQueryKeysRef.current.set(parentId, queryKey)
    }
    // A null cursor only means the previous snapshot was exhausted. Status
    // view may subsequently discover a newer persisted child count, so allow
    // an explicit expansion there to refresh the first page.
    if (childPageCursorsRef.current.has(parentId) && childPageCursorsRef.current.get(parentId) === null) {
      if (statusQueryScopeRef.current) childPageCursorsRef.current.delete(parentId)
      else { onSettled?.(false); return }
    }
    const active = captureWorkspaceGuard()
    const token = Symbol()
    childRequestTokens.current.set(parentId, token)
    const valid = () => active() && childRequestTokens.current.get(parentId) === token
    loadingChildPagesRef.current.add(parentId)
    const firstPage = !childPageCursorsRef.current.has(parentId)
    const cursor = childPageCursorsRef.current.get(parentId) || null
    void workspaceRepository.loadCardChildren(parentId, cursor, 40, query).then(async (page) => {
        if (!valid()) return
        // A persisted in-progress row may actually be waiting on an ancestor,
        // predecessor or dependency. Publishing it before its exact execution
        // context briefly reveals rows that the active child filter will hide
        // a moment later, making large recurring branches flash on refresh.
        // Resolve the bounded page first, then commit facts and rows together.
        const executionIds = page.cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
        const contexts = executionIds.length
          ? await Promise.all(executionContextBatches(executionIds)
            .map((ids) => workspaceRepository.loadCardExecutionContexts(ids)))
            .then((parts) => Object.assign({}, ...parts) as Record<string, CardExecutionContext>)
          : {}
        if (!valid()) return
        if (executionIds.length) {
          const merged = replaceExecutionContexts(exactExecutionContextsRef.current, executionIds, contexts)
          exactExecutionContextsRef.current = merged
          setExactExecutionContextsById(merged)
        }
        if (statusQueryScopeRef.current) {
          setDatabaseStatusCards((current) => {
            if (!valid()) return current
            const byId = new Map(current.map((card) => [card.id, card]))
            for (const card of page.cards) {
              const existing = byId.get(card.id)
              if (!existing || (card.recordVersion || 0) >= (existing.recordVersion || 0)) byId.set(card.id, card)
            }
            return [...byId.values()]
          })
        }
        const commitVersion = childPageCommitSequenceRef.current + 1
        childPageCommitSequenceRef.current = commitVersion
        childPageCursorsRef.current.set(parentId, page.nextCursor)
        pendingChildPageSettlementsRef.current.set(parentId, {
          version: commitVersion,
          firstPage,
          hasMore: Boolean(page.nextCursor),
          onFirstPage,
          onSettled
        })
        startTransition(() => {
          setState((current) => {
            if (!current || !valid()) return current
            const board = current.boards.find((candidate) => candidate.id === page.boardId)
            if (!board) return current
            const existingIndexes = new Map(board.cards.map((card, index) => [card.id, index]))
            const added = page.cards.filter((card) => !existingIndexes.has(card.id))
            let cards = board.cards
            for (const incoming of page.cards) {
              const index = existingIndexes.get(incoming.id)
              if (index === undefined) continue
              const existing = cards[index]
              const newer = (incoming.recordVersion || 0) > (existing.recordVersion || 0)
              const childCountChanged = incoming.directChildCount !== undefined
                && incoming.directChildCount !== existing.directChildCount
              if (!newer && !childCountChanged) continue
              if (cards === board.cards) cards = [...board.cards]
              cards[index] = newer ? incoming : { ...existing, directChildCount: incoming.directChildCount }
            }
            if (added.length) cards = [...cards, ...added]
            const parentIndex = cards.findIndex((card) => card.id === parentId)
            if (parentIndex >= 0 && cards[parentIndex].directChildCount !== page.rootCount) {
              cards = [...cards]
              cards[parentIndex] = { ...cards[parentIndex], directChildCount: page.rootCount }
            }
            if (cards === board.cards) return current
            return {
              ...current,
              boards: current.boards.map((candidate) => candidate.id === board.id ? { ...candidate, cards } : candidate),
              deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
            }
          })
          setChildPageCommitVersion((currentVersion) => Math.max(currentVersion, commitVersion))
        })
      }).catch((error) => {
        if (!valid()) return
        loadingChildPagesRef.current.delete(parentId)
        onSettled?.()
        console.error('加载子卡片失败', error)
      })
  }, [])
  useEffect(() => {
    for (const [parentId, pending] of pendingChildPageSettlementsRef.current) {
      if (pending.version > childPageCommitVersion) continue
      pendingChildPageSettlementsRef.current.delete(parentId)
      loadingChildPagesRef.current.delete(parentId)
      if (pending.firstPage) pending.onFirstPage?.()
      pending.onSettled?.(pending.hasMore)
    }
  }, [childPageCommitVersion])
  const invalidateChildPages = useCallback((parentIds: Array<string | null | undefined>): void => {
    for (const parentId of parentIds) {
      if (!parentId) continue
      childPageCursorsRef.current.delete(parentId)
      childRequestTokens.current.delete(parentId)
      pendingChildPageSettlementsRef.current.delete(parentId)
      childPageQueryKeysRef.current.delete(parentId)
      loadingChildPagesRef.current.delete(parentId)
    }
  }, [])
  useEffect(() => {
    if (!storageSwitching) return
    childRequestTokens.current.clear()
    childPageCursorsRef.current.clear()
    childPageQueryKeysRef.current.clear()
    pendingChildPageSettlementsRef.current.clear()
    boardRequests.current.clear()
    pendingBoardPageSettlementsRef.current.clear()
    loadingChildPagesRef.current.clear()
  }, [storageSwitching])
  useEffect(() => window.api.onPrepareClose((requestId) => {
    window.dispatchEvent(new Event('yishankanban:flush-before-close'))
    // Let title/draft handlers submit their narrow writes, then wait for every
    // tracked SQLite mutation. No workspace snapshot is created on exit.
    window.setTimeout(() => {
      void workspaceRepository.flushPendingWrites().then(
        () => window.api.completeCloseFlush(requestId, true),
        (error) => {
          console.error('退出前保存失败', error)
          return window.api.completeCloseFlush(requestId, false)
        }
      ).catch((error) => console.error('退出确认失败', error))
    }, 0)
  }), [])
  useEffect(() => {
    const handleRestoredData = (event: Event): void => {
      const record = (event as CustomEvent<DataManagementRecord>).detail
      if (!record?.id) return
      setState((current) => {
        if (!current) return current
        if (record.type === 'project') return {
          ...current,
          projects: current.projects.map((project) => project.id === record.id ? { ...project, archivedAt: null, deletedAt: null } : project),
          deferredProjectIds: (current.deferredProjectIds || []).filter((id) => id !== record.id),
          backgroundProjectIds: [...new Set([...(current.backgroundProjectIds || []), record.id])]
        }
        if (record.type === 'tag') return {
          ...current,
          tags: current.tags.map((tag) => tag.id === record.id ? { ...tag, deletedAt: null } : tag)
        }
        if (record.type === 'board') return {
          ...current,
          boards: current.boards.map((board) => board.id === record.id ? { ...board, status: 'active', statusChangedAt: null } : board),
          backgroundProjectIds: record.projectId ? [...new Set([...(current.backgroundProjectIds || []), record.projectId])] : current.backgroundProjectIds
        }
        return current
      })
      if (record.type === 'card') {
        void workspaceRepository.loadCardContext(record.id).then((context) => {
          if (!context) return
          setState((current) => {
            if (!current) return current
            const existing = current.boards.find((board) => board.id === context.board.id)
            return {
              ...current,
              boards: existing
                ? current.boards.map((board) => board.id === existing.id ? {
                  ...board,
                  cards: [...board.cards.filter((card) => !context.board.cards.some((loaded) => loaded.id === card.id)), ...context.board.cards]
                } : board)
                : [...current.boards, context.board],
              deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
            }
          })
        }).catch((error) => console.error('加载恢复卡片失败', error))
      }
    }
    window.addEventListener('yishankanban:data-management-restored', handleRestoredData)
    return () => window.removeEventListener('yishankanban:data-management-restored', handleRestoredData)
  }, [])
  // Only cross-project card surfaces hydrate background projects. Settings,
  // search and the system inbox query their own narrow data and must not wake
  // every active project merely because they are not project-local boards.
  useEffect(() => {
    if (!state) return
    const pendingProjects = state.backgroundProjectIds || []
    const selectedProjectPending = Boolean(activeProjectId && pendingProjects.includes(activeProjectId))
    let cancelled = false
    let idleHandle: number | null = null
    let timerHandle: number | null = null
    const discoverProject = async (projectId: string): Promise<void> => {
      try {
        const shells = await workspaceRepository.loadProjectBoardShells(projectId)
        if (cancelled) return
        for (const shell of shells) boardProjectRef.current.set(shell.id, projectId)
        setProjectShellErrorId((current) => current === projectId ? null : current)
        setState((current) => {
          if (!current) return current
          const existingIds = new Set(current.boards.map((board) => board.id))
          const newBoards = shells.filter((shell) => !existingIds.has(shell.id)).map(({ rootCardCount: _rootCardCount, cardCount: _cardCount, ...metadata }) => ({ ...metadata, cards: [] }))
          const nonEmptyShellIds = shells.filter((shell) => shell.cardCount > 0).map((shell) => shell.id)
          const boardCardCounts = { ...(current.boardCardCounts || {}) }
          for (const shell of shells) boardCardCounts[shell.id] = shell.cardCount
          return {
            ...current,
            boards: [...current.boards, ...newBoards],
            backgroundProjectIds: (current.backgroundProjectIds || []).filter((id) => id !== projectId),
            deferredBoardIds: [...new Set([...(current.deferredBoardIds || []), ...nonEmptyShellIds])],
            pagedBoardIds: [...new Set([...(current.pagedBoardIds || []), ...nonEmptyShellIds])],
            boardCardCounts,
            deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
          }
        })
      } catch (error) {
        if (!cancelled) setProjectShellErrorId(projectId)
        console.error('准备后台项目数据失败', error)
      }
    }
    const run = (deadline?: IdleDeadline): void => {
      const scheduling = navigator as Navigator & { scheduling?: { isInputPending?: () => boolean } }
      if (scheduling.scheduling?.isInputPending?.() || (deadline && !deadline.didTimeout && deadline.timeRemaining() < 6)) {
        idleHandle = window.requestIdleCallback(run)
        return
      }
      if (selectedProjectPending && activeProjectId) {
        void discoverProject(activeProjectId)
        return
      }
    }
    // Selecting an unloaded project is user-blocking and starts immediately.
    // Everything else waits for an idle slice; SQLite work runs in Electron's
    // main process and only small kanban batches are cloned back to the UI.
    if (selectedProjectPending) timerHandle = window.setTimeout(run, 0)
    return () => {
      cancelled = true
      if (idleHandle !== null) window.cancelIdleCallback(idleHandle)
      if (timerHandle !== null) window.clearTimeout(timerHandle)
    }
  }, [activeProjectId, projectShellRetryVersion, state?.backgroundProjectIds?.join('|')])
  useRepeatExpander(state, setState, markSnapshotIgnoredNext, setNow)
  useFocusTimer({ state, setState, markSnapshotIgnoredNext, onClockChanged: setNow })

  const updateFilterState = useCallback((updater: (current: BoardState) => BoardState): void => {
    setState((current) => {
      if (!current) return current
      const next = updater(current)
      if (next === current) return current
      if (next.inboxSettings !== current.inboxSettings) {
        const previous = current.inboxSettings
        const expected = next.inboxSettings
        const patch = Object.fromEntries(Object.entries(expected).filter(([key, value]) => previous[key as keyof typeof previous] !== value))
        void workspaceRepository.patchInboxSettings(patch).catch((error) => {
          console.error('保存收件箱筛选失败', error)
          setState((latest) => latest && latest.inboxSettings === expected ? { ...latest, inboxSettings: previous } : latest)
        })
      }
      if (next.importantSettings !== current.importantSettings) {
        const previous = current.importantSettings
        const expected = next.importantSettings
        const patch = Object.fromEntries(Object.entries(expected).filter(([key, value]) => previous[key as keyof typeof previous] !== value))
        void workspaceRepository.patchImportantSettings(patch).catch((error) => {
          console.error('保存重要筛选失败', error)
          setState((latest) => latest && latest.importantSettings === expected ? { ...latest, importantSettings: previous } : latest)
        })
      }
      return { ...next, incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1 }
    })
  }, [])
  const updatePageFilterSettings = useCallback((patch: Partial<BoardState['pageFilterSettings']>): void => {
    // Filters and tabs are navigation state: keep controlled inputs immediate,
    // submit the narrow SQLite patch at once, and roll back only fields that
    // have not since been superseded by a newer user choice.
    const previous = pageFilterSettingsRef.current
    const pageFilterSettings = { ...previous, ...patch }
    pageFilterSettingsRef.current = pageFilterSettings
    setState((current) => current ? { ...current, pageFilterSettings } : current)
    void workspaceRepository.patchPageFilterSettings(patch).catch((error) => {
      console.error('保存页面筛选失败', error)
      const sidebarPatch = 'sidebarOrder' in patch || 'sidebarPinned' in patch
      showImportantNotice(sidebarPatch
        ? localize('侧边栏设置保存失败，已恢复原设置，请重试。', 'Could not save the sidebar settings. The previous settings were restored; please try again.')
        : localize('页面设置保存失败，已恢复原设置，请重试。', 'Could not save the page settings. The previous settings were restored; please try again.'))
      const rollback: Partial<BoardState['pageFilterSettings']> = {}
      for (const key of Object.keys(patch) as Array<keyof BoardState['pageFilterSettings']>) {
        if (pageFilterSettingsRef.current[key] === pageFilterSettings[key]) {
          ;(rollback as Record<string, unknown>)[key] = previous[key]
        }
      }
      if (!Object.keys(rollback).length) return
      const restored = { ...pageFilterSettingsRef.current, ...rollback }
      pageFilterSettingsRef.current = restored
      setState((current) => current ? { ...current, pageFilterSettings: restored } : current)
    })
  }, [showImportantNotice])
  const persistScheduleTab = useCallback((scheduleTab: BoardState['pageFilterSettings']['scheduleTab']): void => {
    scheduleTabRef.current = scheduleTab
    const pageFilterSettings = { ...pageFilterSettingsRef.current, scheduleTab }
    pageFilterSettingsRef.current = pageFilterSettings
    void workspaceRepository.patchPageFilterSettings({ scheduleTab }).catch((error) => console.error('保存计划页签失败', error))
  }, [])
  const handleScheduleActiveTabChange = useCallback((scheduleTab: BoardState['pageFilterSettings']['scheduleTab']): void => {
    scheduleTabRef.current = scheduleTab
    setScheduleActiveTabState(scheduleTab)
  }, [])
  const setScheduleTab = useCallback<React.Dispatch<React.SetStateAction<BoardState['pageFilterSettings']['scheduleTab']>>>((value) => {
    const scheduleTab = typeof value === 'function' ? value(scheduleTabRef.current) : value
    window.dispatchEvent(new CustomEvent('yishankanban:schedule-tab-request', { detail: scheduleTab }))
  }, [])
  const showShortcutNotice = useCallback((message: string): void => {
    if (shortcutNoticeTimerRef.current !== null) window.clearTimeout(shortcutNoticeTimerRef.current)
    setShortcutNotice(message)
    shortcutNoticeTimerRef.current = window.setTimeout(() => {
      shortcutNoticeTimerRef.current = null
      setShortcutNotice(null)
    }, 3500)
  }, [])
  const updateSearchSession = useCallback((patch: { query?: string; resultScrollTop?: number }): void => {
    searchSessionRef.current = { ...searchSessionRef.current, ...patch }
  }, [])
  const updateSearchFilters = useCallback((search: BoardState['pageFilterSettings']['search']): void => {
    updatePageFilterSettings({ search })
  }, [updatePageFilterSettings])
  const closeSearch = useCallback(() => setSearchOpen(false), [])
  useEffect(() => () => {
    if (shortcutNoticeTimerRef.current !== null) window.clearTimeout(shortcutNoticeTimerRef.current)
  }, [])
  const setSelectedTagId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>((value) => {
    const selectedTagId = typeof value === 'function' ? value(selectedTagIdRef.current) : value
    if (selectedTagId === selectedTagIdRef.current) return
    selectedTagIdRef.current = selectedTagId
    setSelectedTagIdOverride(selectedTagId)
    void workspaceRepository.savePageNavigation({ selectedTagId }).catch((error) => console.error('保存标签选择失败', error))
  }, [])
  const pageFilterSettings = state?.pageFilterSettings || DEFAULT_PAGE_FILTER_SETTINGS
  const privateProjectIds = useMemo(() => new Set(projectPrivacy?.privateProjectIds || []), [projectPrivacy?.privateProjectIds])
  const privacyHidesProjects = projectPrivacy?.configured === true && !projectPrivacy.unlocked
  const visibleProjects = useMemo(() => state?.projects.filter((project) => !privacyHidesProjects || !privateProjectIds.has(project.id)) ?? [], [privateProjectIds, privacyHidesProjects, state?.projects])
  const allUnfilteredActiveProjectIds = useMemo(() => new Set(state?.projects.filter((p) => !p.deletedAt && !p.archivedAt).map((project) => project.id) || []), [state?.projects])
  const allActiveProjects = useMemo(() => visibleProjects.filter((p) => !p.deletedAt && !p.archivedAt).sort((a, b) => a.sort - b.sort), [visibleProjects])
  const allActiveProjectIds = useMemo(() => new Set(allActiveProjects.map((project) => project.id)), [allActiveProjects])
  const storedProjectFocusIds = pageFilterSettings.projectFocusIds || DEFAULT_PAGE_FILTER_SETTINGS.projectFocusIds
  // Focus is workspace state, not visibility state. A focused private project can
  // temporarily disappear while privacy is locked without making unrelated
  // projects visible again. Only lifecycle removal invalidates a focused id.
  const projectFocusIds = useMemo(() => new Set(storedProjectFocusIds.filter((id) => allUnfilteredActiveProjectIds.has(id))), [allUnfilteredActiveProjectIds, storedProjectFocusIds])
  const projectFocusEnabled = pageFilterSettings.projectFocusEnabled && projectFocusIds.size > 0
  const visibleProjectFocusIds = useMemo(() => new Set([...projectFocusIds].filter((id) => allActiveProjectIds.has(id))), [allActiveProjectIds, projectFocusIds])
  const projectFocusQueryIds = useMemo(() => projectFocusEnabled ? [...visibleProjectFocusIds].sort() : undefined, [projectFocusEnabled, visibleProjectFocusIds])
  const searchableProjectIds = useMemo(() => projectFocusQueryIds || visibleProjects.map((project) => project.id), [projectFocusQueryIds, visibleProjects])
  const activeProjects = useMemo(() => projectFocusEnabled
    ? allActiveProjects.filter((project) => projectFocusIds.has(project.id))
    : allActiveProjects, [allActiveProjects, projectFocusEnabled, projectFocusIds])
  const applyProjectFocus = useCallback((enabled: boolean, ids: Set<string>): void => {
    const validIds = [...ids].filter((id) => allUnfilteredActiveProjectIds.has(id)).sort()
    updatePageFilterSettings({ projectFocusEnabled: enabled && validIds.length > 0, projectFocusIds: validIds })
  }, [allUnfilteredActiveProjectIds, updatePageFilterSettings])
  useEffect(() => {
    if (!state) return
    const validStoredIds = storedProjectFocusIds.filter((id) => allUnfilteredActiveProjectIds.has(id))
    if (validStoredIds.length === storedProjectFocusIds.length) return
    updatePageFilterSettings({
      projectFocusIds: validStoredIds.sort(),
      projectFocusEnabled: pageFilterSettings.projectFocusEnabled && validStoredIds.length > 0
    })
  }, [allUnfilteredActiveProjectIds, pageFilterSettings.projectFocusEnabled, state, storedProjectFocusIds, updatePageFilterSettings])
  const activeTags = useMemo(() => state?.tags.filter((t) => !t.deletedAt).sort((a, b) => a.sort - b.sort) ?? [], [state?.tags])
  const activeProjectIds = useMemo(() => new Set(activeProjects.map((p) => p.id)), [activeProjects])
  const projectPresentation = resolveProjectContentId(activeProjectId, state?.backgroundProjectIds || [], readyProjectIdRef.current)
  const projectShellPending = projectPresentation.pending
  readyProjectIdRef.current = projectPresentation.readyProjectId
  // The selected tab changes urgently, but the kanban surface keeps presenting
  // the last ready project until the target project's complete shell batch is
  // resident. This prevents an intermediate empty commit without eagerly
  // loading card pages for unvisited projects.
  const contentProjectId = projectPresentation.contentProjectId
  useEffect(() => {
    if (activeProjectId && activeProjectIds.has(activeProjectId)) return
    if (!privacyHidesProjects && !projectFocusEnabled) return
    setActiveProjectId(activeProjects[0]?.id || null)
    setEditingCard(null)
    setEditingCardAnchor(null)
    setInfoCardId(null)
  }, [activeProjectId, activeProjectIds, activeProjects, privacyHidesProjects, projectFocusEnabled])
  const indexedProjectIds = useMemo(() => {
    // Project-local work must not index cards owned by unrelated projects.
    // Cross-project pages opt into the full active set only while visible.
    if ((view === 'boards' || view === 'inbox') && contentProjectId) return new Set([contentProjectId])
    if (view === 'inbox') return new Set<string>()
    if (view === 'statistics' || view === 'habits' || view === 'settings') return new Set<string>()
    return activeProjectIds
  }, [activeProjectIds, contentProjectId, view])
  const globalCardIdScope = useMemo(() => {
    if (view === 'now') return globalInteractionIds
    if (view === 'flagged') return globalInteractionIds
    if (view === 'tags') return globalInteractionIds
    if (view === 'overdue') return globalInteractionIds
    return undefined
  }, [globalInteractionIds, view])
  const includeSystemInboxInIndexes = view === 'inbox' || view === 'now' || view === 'flagged' || view === 'tags' || view === 'overdue'
  const workspaceIndexes = useWorkspaceIndexes(state?.boards, indexedProjectIds, globalCardIdScope, includeSystemInboxInIndexes)
  const { workspaceVersion, cardsById, boardsById, boardIdByCardId, cardIndexById, childrenByParentId, activeBoardsByProjectId, activeTaskCards: allCards } = workspaceIndexes
  useLayoutEffect(() => {
    residentOwnersRef.current = state ? { boards: state.boards, owners: boardIdByCardId } : null
  }, [state?.boards, boardIdByCardId])
  const residentFutureStartTimes = useMemo(() => {
    const values = new Set<number>()
    const add = (card: BoardCard): void => {
      if (!card.availableAt) return
      const timestamp = new Date(card.availableAt).getTime()
      if (Number.isFinite(timestamp)) values.add(timestamp)
    }
    for (const card of cardsById.values()) add(card)
    for (const card of databaseStatusCards) add(card)
    for (const card of databaseTagViewCards) add(card)
    for (const context of Object.values(exactExecutionContextsById)) {
      for (const card of context.board.cards) add(card)
    }
    return [...values].sort((left, right) => left - right)
  }, [databaseStatusCards, databaseTagViewCards, exactExecutionContextsById, workspaceVersion])
  const nextResidentStartTime = useMemo(() => {
    let low = 0
    let high = residentFutureStartTimes.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (residentFutureStartTimes[middle] <= blockerNow) low = middle + 1
      else high = middle
    }
    return residentFutureStartTimes[low] ?? null
  }, [blockerNow, residentFutureStartTimes])
  useEffect(() => {
    if (nextResidentStartTime === null) return
    const timestamp = Date.now()
    const delay = Math.max(25, 60_000 - timestamp % 60_000 + 25)
    const timer = window.setTimeout(() => setNow(Date.now()), delay)
    return () => window.clearTimeout(timer)
  }, [blockerNow, nextResidentStartTime])
  const projectsById = useMemo(() => new Map(visibleProjects.map((project) => [project.id, project])), [visibleProjects])
  const visibleVisitHistory = useMemo(() => visitHistory.filter((entry) => !entry.projectId || projectsById.has(entry.projectId)), [projectsById, visitHistory])
  useEffect(() => {
    const refreshCommittedAggregates = (event: Event): void => {
      const changes = ((event as CustomEvent<import('../../shared/types').RemoteEntityChange[]>).detail || []).filter(affectsAggregates)
      if (changes.some((change) => change.entityType === 'project' || change.entityType === 'board'
        || change.entityType === 'card' || change.entityType === 'habit' || change.entityType === 'tag')) {
        setWorkspaceSummaryVersion((version) => version + 1)
      }
      if (changes.some((change) => change.entityType === 'card' || change.entityType === 'focus_record'
        || change.entityType === 'habit' || change.entityType === 'habit_checkin')) {
        setStatisticsVersion((version) => version + 1)
      }
      if (changes.some((change) => change.entityType === 'card' && (!change.boardId || change.boardId === INBOX_BOARD_ID)
        || change.entityType === 'board' && change.entityId === INBOX_BOARD_ID)) {
        setInboxStatisticsVersion((version) => version + 1)
      }
      if (changes.some((change) => change.entityType === 'card' || change.entityType === 'board'
        || change.entityType === 'focus_record')) setProjectStatisticsVersion((version) => version + 1)
    }
    window.addEventListener('yishankanban:entities-changed', refreshCommittedAggregates)
    return () => window.removeEventListener('yishankanban:entities-changed', refreshCommittedAggregates)
  }, [])
  useEffect(() => {
    const resetForWorkspaceSwitch = (): void => {
      // Counts belong to the database that produced them. Never carry them
      // across a workspace boundary while the next SQLite aggregate loads.
      workspaceSummaryRequestGenerationRef.current += 1
      setWorkspaceSummary(null)
      setWorkspaceSummaryError(false)
      setWorkspaceSummaryVersion((version) => version + 1)
    }
    window.addEventListener('yishankanban:workspace-switched', resetForWorkspaceSwitch)
    return () => window.removeEventListener('yishankanban:workspace-switched', resetForWorkspaceSwitch)
  }, [])
  useEffect(() => {
    if (view !== 'settings') return
    const generation = ++workspaceSummaryRequestGenerationRef.current
    setWorkspaceSummaryError(false)
    void workspaceRepository.loadWorkspaceSummary()
      .then((summary) => {
        if (generation === workspaceSummaryRequestGenerationRef.current) setWorkspaceSummary(summary)
      })
      .catch((error) => {
        if (generation !== workspaceSummaryRequestGenerationRef.current) return
        setWorkspaceSummaryError(true)
        console.error('加载工作区统计失败', error)
      })
    return () => {
      if (generation === workspaceSummaryRequestGenerationRef.current) workspaceSummaryRequestGenerationRef.current += 1
    }
  }, [view, workspaceSummaryVersion])
  if (state && !pageFilterSettingsHydratedRef.current) {
    pageFilterSettingsHydratedRef.current = true
    pageFilterSettingsRef.current = pageFilterSettings
    scheduleTabRef.current = pageFilterSettings.scheduleTab
  }
  useLayoutEffect(() => {
    if (!state || collapsedCardsHydratedRef.current) return
    collapsedCardsHydratedRef.current = true
    const ids = state.pageFilterSettings.collapsedCardIds || []
    persistedCollapsedCardsKeyRef.current = [...ids].sort().join('\n')
    setCollapsed(new Set(ids))
  }, [state])
  useEffect(() => {
    if (!collapsedCardsHydratedRef.current) return
    const ids = [...collapsed].sort()
    const key = ids.join('\n')
    if (key === persistedCollapsedCardsKeyRef.current) return
    persistedCollapsedCardsKeyRef.current = key
    pageFilterSettingsRef.current = { ...pageFilterSettingsRef.current, collapsedCardIds: ids }
    void workspaceRepository.patchPageFilterSettings({ collapsedCardIds: ids })
      .catch((error) => console.error('保存子卡片折叠状态失败', error))
  }, [collapsed])
  useEffect(() => {
    if (!state || settingsLocationHydratedRef.current) return
    settingsLocationHydratedRef.current = true
    setSettingsLocation(state.pageFilterSettings.settingsLocation || DEFAULT_PAGE_FILTER_SETTINGS.settingsLocation)
  }, [state])
  const handleSettingsLocationChange = useCallback((location: SettingsLocation): void => {
    setSettingsLocation((current) => current.tab === location.tab && current.dataTab === location.dataTab ? current : location)
    const current = pageFilterSettingsRef.current.settingsLocation || DEFAULT_PAGE_FILTER_SETTINGS.settingsLocation
    if (current.tab === location.tab && current.dataTab === location.dataTab) return
    const pageFilterSettings = { ...pageFilterSettingsRef.current, settingsLocation: location }
    pageFilterSettingsRef.current = pageFilterSettings
    void workspaceRepository.patchPageFilterSettings({ settingsLocation: location })
      .catch((error) => console.error('保存设置页位置失败', error))
  }, [])
  const selectedTagId = selectedTagIdOverride === undefined ? pageFilterSettings.selectedTagId : selectedTagIdOverride
  selectedTagIdRef.current = selectedTagId
  const setLocatedSearchResultWithReturn = useCallback<typeof setLocatedSearchResult>((value) => {
    setLocatedSearchResult((current) => {
      const next = typeof value === 'function' ? value(current) : value
      if (next?.type === 'card' && next.returnable !== false && !current && !locationReturnTargetRef.current) {
        locationReturnTargetRef.current = {
          view,
          activeProjectId,
          activeViewIds: { ...activeViewIds },
          storedActiveViewIds: Object.fromEntries(Object.entries(state?.tagViewSettings || {}).map(([projectId, settings]) => [projectId, settings.activeViewId])),
          selectedTagId,
          searchOpen
        }
      }
      return next
    })
  }, [activeProjectId, activeViewIds, searchOpen, selectedTagId, state?.tagViewSettings, view])
  const locateDataManagementResult = useCallback((target: DataManagementLocateTarget): void => {
    if (target.returnable !== false && !dataManagementReturnTargetRef.current) {
      dataManagementReturnTargetRef.current = {
        view,
        activeProjectId,
        activeViewIds: { ...activeViewIds },
        storedActiveViewIds: Object.fromEntries(Object.entries(state?.tagViewSettings || {}).map(([projectId, settings]) => [projectId, settings.activeViewId])),
        selectedTagId,
        searchOpen
      }
    }
    setDataManagementLocateTarget(target)
  }, [activeProjectId, activeViewIds, searchOpen, selectedTagId, state?.tagViewSettings, view])
  const initialScheduleTab = pageFilterSettings.scheduleTab
  const calendarView = pageFilterSettings.calendarView
  const calendarFilter = pageFilterSettings.calendarFilter
  const scheduleFilter = pageFilterSettings.scheduleFilter
  const overdueFilter = pageFilterSettings.overdueFilter
  const calendarFlaggedOnly = pageFilterSettings.calendarFlaggedOnly
  const scheduleFlaggedOnly = pageFilterSettings.scheduleFlaggedOnly
  const overdueFlaggedOnly = pageFilterSettings.overdueFlaggedOnly
  const mergeRepeats = pageFilterSettings.mergeRepeats
  const tagFilter = pageFilterSettings.tagFilter
  const effectiveProjectFilter = useCallback((storedIds: string[]) =>
    resolveProjectFilter(storedIds, activeProjectIds, projectFocusEnabled), [activeProjectIds, projectFocusEnabled])
  const focusedFilterIds = useCallback((key: string, ordinaryIds: string[]): string[] => projectFocusEnabled
    ? pageFilterSettings.focusedProjectFilters?.[key] || []
    : ordinaryIds, [pageFilterSettings.focusedProjectFilters, projectFocusEnabled])
  const updateScopedProjectFilter = useCallback((key: string, ordinaryKey: 'calendarProjectIds' | 'scheduleProjectIds' | 'tagProjectIds' | 'importantProjectIds' | 'overdueProjectIds' | 'statisticsProjectIds' | 'habitProjectIds', ids: Set<string>): void => {
    const values = [...ids].sort()
    if (!projectFocusEnabled) { updatePageFilterSettings({ [ordinaryKey]: values }); return }
    updatePageFilterSettings({ focusedProjectFilters: { ...pageFilterSettingsRef.current.focusedProjectFilters, [key]: values } })
  }, [projectFocusEnabled, updatePageFilterSettings])
  const calendarProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('calendar', pageFilterSettings.calendarProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.calendarProjectIds])
  const scheduleProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('schedule', pageFilterSettings.scheduleProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.scheduleProjectIds])
  const tagProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('tags', pageFilterSettings.tagProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.tagProjectIds])
  const importantProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('important', pageFilterSettings.importantProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.importantProjectIds])
  const overdueProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('overdue', pageFilterSettings.overdueProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.overdueProjectIds])
  const statisticsProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('statistics', pageFilterSettings.statisticsProjectIds)), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.statisticsProjectIds])
  const habitProjectFilter = useMemo(() => effectiveProjectFilter(focusedFilterIds('habits', pageFilterSettings.habitProjectIds || [])), [effectiveProjectFilter, focusedFilterIds, pageFilterSettings.habitProjectIds])
  const calendarProjectIds = calendarProjectFilter.selectedIds
  const statisticsProjectIds = statisticsProjectFilter.queryIds
  const mergeGlobalCardPage = useCallback((page: GlobalCardPage, trackGlobalInjection = true, urgent = false): void => {
    for (const board of page.boards) boardProjectRef.current.set(board.id, board.projectId)
    const merge = (): void => setState((current) => {
      if (!current) return current
      const shellsById = new Map(page.boards.map((board) => [board.id, board]))
      const cardsByBoard = new Map<string, BoardCard[]>()
      for (const card of page.cards) cardsByBoard.set(card.boardId, [...(cardsByBoard.get(card.boardId) || []), card])
      const existingBoardIds = new Set(current.boards.map((board) => board.id))
      const boards = current.boards.map((board) => {
        const incoming = cardsByBoard.get(board.id)
        if (!incoming?.length) return board
        const incomingById = new Map(incoming.map((card) => [card.id, card]))
        const existingIds = new Set(board.cards.map((card) => card.id))
        const added = incoming.filter((card) => !existingIds.has(card.id))
        if (trackGlobalInjection) for (const card of added) globalInjectedCardIdsRef.current.add(card.id)
        const cards = [...board.cards.map((card) => {
          const incomingCard = incomingById.get(card.id)
          return incomingCard && (incomingCard.recordVersion || 0) >= (card.recordVersion || 0) ? incomingCard : card
        }), ...added]
        return { ...board, cards }
      })
      for (const [boardId, incoming] of cardsByBoard) {
        if (existingBoardIds.has(boardId)) continue
        const shell = shellsById.get(boardId)
        if (!shell) continue
        if (trackGlobalInjection) globalInjectedBoardIdsRef.current.add(boardId)
        const { cardCount: _cardCount, rootCardCount: _rootCardCount, ...metadata } = shell
        boards.push({ ...metadata, cards: incoming })
      }
      return { ...current, boards, deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1 }
    })
    if (urgent) merge()
    else startTransition(merge)
    if (trackGlobalInjection) {
      const executionIds = page.cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
      if (executionIds.length) void workspaceRepository.loadCardExecutionContexts(executionIds).then((contexts) => {
        setExactExecutionContextsById((current) => ({ ...current, ...contexts }))
      }).catch((error) => console.error('加载分页卡片执行上下文失败', error))
    }
  }, [])
  const mergeNowCardPage = useCallback((page: GlobalCardPage): void => {
    mergeGlobalCardPage(page, true, true)
  }, [mergeGlobalCardPage])
  const updateNowSkippedUntil = useCallback(async (nowSkippedUntil: Record<string, string>): Promise<void> => {
    // A persisted skip is a user decision, not just a visual filter. Wait for the
    // narrow app-state write before exposing the new recommendation so an
    // immediate refresh cannot bring the skipped card back.
    await workspaceRepository.patchPageFilterSettings({ nowSkippedUntil })
    setState((current) => {
      if (!current) return current
      const pageFilterSettings = { ...pageFilterSettingsRef.current, nowSkippedUntil }
      pageFilterSettingsRef.current = pageFilterSettings
      return { ...current, pageFilterSettings }
    })
  }, [])
  const updateNowToday = useCallback(async (value: { date: string; cardIds: string[] }): Promise<void> => {
    const patch = { nowTodayDate: value.date, nowTodayCardIds: value.cardIds }
    await workspaceRepository.patchPageFilterSettings(patch)
    setState((current) => {
      if (!current) return current
      const pageFilterSettings = { ...pageFilterSettingsRef.current, ...patch }
      pageFilterSettingsRef.current = pageFilterSettings
      return { ...current, pageFilterSettings }
    })
  }, [])
  const updateNowBoardOrder = useCallback(async (nowBoardOrder: string[]): Promise<void> => {
    await workspaceRepository.patchPageFilterSettings({ nowBoardOrder })
    setState((current) => {
      if (!current) return current
      const pageFilterSettings = { ...pageFilterSettingsRef.current, nowBoardOrder }
      pageFilterSettingsRef.current = pageFilterSettings
      return { ...current, pageFilterSettings }
    })
  }, [])
  const updateNowBoardHeights = useCallback(async (nowBoardHeights: Record<string, number>): Promise<void> => {
    await workspaceRepository.patchPageFilterSettings({ nowBoardHeights })
    setState((current) => {
      if (!current) return current
      const pageFilterSettings = { ...pageFilterSettingsRef.current, nowBoardHeights }
      pageFilterSettingsRef.current = pageFilterSettings
      return { ...current, pageFilterSettings }
    })
  }, [])
  const globalSurfaceKey = view === 'now' || view === 'flagged' || view === 'tags'
    ? view
    : view === 'overdue' ? `overdue:${scheduleActiveTab}` : null
  useEffect(() => {
    if (!globalSurfaceKey) return
    return () => {
      const promotedCardIds = globallyPromotedCardIdsRef.current
      const promotedBoardIds = globallyPromotedBoardIdsRef.current
      const locatedCardId = locatedSearchResultRef.current?.type === 'card'
        ? locatedSearchResultRef.current.id : null
      const injectedCardIds = new Set([...globalInjectedCardIdsRef.current]
        .filter((id) => !promotedCardIds.has(id) && id !== locatedCardId))
      const injectedBoardIds = new Set([...globalInjectedBoardIdsRef.current]
        .filter((id) => !promotedBoardIds.has(id)))
      globalInjectedCardIdsRef.current.clear()
      globalInjectedBoardIdsRef.current.clear()
      globallyPromotedCardIdsRef.current = new Set()
      globallyPromotedBoardIdsRef.current = new Set()
      setExactExecutionContextsById({})
      if (!injectedCardIds.size && !injectedBoardIds.size) return
      // This is renderer-cache eviction only. Incremental persistence owns the
      // database, so removing query-only objects here cannot delete user data.
      setState((current) => current ? {
        ...current,
        boards: current.boards
          .filter((board) => !injectedBoardIds.has(board.id))
          .map((board) => {
            if (!board.cards.some((card) => injectedCardIds.has(card.id))) return board
            return { ...board, cards: board.cards.filter((card) => !injectedCardIds.has(card.id)) }
          }),
        deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
      } : current)
    }
  }, [globalSurfaceKey])
  const statisticsProjectKey = [...statisticsProjectIds].sort().join('|')
  useEffect(() => {
    let cancelled = false
    void workspaceRepository.loadGlobalFocusStatistics()
      .then((statistics) => { if (!cancelled) setGlobalFocusStatistics(statistics) })
      .catch((error) => console.error('加载全局推进统计失败', error))
    return () => { cancelled = true }
  }, [statisticsVersion])
  useEffect(() => {
    if (view !== 'statistics') return
    let cancelled = false
    const current = new Date()
    const todayStart = new Date(current); todayStart.setHours(0, 0, 0, 0)
    const weekStart = new Date(todayStart); weekStart.setDate(weekStart.getDate() - 6)
    const monthStart = new Date(todayStart); monthStart.setDate(monthStart.getDate() - 29)
    const yearStart = new Date(todayStart); yearStart.setDate(yearStart.getDate() - 364)
    void Promise.all([
        workspaceRepository.loadFocusStatistics([...statisticsProjectIds], todayStart.toISOString(), weekStart.toISOString(), monthStart.toISOString(), yearStart.toISOString()),
        workspaceRepository.loadTaskStatistics([...statisticsProjectIds], databaseQueryNow, todayStart.toISOString(), weekStart.toISOString(), monthStart.toISOString(), yearStart.toISOString()),
        workspaceRepository.loadHabitStatistics([...statisticsProjectIds], todayStart.toISOString(), weekStart.toISOString(), monthStart.toISOString(), yearStart.toISOString())
      ])
      .then(([focus, tasks, habits]) => {
        if (cancelled) return
        setFocusStatistics(focus)
        setTaskStatistics(tasks)
        setHabitStatistics(habits)
      })
      .catch((error) => console.error('加载统计失败', error))
    return () => { cancelled = true }
  }, [databaseQueryNow, statisticsProjectKey, statisticsVersion, view])
  useEffect(() => {
    if (!activeTags.length) { if (selectedTagId) setSelectedTagId(null); return }
    if (!selectedTagId || !activeTags.some((t) => t.id === selectedTagId)) setSelectedTagId(activeTags[0].id)
  }, [activeTags, selectedTagId])
  const databaseSurfaceCardsById = useMemo(() => {
    const result = new Map<string, BoardCard>()
    for (const card of databaseStatusCards) result.set(card.id, card)
    for (const card of databaseTagViewCards) result.set(card.id, card)
    return result
  }, [databaseStatusCards, databaseTagViewCards])
  const startBlockersById = useMemo<Record<string, string[]>>(() => {
    if (!state) return {}
    const cache = new Map<string, string[]>()
    return new Proxy(Object.create(null) as Record<string, string[]>, {
      get: (_target, cardId: string | symbol): string[] | undefined => {
        if (typeof cardId !== 'string') return undefined
        const cached = cache.get(cardId)
        if (cached) return cached
        const exact = exactExecutionContextsById[cardId]
        // Status/tag views render bounded SQLite query rows directly. Those
        // rows deliberately do not have to be materialized into the shared
        // workspace index, so use the query entity (or exact context target)
        // when deriving the card's waiting presentation.
        const card = databaseSurfaceCardsById.get(cardId)
          || cardsById.get(cardId)
          || exact?.board.cards.find((candidate) => candidate.id === cardId)
        if (!card || card.status !== 'in_progress' || !(
          (card.availableAt && new Date(card.availableAt).getTime() > blockerNow)
          || card.parentId || boardsById.get(card.boardId)?.executionMode === 'serial'
          || exact?.board.executionMode === 'serial'
          || Boolean(exact?.unfinishedDependencies.length)
        )) return undefined
        const blockers = cardExecutionPresentation(state, card, exact, blockerNow).blockers
        cache.set(cardId, blockers)
        return blockers
      }
    })
  }, [blockerNow, boardsById, cardsById, databaseSurfaceCardsById, exactExecutionContextsById, state?.boards])
  useEffect(() => {
    if (!infoCardId) {
      setInfoCardContext(null)
      return
    }
    let cancelled = false
    setInfoCardContext(null)
    void workspaceRepository.loadCardExecutionContext(infoCardId).then((context) => {
      if (!cancelled) setInfoCardContext(context)
    }).catch((error) => console.error('加载卡片信息上下文失败', error))
    return () => { cancelled = true }
  }, [infoCardId])
  useEffect(() => {
    if (!editingCard) {
      setEditingCardExecutionContext(null)
      return
    }
    let cancelled = false
    setEditingCardExecutionContext(null)
    void workspaceRepository.loadCardExecutionContext(editingCard.id).then((context) => {
      if (!cancelled) setEditingCardExecutionContext(context)
    }).catch((error) => console.error('加载卡片执行上下文失败', error))
    return () => { cancelled = true }
  }, [editingCard?.id, editingCard?.recordVersion])
  const editingCardWaiting = useMemo(() => {
    if (!state || !editingCard || editingCard.status !== 'in_progress') return false
    if (!editingCardExecutionContext) return Boolean(startBlockersById[editingCard.id]?.length)
    const exactState = {
      ...state,
      boards: [...state.boards.filter((board) => board.id !== editingCardExecutionContext.board.id), editingCardExecutionContext.board]
    }
    return cardStartBlockersFromExecutionContext(exactState, editingCardExecutionContext, editingCard.id, blockerNow).length > 0
  }, [blockerNow, editingCard, editingCardExecutionContext, startBlockersById, state])
  const cardInfo = useMemo(() => {
    if (!infoCardId || !state) return null
    const contextCards = infoCardContext?.board.cards || []
    const infoCardsById = new Map(cardsById)
    contextCards.forEach((candidate) => infoCardsById.set(candidate.id, candidate))
    const card = infoCardsById.get(infoCardId)
    if (!card) return null
    const board = infoCardContext?.board || boardsById.get(boardIdByCardId.get(card.id) || '') || null
    const project = board ? projectsById.get(board.projectId) || null : null
    const ancestors: BoardCard[] = []
    const visitedAncestors = new Set<string>([card.id])
    let parentId = card.parentId
    while (parentId && !visitedAncestors.has(parentId)) {
      visitedAncestors.add(parentId)
      const parent = infoCardsById.get(parentId)
      if (!parent) break
      ancestors.unshift(parent)
      parentId = parent.parentId
    }
    const blockerState = infoCardContext ? {
      ...state,
      boards: [...state.boards.filter((candidate) => candidate.id !== infoCardContext.board.id), infoCardContext.board]
    } : state
    const waitingReasons = card.status === 'in_progress' && infoCardContext
      ? cardStartBlockersFromExecutionContext(blockerState, infoCardContext, card.id, blockerNow).map((blocker) => blocker.message)
      : []
    return {
      card, board, project, ancestors,
      descendantCount: infoCardContext?.hierarchy.descendantCount || 0,
      directChildCount: infoCardContext?.hierarchy.directChildCount || 0,
      waitingReasons
    }
  }, [blockerNow, boardIdByCardId, boardsById, cardsById, infoCardContext, infoCardId, projectsById, state])
  const statistics = useMemo(() => {
    const empty = {
      habitCount: 0,
      current: { started: 0, important: 0, overdue: 0, importantOverdue: 0, totalCompletedCards: 0, totalPomodoros: 0, totalHours: 0 },
      today: { completedCards: 0, pomodoros: 0, hours: 0, habitCompletionRate: null },
      week: { completedCards: 0, pomodoros: 0, hours: 0, habitCompletionRate: null },
      month: { completedCards: 0, pomodoros: 0, hours: 0, habitCompletionRate: null },
      year: { completedCards: 0, pomodoros: 0, hours: 0, habitCompletionRate: null }
    }
    if (view !== 'statistics') return empty
    const totalPomodoros = focusStatistics?.totalPomodoros || 0
    const totalMinutes = focusStatistics?.totalMinutes || 0
    return {
      habitCount: habitStatistics?.habitCount || 0,
      current: {
        started: taskStatistics?.started || 0,
        important: taskStatistics?.important || 0,
        overdue: taskStatistics?.overdue || 0,
        importantOverdue: taskStatistics?.importantOverdue || 0,
        totalCompletedCards: taskStatistics?.totalCompletedCards || 0, totalPomodoros, totalHours: totalMinutes / 60
      },
      today: { completedCards: taskStatistics?.todayCompletedCards || 0, pomodoros: focusStatistics?.todayPomodoros || 0, hours: (focusStatistics?.todayMinutes || 0) / 60, habitCompletionRate: habitStatistics?.today.rate ?? null },
      week: { completedCards: taskStatistics?.weekCompletedCards || 0, pomodoros: focusStatistics?.weekPomodoros || 0, hours: (focusStatistics?.weekMinutes || 0) / 60, habitCompletionRate: habitStatistics?.week.rate ?? null },
      month: { completedCards: taskStatistics?.monthCompletedCards || 0, pomodoros: focusStatistics?.monthPomodoros || 0, hours: (focusStatistics?.monthMinutes || 0) / 60, habitCompletionRate: habitStatistics?.month.rate ?? null },
      year: { completedCards: taskStatistics?.yearCompletedCards || 0, pomodoros: focusStatistics?.yearPomodoros || 0, hours: (focusStatistics?.yearMinutes || 0) / 60, habitCompletionRate: habitStatistics?.year.rate ?? null }
    }
  }, [focusStatistics, habitStatistics, taskStatistics, view])
  const systemInboxBoard = useMemo(() => state?.boards.find((board) => board.id === INBOX_BOARD_ID) || null, [state?.boards])
  const displayedInboxBoard = useMemo<Board | null>(() => systemInboxBoard && state ? {
    ...systemInboxBoard,
    filter: {
      waiting: state.inboxSettings.waiting, staged: state.inboxSettings.staged,
      in_progress: state.inboxSettings.in_progress, done: state.inboxSettings.done,
      abandoned: state.inboxSettings.abandoned, deleted: false
    }
  } : null, [state, systemInboxBoard])
  useEffect(() => {
    if (view !== 'inbox' || !displayedInboxBoard) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void workspaceRepository.loadBoardStatistics([displayedInboxBoard.id])
        .then((statistics) => { if (!cancelled) setSystemInboxStatistics(statistics[displayedInboxBoard.id] || null) })
        .catch((error) => console.error('加载收件箱统计失败', error))
    }, 60)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [displayedInboxBoard?.id, inboxStatisticsVersion, view])
  const inboxVisibleCount = systemInboxStatistics?.cardCount ?? state?.boardCardCounts?.[INBOX_BOARD_ID] ?? displayedInboxBoard?.cards.length ?? 0
  const locationReveal = useMemo(() => {
    if (!state || locatedSearchResult?.type !== 'card') return null
    const board = boardsById.get(boardIdByCardId.get(locatedSearchResult.id) || '')
    const card = cardsById.get(locatedSearchResult.id)
    if (!board || !card || card.status === 'deleted') return null
    const ancestorIds: string[] = []
    const visited = new Set<string>([card.id])
    let root = card
    while (root.parentId && !visited.has(root.parentId)) {
      visited.add(root.parentId)
      ancestorIds.push(root.parentId)
      const parent = cardsById.get(root.parentId)
      if (!parent) break
      root = parent
    }
    return {
      boardId: board.id,
      projectId: board.projectId,
      cardTitle: localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title),
      cardKind: card.kind,
      ancestorIds,
      rootStatus: cardFilterStatus(state, root, now)
    }
  }, [boardIdByCardId, boardsById, cardsById, locatedSearchResult, now, state])
  const regularVisibleBoards = useMemo(() => {
    if (view !== 'boards') return []
    const projectBoards = contentProjectId ? activeBoardsByProjectId.get(contentProjectId) || []
      : [...activeBoardsByProjectId.values()].flat()
    return projectBoards.filter((board) => !isProjectInboxBoardId(board.id)
      || state?.tagViewSettings[board.projectId]?.projectInboxVisible !== false
      // Locating is a temporary reveal, not a settings mutation. A hidden
      // project inbox must still surface long enough to show its target card;
      // ending location immediately restores the saved visibility setting.
      || board.id === locationReveal?.boardId).map((board) => {
      const locatedCard = board.id === locationReveal?.boardId && locatedSearchResult?.type === 'card'
        ? cardsById.get(locatedSearchResult.id) : undefined
      const cards = locatedCard && !board.cards.some((card) => card.id === locatedCard.id)
        ? [...board.cards, locatedCard] : board.cards
      return {
        ...(board.id === locationReveal?.boardId ? { ...board, filter: { ...board.filter, [locationReveal.rootStatus]: true } } : board),
        cards: cards.filter((card) => isCardVisible(card, cardsById)
          || Boolean(locatedSearchResult?.type === 'card' && (card.id === locatedSearchResult.id || locationReveal?.ancestorIds.includes(card.id))))
      }
    })
  }, [activeBoardsByProjectId, cardsById, contentProjectId, locatedSearchResult, locationReveal, state?.tagViewSettings, view, workspaceVersion])
  const storedActiveProjectTagViews = contentProjectId ? state?.tagViewSettings[contentProjectId] : undefined
  const selectedActiveViewId = contentProjectId && Object.prototype.hasOwnProperty.call(activeViewIds, contentProjectId)
    ? activeViewIds[contentProjectId]
    : storedActiveProjectTagViews?.activeViewId
  const effectiveActiveProjectTagViews = useMemo(() => storedActiveProjectTagViews
    ? { ...storedActiveProjectTagViews, activeViewId: selectedActiveViewId ?? null }
    : undefined, [selectedActiveViewId, storedActiveProjectTagViews])
  const activeProjectTagViews = useMemo(() => locationReveal?.projectId === contentProjectId && effectiveActiveProjectTagViews
    ? { ...effectiveActiveProjectTagViews, activeViewId: locationReveal.cardKind === 'note' ? NOTES_VIEW_ID : null }
    : effectiveActiveProjectTagViews, [contentProjectId, effectiveActiveProjectTagViews, locationReveal?.cardKind, locationReveal?.projectId])
  const isStatusViewActive = Boolean(contentProjectId && activeProjectTagViews?.activeViewId === STATUS_VIEW_ID)
  const isNotesViewActive = Boolean(view === 'boards' && contentProjectId && activeProjectTagViews?.activeViewId === NOTES_VIEW_ID)
  const activeTagViewConfig = activeProjectTagViews?.views.find((c) => c.id === activeProjectTagViews.activeViewId)
  const statusViewWaitingMergeRepeats = activeProjectTagViews?.statusViewWaitingMergeRepeats !== false
  cardPageQueryRef.current = (boardId, parentId) => {
    const current = stateRef.current
    if (!current) return undefined
    const parent = parentId ? cardsById.get(parentId) : undefined
    const filter = parent
      ? current.pageFilterSettings.childDisplaySettings[parent.id] || (parent.repeatEnabled ? REPEAT_CHILD_DEFAULT_FILTER : DEFAULT_FILTER)
      : boardId === INBOX_BOARD_ID ? current.inboxSettings
        : current.boards.find((board) => board.id === boardId)?.filter || DEFAULT_FILTER
    // Notes view is an outline of every active note/directory in the kanban.
    // Task-view status filters must not make the aggregate say that notes
    // exist while the note query returns an empty page (most visibly in the
    // project inbox). Notes still retain their shared execution status; it is
    // simply not a visibility dimension on this surface.
    const allStatuses: BoardCardPageQuery['statuses'] = ['waiting', 'staged', 'in_progress', 'done', 'abandoned']
    const statuses = isNotesViewActive
      ? allStatuses
      : parent
        ? childPageStatuses(filter, parent)
        : allStatuses.filter((status) => filter[status] !== false)
    return {
      statuses,
      cardTypes: isNotesViewActive ? ['note', 'directory'] : ['task', 'directory', 'recurrence_rule'],
      now: databaseQueryNow
    }
  }
  const projectCardPageScope = view === 'boards' && contentProjectId && !isStatusViewActive && !activeTagViewConfig
    ? `${contentProjectId}:${isNotesViewActive ? 'notes' : 'tasks'}` : null
  const previousProjectCardPageScopeRef = useRef<string | null>(null)
  useEffect(() => {
    if (!projectCardPageScope || previousProjectCardPageScopeRef.current === projectCardPageScope) return
    previousProjectCardPageScopeRef.current = projectCardPageScope
    setState((current) => {
      if (!current) return current
      const boardIds = current.boards.filter((board) => board.projectId === contentProjectId && board.status === 'active').map((board) => board.id)
      for (const boardId of boardIds) boardRequests.current.invalidate(boardId)
      const excluded = new Set(boardIds)
      return {
        ...current,
        deferredBoardIds: [...new Set([...(current.deferredBoardIds || []), ...boardIds])],
        boardPageCursors: Object.fromEntries(Object.entries(current.boardPageCursors || {}).filter(([boardId]) => !excluded.has(boardId)))
      }
    })
  }, [contentProjectId, projectCardPageScope])
  const inboxCardPageScope = view === 'inbox' && state
    ? JSON.stringify((['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const).filter((status) => state.inboxSettings[status] !== false))
    : null
  const previousInboxCardPageScopeRef = useRef<string | null>(null)
  useEffect(() => {
    if (!inboxCardPageScope || previousInboxCardPageScopeRef.current === inboxCardPageScope) return
    previousInboxCardPageScopeRef.current = inboxCardPageScope
    boardRequests.current.invalidate(INBOX_BOARD_ID)
    setState((current) => current ? {
      ...current,
      deferredBoardIds: [...new Set([...(current.deferredBoardIds || []), INBOX_BOARD_ID])],
      boardPageCursors: Object.fromEntries(Object.entries(current.boardPageCursors || {}).filter(([boardId]) => boardId !== INBOX_BOARD_ID))
    } : current)
  }, [inboxCardPageScope])
  useEffect(() => {
    const generation = statusQueryGenerationRef.current + 1
    statusQueryGenerationRef.current = generation
    const scopeKey = isStatusViewActive && contentProjectId ? contentProjectId : null
    const refreshInPlace = scopeKey !== null && statusQueryScopeRef.current === scopeKey
    statusQueryScopeRef.current = scopeKey
    if (!refreshInPlace) {
      setDatabaseStatusCards([])
      setDatabaseStatusCounts({ waiting: 0, staged: 0, in_progress: 0, done: 0, abandoned: 0 })
      statusPlacementRef.current.clear()
    }
    setDatabaseStatusCursor(null)
    statusCursorRef.current = null
    setDatabaseStatusLoading(false)
    statusLoadingRef.current = false
    if (!isStatusViewActive || !contentProjectId) return
    const query: ProjectStatusCardQuery = {
      projectId: contentProjectId,
      now: databaseQueryNow,
      mergeWaitingRepeats: statusViewWaitingMergeRepeats
    }
    let cancelled = false
    const load = (cursor: GlobalCardPageCursor | null): void => {
      if (statusLoadingRef.current) return
      statusLoadingRef.current = true
      setDatabaseStatusLoading(true)
      void workspaceRepository.loadProjectStatusCards(query, cursor, 120).then(async (page) => {
        if (cancelled || generation !== statusQueryGenerationRef.current) return
        const executionIds = page.cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
        const contextParts = await Promise.all(executionContextBatches(executionIds)
          .map((ids) => workspaceRepository.loadCardExecutionContexts(ids)))
        if (cancelled || generation !== statusQueryGenerationRef.current) return
        const contexts = Object.assign({}, ...contextParts) as Record<string, CardExecutionContext>
        // Never publish a status-page row before its authoritative execution
        // facts are ready. A compact row cannot see an unloaded predecessor,
        // so painting it first can falsely advertise a waiting recurrence
        // instance as executable until the user clicks it.
        for (const cardId of executionIds) statusPlacementRef.current.delete(cardId)
        setExactExecutionContextsById((current) => replaceExecutionContexts(current, executionIds, contexts))
        setDatabaseStatusCards((current) => {
          const byId = new Map(current.map((card) => [card.id, card]))
          page.cards.forEach((card) => {
            const existing = byId.get(card.id)
            if (!existing || (card.recordVersion || 0) >= (existing.recordVersion || 0)) byId.set(card.id, card)
          })
          return [...byId.values()]
        })
        if (!cursor && page.statusCounts) setDatabaseStatusCounts(page.statusCounts)
        if (!cursor && refreshInPlace) statusPlacementRef.current.clear()
        setDatabaseStatusCursor(page.nextCursor)
        statusCursorRef.current = page.nextCursor
      }).catch((error) => console.error('加载状态视图卡片失败', error)).finally(() => {
        if (cancelled || generation !== statusQueryGenerationRef.current) return
        statusLoadingRef.current = false
        setDatabaseStatusLoading(false)
      })
    }
    load(null)
    const loadMore = (): void => {
      const cursor = statusCursorRef.current
      if (cursor) load(cursor)
    }
    statusLoadMoreRef.current = loadMore
    statusCountRefreshRef.current = () => {
      if (statusCountRefreshTimerRef.current !== null) window.clearTimeout(statusCountRefreshTimerRef.current)
      statusCountRefreshTimerRef.current = window.setTimeout(() => {
        statusCountRefreshTimerRef.current = null
        void workspaceRepository.loadProjectStatusCards(query, null, 1).then((page) => {
          if (!cancelled && generation === statusQueryGenerationRef.current && page.statusCounts) setDatabaseStatusCounts(page.statusCounts)
        }).catch((error) => console.error('刷新状态视图计数失败', error))
      }, 80)
    }
    return () => {
      cancelled = true
      if (statusCountRefreshTimerRef.current !== null) window.clearTimeout(statusCountRefreshTimerRef.current)
      statusCountRefreshTimerRef.current = null
      statusLoadMoreRef.current = null
      statusCountRefreshRef.current = null
    }
  }, [contentProjectId, databaseQueryNow, isStatusViewActive, statusViewWaitingMergeRepeats])
  useEffect(() => {
    const generation = tagViewQueryGenerationRef.current + 1
    tagViewQueryGenerationRef.current = generation
    setDatabaseTagViewCards((current) => current.length ? [] : current)
    setDatabaseTagViewCursor((current) => current === null ? current : null)
    tagViewCursorRef.current = null
    tagViewLoadingRef.current = false
    if (view !== 'boards' || !contentProjectId || !activeTagViewConfig) return
    const statuses = (['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const)
      .filter((status) => activeTagViewConfig.statuses[status] !== false)
    const query: ProjectStatusCardQuery = {
      projectId: contentProjectId,
      now: databaseQueryNow,
      mergeWaitingRepeats: false,
      statuses,
      cardTypes: ['task', 'directory', 'recurrence_rule']
    }
    let cancelled = false
    const load = (cursor: GlobalCardPageCursor | null): void => {
      if (tagViewLoadingRef.current) return
      tagViewLoadingRef.current = true
      void workspaceRepository.loadProjectStatusCards(query, cursor, 120).then(async (page) => {
        if (cancelled || generation !== tagViewQueryGenerationRef.current) return
        const executionIds = page.cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
        const contextParts = await Promise.all(executionContextBatches(executionIds)
          .map((ids) => workspaceRepository.loadCardExecutionContexts(ids)))
        if (cancelled || generation !== tagViewQueryGenerationRef.current) return
        const contexts = Object.assign({}, ...contextParts) as Record<string, CardExecutionContext>
        for (const cardId of executionIds) statusPlacementRef.current.delete(cardId)
        setExactExecutionContextsById((current) => replaceExecutionContexts(current, executionIds, contexts))
        setDatabaseTagViewCards((current) => {
          const byId = new Map(current.map((card) => [card.id, card]))
          for (const card of page.cards) byId.set(card.id, card)
          return [...byId.values()]
        })
        setDatabaseTagViewCursor(page.nextCursor)
        tagViewCursorRef.current = page.nextCursor
      }).catch((error) => console.error('加载标签视图卡片失败', error)).finally(() => {
        if (!cancelled && generation === tagViewQueryGenerationRef.current) tagViewLoadingRef.current = false
      })
    }
    load(null)
    tagViewLoadMoreRef.current = () => {
      if (tagViewCursorRef.current) load(tagViewCursorRef.current)
    }
    return () => {
      cancelled = true
      tagViewLoadMoreRef.current = null
    }
  }, [activeTagViewConfig, contentProjectId, databaseQueryNow, view, workspaceVersion])
  useEffect(() => {
    const refreshStatusEntities = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../shared/types').RemoteEntityChange[]>).detail || []
      const changedCardIds = new Set(changes.filter((change) => change.entityType === 'card').map((change) => change.entityId))
      const changedBoardIds = new Set(changes.flatMap((change) => change.entityType === 'board'
        ? [change.entityId]
        : change.boardId ? [change.boardId] : []))
      refreshAffectedExecutionContexts(changedCardIds, changedBoardIds)
      if (changedCardIds.size || changedBoardIds.size) statusCountRefreshRef.current?.()
      const deletedIds = new Set(changes.filter((change) => change.entityType === 'card' && change.operation === 'delete')
        .map((change) => change.entityId))
      if (deletedIds.size) {
        setDatabaseStatusCards((current) => current.filter((card) => !deletedIds.has(card.id)))
        setDatabaseTagViewCards((current) => current.filter((card) => !deletedIds.has(card.id)))
        setExactExecutionContextsById((current) => Object.fromEntries(
          Object.entries(current).filter(([id]) => !deletedIds.has(id))
        ))
        for (const id of deletedIds) statusPlacementRef.current.delete(id)
      }
    }
    const applyCommittedCards = (event: Event): void => {
      const cards = (event as CustomEvent<BoardCard[]>).detail || []
      if (!cards.length) return
      const incoming = new Map(cards.map((card) => [card.id, card]))
      if (statusQueryScopeRef.current) setDatabaseStatusCards((current) => current.map((card) => {
        const latest = incoming.get(card.id)
        return latest && (latest.recordVersion || 0) >= (card.recordVersion || 0) ? latest : card
      }))
      setDatabaseTagViewCards((current) => current.map((card) => {
        const latest = incoming.get(card.id)
        return latest && (latest.recordVersion || 0) >= (card.recordVersion || 0) ? latest : card
      }))
      setEditingCard((current) => {
        if (!current) return current
        const latest = incoming.get(current.id)
        // Equal-version refreshes can be the authoritative pre-write read for
        // a structural edit. They must not erase the editor's optimistic draft.
        return latest && (latest.recordVersion || 0) > (current.recordVersion || 0) ? latest : current
      })
    }
    window.addEventListener('yishankanban:entities-changed', refreshStatusEntities)
    window.addEventListener('yishankanban:card-entities-refreshed', applyCommittedCards)
    return () => {
      window.removeEventListener('yishankanban:entities-changed', refreshStatusEntities)
      window.removeEventListener('yishankanban:card-entities-refreshed', applyCommittedCards)
    }
  }, [refreshAffectedExecutionContexts])
  const visibleBoards = useMemo(() => {
    if (view !== 'boards') return []
    if (!state || !contentProjectId) return regularVisibleBoards
    if (activeProjectTagViews?.activeViewId === NOTES_VIEW_ID) {
      return state.boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && board.projectId === contentProjectId)
        .filter((board) => !isProjectInboxBoardId(board.id) || activeProjectTagViews.projectInboxVisible !== false)
        .sort((left, right) => left.sort - right.sort).map((board) => ({
        ...board,
        cards: board.cards.filter((card) => (card.kind === 'note' || card.cardType === 'directory')
          && (isCardVisible(card, cardsById)
            || Boolean(locatedSearchResult?.type === 'card' && (card.id === locatedSearchResult.id || locationReveal?.ancestorIds.includes(card.id)))))
      }))
    }
    if (activeProjectTagViews?.activeViewId === STATUS_VIEW_ID) {
      const statusTitles: Record<(typeof STATUS_VIEW_STATUSES)[number], string> = {
        staged: localize('将来某时', 'Someday'), in_progress: localize('进行中', 'In progress'),
        done: localize('已完成', 'Completed'), abandoned: localize('已暂停', 'Paused'), waiting: localize('等待中', 'Waiting')
      }
      const statusColors: Record<(typeof STATUS_VIEW_STATUSES)[number], string> = {
        staged: '#8b82b8', in_progress: '#25ae9f', done: '#69a779', abandoned: '#8a8f8c', waiting: '#d6a348'
      }
      const projectCards = databaseStatusCards
        // The status SQL already evaluates effective lifecycle and completed
        // ancestors against the complete database hierarchy. Rechecking it
        // against the renderer's intentionally partial index can only hide a
        // valid child when its parent is unloaded or stale.
        .filter((card) => card.status !== 'deleted' && !card.isDirectory)
      // Single pass grouping instead of one filter per status (was O(statuses × n)).
      const cardsByStatus = new Map<keyof BoardFilter, BoardCard[]>()
      for (const card of projectCards) {
        const feedbackStatus = statusFeedback[card.id]
        const cachedPlacement = statusPlacementRef.current.get(card.id)
        // Placement belongs to the bounded SQLite result plus its exact
        // execution facts. Task-view residency must never change this result.
        let status: keyof BoardFilter
        if (feedbackStatus) status = feedbackStatus
        else if (isCardStatusPlacementReusable(cachedPlacement, card, blockerNow)) status = cachedPlacement.displayStatus
        else {
          const exact = exactExecutionContextsById[card.id]
          status = exact && card.status === 'in_progress'
            ? cardExecutionPresentation(state, card, exact, blockerNow).displayStatus
            : cardFilterStatus(state, card)
          statusPlacementRef.current.set(card.id, { executionStatus: card.status, displayStatus: status, evaluatedAt: blockerNow })
        }
        const bucket = cardsByStatus.get(status)
        if (bucket) bucket.push(card)
        else cardsByStatus.set(status, [card])
      }
      const generatedBoards = STATUS_VIEW_STATUSES.map((status, index): Board => {
        const boardId = `${STATUS_VIEW_ID}:${contentProjectId}:${status}`
        const statusCards = cardsByStatus.get(status) || []
        return {
          id: boardId, projectId: contentProjectId, status: 'active', statusChangedAt: null,
          title: statusTitles[status], titleAutoGenerated: true, color: statusColors[status], sort: index,
          height: activeProjectTagViews.statusViewBoardHeights?.[boardId] ?? null,
          executionMode: 'parallel',
          focusMinutes: 0, pomodoroCount: 0,
          filter: {
            waiting: status === 'waiting', staged: status === 'staged',
            in_progress: status === 'in_progress', done: status === 'done', abandoned: status === 'abandoned', deleted: false
          },
          cards: status === 'waiting' && activeProjectTagViews.statusViewWaitingMergeRepeats !== false
            ? mergeRepeatedCards(statusCards)
            : statusCards
        }
      })
      const order = new Map((activeProjectTagViews.statusViewBoardOrder || []).map((boardId, index) => [boardId, index]))
      return generatedBoards.sort((left, right) => {
        const leftOrder = order.get(left.id)
        const rightOrder = order.get(right.id)
        if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder
        if (leftOrder !== undefined) return -1
        if (rightOrder !== undefined) return 1
        return left.sort - right.sort
      }).map((board, sort) => ({ ...board, sort }))
    }
    if (!activeTagViewConfig) return regularVisibleBoards.map((board) => ({
      ...board,
      // Notes have their own structural surface. Task view only exposes them
      // through the task's related-notes section.
      cards: board.cards.filter((card) => card.kind !== 'note' && card.cardType !== 'note')
    }))
    const categories = activeTagViewConfig.categoryTagIds
      .map((categoryId) => activeTags.find((tag) => tag.id === categoryId))
      .filter((tag): tag is NonNullable<typeof tag> => Boolean(tag))
    if (categories.length !== activeTagViewConfig.categoryTagIds.length) return regularVisibleBoards
    const descendantCache = new Map<string, Set<string>>()
    const descendantIds = (rootId: string): Set<string> => {
      const cached = descendantCache.get(rootId)
      if (cached) return cached
      const result = new Set<string>()
      const visit = (tagId: string): void => {
        if (result.has(tagId)) return
        result.add(tagId)
        activeTags.filter((t) => t.parentId === tagId).forEach((t) => visit(t.id))
      }
      visit(rootId)
      descendantCache.set(rootId, result)
      return result
    }
    const dimensions = categories.map((category) => {
      const values = activeTags.filter((tag) => tag.parentId === category.id)
        .sort((left, right) => left.sort - right.sort || left.createdAt.localeCompare(right.createdAt))
      return {
        category,
        allValueIds: new Set(values.flatMap((tag) => [...descendantIds(tag.id)])),
        values: [null, ...values] as Array<CardTag | null>
      }
    })
    if (dimensions.some((dimension) => dimension.values.length <= 1)) return regularVisibleBoards
    // SQLite has already applied lifecycle, ancestry and derived-status
    // qualifications before paging. Group only this bounded result set by its
    // tag dimensions; do not rescan resident project kanbans here.
    const projectCards = databaseTagViewCards
    const combinations = dimensions.reduce<Array<Array<CardTag | null>>>((result, dimension) =>
      result.flatMap((combination) => dimension.values.map((value) => [...combination, value])), [[]])
    const combinationKey = (combination: Array<CardTag | null>): string => combination.map((value) => value?.id || 'unassigned').join('|')
    const cardsByCombination = new Map(combinations.map((combination) => [combinationKey(combination), [] as BoardCard[]]))
    // Assign every card to its matching combination buckets once. The old
    // implementation scanned every project card once per generated kanban,
    // which grew as cards × tag combinations × dimensions.
    for (const card of projectCards) {
      const options = dimensions.map((dimension) => {
        const matches = dimension.values.slice(1).flatMap((value) => value
          && card.tagIds.some((tagId) => descendantIds(value.id).has(tagId)) ? [value] : [])
        return matches.length ? matches : card.tagIds.some((tagId) => dimension.allValueIds.has(tagId)) ? [] : [null]
      })
      if (options.some((values) => values.length === 0)) continue
      const cardCombinations = options.reduce<Array<Array<CardTag | null>>>((result, values) =>
        result.flatMap((combination) => values.map((value) => [...combination, value])), [[]])
      for (const combination of cardCombinations) cardsByCombination.get(combinationKey(combination))?.push(card)
    }
    const generatedBoards = combinations.map((combination, index): Board => {
      const cards = cardsByCombination.get(combinationKey(combination)) || []
      const boardId = dimensions.length === 1
        ? `__tag_view__:${contentProjectId}:${combination[0]?.id || 'unassigned'}`
        : `__tag_view__:${contentProjectId}:combo:${combination.map((value) => encodeURIComponent(value?.id || 'unassigned')).join('|')}`
      const title = combination.map((value, dimensionIndex) => value
        ? localizeGeneratedName(value.title, value.titleAutoGenerated)
        : formatLocalized('无{category}标签', 'No {category} tag', {
          category: localizeGeneratedName(dimensions[dimensionIndex].category.title, dimensions[dimensionIndex].category.titleAutoGenerated)
        })).join(' · ')
      return {
        id: boardId, projectId: contentProjectId, status: 'active', statusChangedAt: null,
        title, titleAutoGenerated: true, color: COLORS[index % COLORS.length], sort: index,
        height: activeTagViewConfig.boardHeights[boardId] ?? null, executionMode: 'parallel',
        focusMinutes: 0, pomodoroCount: 0,
        filter: { ...activeTagViewConfig.statuses }, cards
      }
    })
    const order = new Map(activeTagViewConfig.boardOrder.map((boardId, index) => [boardId, index]))
    return generatedBoards.sort((left, right) => {
      const leftOrder = order.get(left.id)
      const rightOrder = order.get(right.id)
      if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder
      if (leftOrder !== undefined) return -1
      if (rightOrder !== undefined) return 1
      return left.sort - right.sort
    }).map((board, sort) => ({ ...board, sort }))
  }, [activeProjectTagViews, activeTagViewConfig, activeTags, blockerNow, cardsById, contentProjectId, databaseStatusCards, databaseTagViewCards, exactExecutionContextsById, regularVisibleBoards, state, statusFeedback, view])
  const isTagViewActive = Boolean(contentProjectId && activeTagViewConfig && activeTagViewConfig.categoryTagIds.length > 0
    && activeTagViewConfig.categoryTagIds.every((categoryId) => activeTags.some((tag) => tag.parentId === categoryId)))
  const visibleBoardLayoutKey = visibleBoards.map((b) => b.id).join('|')
  const boardsWithMoreCardPages = useMemo(() => new Set([
    ...(state?.deferredBoardIds || []),
    ...Object.entries(state?.boardPageCursors || {}).flatMap(([boardId, cursor]) => cursor ? [boardId] : []),
    ...(isStatusViewActive && contentProjectId && databaseStatusCursor
      ? STATUS_VIEW_STATUSES.map((status) => `${STATUS_VIEW_ID}:${contentProjectId}:${status}`)
      : []),
    ...(isTagViewActive && databaseTagViewCursor ? visibleBoards.map((board) => board.id) : [])
  ]), [contentProjectId, databaseStatusCursor, databaseTagViewCursor, isStatusViewActive, isTagViewActive, state?.boardPageCursors, state?.deferredBoardIds, visibleBoards])
  const visibleCardCountsByBoardId = useMemo(() => {
    const counts = { ...(state?.boardCardCounts || {}) }
    if (isStatusViewActive && contentProjectId) {
      for (const status of STATUS_VIEW_STATUSES) counts[`${STATUS_VIEW_ID}:${contentProjectId}:${status}`] = databaseStatusCounts[status]
    }
    return counts
  }, [contentProjectId, databaseStatusCounts, isStatusViewActive, state?.boardCardCounts])
  const visibleCollapsed = useMemo(() => {
    if (!locationReveal?.ancestorIds.length) return collapsed
    const next = new Set(collapsed)
    locationReveal.ancestorIds.forEach((id) => next.delete(id))
    return next
  }, [collapsed, locationReveal])
  const visibleChildDisplaySelections = useMemo(() => {
    if (!locationReveal?.ancestorIds.length) return childDisplaySelections
    const revealDisplay: ChildDisplay = {
      waiting: true, in_progress: true, done: true, staged: true, abandoned: true, deleted: false
    }
    return {
      ...childDisplaySelections,
      ...Object.fromEntries(locationReveal.ancestorIds.map((id) => [id, revealDisplay]))
    }
  }, [childDisplaySelections, locationReveal])

  const finishLocationReveal = useCallback((returnToSource: boolean): void => {
    const returnTarget = locationReturnTargetRef.current
    const locatedProjectId = locationReveal?.projectId || null
    locationReturnTargetRef.current = null
    setLocatedSearchResult(null)

    if (returnToSource && returnTarget) {
      setView(returnTarget.view)
      setActiveProjectId(returnTarget.activeProjectId)
      setActiveViewIds(returnTarget.activeViewIds)
      setSelectedTagId(returnTarget.selectedTagId)
      setSearchOpen(returnTarget.searchOpen)
      setState((current) => {
        if (!current) return current
        const tagViewSettings = Object.fromEntries(Object.entries(current.tagViewSettings).map(([projectId, settings]) => [
          projectId,
          Object.prototype.hasOwnProperty.call(returnTarget.storedActiveViewIds, projectId)
            ? { ...settings, activeViewId: returnTarget.storedActiveViewIds[projectId] }
            : settings
        ]))
        const changed = Object.fromEntries(Object.entries(tagViewSettings).filter(([projectId, settings]) => current.tagViewSettings[projectId] !== settings))
        if (Object.keys(changed).length) void workspaceRepository.patchViewSettings(changed).catch((error) => console.error('恢复定位前视图失败', error))
        return { ...current, lastProjectId: returnTarget.activeProjectId, tagViewSettings }
      })
      void workspaceRepository.saveNavigation(returnTarget.activeProjectId, returnTarget.view).catch((error) => console.error('恢复定位前导航失败', error))
      return
    }

    if (!locatedProjectId) return
    setView('boards')
    setActiveProjectId(locatedProjectId)
    const locatedViewId = locationReveal?.cardKind === 'note' ? NOTES_VIEW_ID : null
    setActiveViewIds((current) => ({ ...current, [locatedProjectId]: locatedViewId }))
    setSearchOpen(false)
    setState((current) => {
      if (!current) return current
      const currentSettings = current.tagViewSettings[locatedProjectId]
      const tagViewSettings = currentSettings
        ? { ...current.tagViewSettings, [locatedProjectId]: { ...currentSettings, activeViewId: locatedViewId } }
        : current.tagViewSettings
      if (tagViewSettings !== current.tagViewSettings) {
        void workspaceRepository.patchViewSettings({ [locatedProjectId]: tagViewSettings[locatedProjectId] }).catch((error) => console.error('保存定位后的任务视图失败', error))
      }
      return { ...current, lastProjectId: locatedProjectId, tagViewSettings }
    })
    void workspaceRepository.saveNavigation(locatedProjectId, 'boards').catch((error) => console.error('保存定位后的导航失败', error))
  }, [locationReveal?.cardKind, locationReveal?.projectId, setSelectedTagId])

  useEffect(() => {
    if (!locatedSearchResult) locationReturnTargetRef.current = null
  }, [locatedSearchResult])

  const finishDataManagementLocation = useCallback((returnToSource: boolean): void => {
    const returnTarget = dataManagementReturnTargetRef.current
    dataManagementReturnTargetRef.current = null
    setDataManagementLocateTarget(null)
    if (!returnToSource || !returnTarget) return
    setView(returnTarget.view)
    setActiveProjectId(returnTarget.activeProjectId)
    setActiveViewIds(returnTarget.activeViewIds)
    setSelectedTagId(returnTarget.selectedTagId)
    setSearchOpen(returnTarget.searchOpen)
    setState((current) => {
      if (!current) return current
      const tagViewSettings = Object.fromEntries(Object.entries(current.tagViewSettings).map(([projectId, settings]) => [
        projectId,
        Object.prototype.hasOwnProperty.call(returnTarget.storedActiveViewIds, projectId)
          ? { ...settings, activeViewId: returnTarget.storedActiveViewIds[projectId] }
          : settings
      ]))
      const changed = Object.fromEntries(Object.entries(tagViewSettings).filter(([projectId, settings]) => current.tagViewSettings[projectId] !== settings))
      if (Object.keys(changed).length) void workspaceRepository.patchViewSettings(changed).catch((error) => console.error('恢复搜索前位置失败', error))
      return { ...current, lastProjectId: returnTarget.activeProjectId, tagViewSettings }
    })
    void workspaceRepository.saveNavigation(returnTarget.activeProjectId, returnTarget.view).catch((error) => console.error('恢复搜索前导航失败', error))
  }, [setSelectedTagId])

  useEffect(() => {
    if (!locationReveal) return
    const exitOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      finishLocationReveal(true)
    }
    window.addEventListener('keydown', exitOnEscape)
    return () => window.removeEventListener('keydown', exitOnEscape)
  }, [finishLocationReveal, locationReveal])
  useEffect(() => {
    if (!dataManagementLocateTarget) return
    const exitOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      finishDataManagementLocation(true)
    }
    window.addEventListener('keydown', exitOnEscape)
    return () => window.removeEventListener('keydown', exitOnEscape)
  }, [dataManagementLocateTarget, finishDataManagementLocation])
  const selectedProject = activeProjectId ? activeProjects.find((p) => p.id === activeProjectId) || null : null
  const activeProjectBoardIdsKey = useMemo(() => selectedProject ? state?.boards
    .filter((board) => board.projectId === selectedProject.id && board.status === 'active')
    .map((board) => board.id).sort().join('|') || '' : '', [selectedProject, state?.boards])
  useEffect(() => {
    let cancelled = false
    setActiveProjectBoardStatistics(null)
    const boardIds = activeProjectBoardIdsKey ? activeProjectBoardIdsKey.split('|') : []
    if (!selectedProject || !boardIds.length) {
      if (selectedProject) setActiveProjectBoardStatistics({})
      return
    }
    const batches = Array.from({ length: Math.ceil(boardIds.length / 500) }, (_, index) => boardIds.slice(index * 500, (index + 1) * 500))
    void Promise.all(batches.map((ids) => workspaceRepository.loadBoardStatistics(ids)))
      .then((pages) => {
        if (!cancelled) setActiveProjectBoardStatistics(Object.assign({}, ...pages))
      })
      .catch((error) => console.error('加载项目卡片统计失败', error))
    return () => { cancelled = true }
  }, [activeProjectBoardIdsKey, projectStatisticsVersion, selectedProject])
  const visibleProjectCardCount = useMemo(() => {
    if (view !== 'boards') return 0
    if (selectedProject) return activeProjectBoardStatistics
      ? Object.values(activeProjectBoardStatistics).reduce((total, statistics) => total + statistics.cardCount, 0)
      : (activeProjectBoardIdsKey ? activeProjectBoardIdsKey.split('|').reduce((total, boardId) => total + (state?.boardCardCounts?.[boardId] || 0), 0) : 0)
    const ids = new Set<string>()
    for (const board of visibleBoards) for (const card of board.cards) ids.add(card.id)
    return ids.size
  }, [activeProjectBoardIdsKey, activeProjectBoardStatistics, selectedProject, state?.boardCardCounts, view, visibleBoards])
  const selectedProjectFocusStats = useMemo(() => {
    if (view !== 'boards' || !selectedProject) return { minutes: 0, pomodoros: 0 }
    const boardIds = activeProjectBoardIdsKey ? activeProjectBoardIdsKey.split('|') : []
    const boardTotals = boardIds.reduce((totals, boardId) => {
      const board = state?.boards.find((candidate) => candidate.id === boardId)
      const statistics = activeProjectBoardStatistics?.[boardId]
      totals.minutes += (board?.focusMinutes || 0) + (statistics?.cardFocusMinutes || 0)
      totals.pomodoros += (board?.pomodoroCount || 0) + (statistics?.cardPomodoroCount || 0)
      return totals
    }, { minutes: 0, pomodoros: 0 })
    return {
      minutes: selectedProject.focusMinutes + boardTotals.minutes,
      pomodoros: selectedProject.pomodoroCount + boardTotals.pomodoros
    }
  }, [activeProjectBoardIdsKey, activeProjectBoardStatistics, selectedProject, state?.boards, view])
  const currentPageFocusKey = view === 'boards'
    ? `boards:${activeProjectId || 'none'}:${activeProjectTagViews?.activeViewId || 'main'}`
    : view === 'overdue' ? `overdue:${scheduleTabRef.current}` : view
  if (pageFilterSettings.pageFocusTargets !== pageFocusTargetsSourceRef.current) {
    pageFocusTargetsRef.current = pageFilterSettings.pageFocusTargets
    pageFocusTargetsSourceRef.current = pageFilterSettings.pageFocusTargets
  }
  const currentPageFocusTarget = pageFocusTargetsRef.current[currentPageFocusKey] || null
  const applyPageFocusSelection = useCallback((target: { type: 'board' | 'card'; id: string } | null): void => {
    for (const element of selectedPageElementsRef.current) {
      element.classList.remove('current-page-focus')
      element.removeAttribute('aria-current')
    }
    if (!target) {
      selectedPageElementsRef.current = []
      return
    }
    const selector = `[data-page-focus-type="${target.type}"][data-page-focus-id="${CSS.escape(target.id)}"]`
    const elements = Array.from(document.querySelectorAll<HTMLElement>(selector))
    for (const element of elements) {
      element.classList.add('current-page-focus')
      element.setAttribute('aria-current', 'true')
    }
    selectedPageElementsRef.current = elements
  }, [])
  const persistPageFocusTarget = useCallback((pageKey: string, target: { type: 'board' | 'card'; id: string } | null): void => {
    const targets = { ...pageFocusTargetsRef.current }
    if (target) targets[pageKey] = target
    else delete targets[pageKey]
    pageFocusTargetsRef.current = targets
    // Navigation state is intentionally kept out of the immutable business-state
    // update pipeline so selection never triggers undo, autosave, or a full render.
    void workspaceRepository.patchPageFocusTarget(pageKey, target).catch((error) => console.error('保存卡片选择失败', error))
  }, [])
  const selectCurrentPageFocusTarget = useCallback((type: 'board' | 'card', id: string): void => {
    const previous = pageFocusTargetsRef.current[currentPageFocusKey]
    if (previous?.type === type && previous.id === id) {
      // A located card can enter the DOM after its page-focus target was
      // persisted (for example the last todo in an asynchronously loaded note
      // task group). Re-apply the DOM selection when that card becomes visible.
      applyPageFocusSelection(previous)
      return
    }
    const target = { type, id }
    applyPageFocusSelection(target)
    persistPageFocusTarget(currentPageFocusKey, target)
    if (isNotesViewActive) setPageFocusRenderVersion((version) => version + 1)
  }, [applyPageFocusSelection, currentPageFocusKey, isNotesViewActive, persistPageFocusTarget])
  const clearCurrentPageFocusTarget = useCallback((): void => {
    if (!pageFocusTargetsRef.current[currentPageFocusKey]) return
    applyPageFocusSelection(null)
    persistPageFocusTarget(currentPageFocusKey, null)
    if (isNotesViewActive) setPageFocusRenderVersion((version) => version + 1)
  }, [applyPageFocusSelection, currentPageFocusKey, isNotesViewActive, persistPageFocusTarget])
  const handlePageFocusPointerDown = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    const target = event.target as Element
    const element = target.closest<HTMLElement>('[data-page-focus-type][data-page-focus-id]')
    if (element && event.currentTarget.contains(element)) {
      const type = element.dataset.pageFocusType
      const id = element.dataset.pageFocusId
      if ((type === 'board' || type === 'card') && id) {
        // Card title/content actions run after this capture handler. Preserve
        // whether the card was already selected before this pointer press so
        // those areas can use the first press for selection only. Explicit
        // action buttons remain immediate and ignore this marker.
        if (type === 'card') element.dataset.pageFocusWasSelected = element.classList.contains('current-page-focus') ? 'true' : 'false'
        selectCurrentPageFocusTarget(type, id)
      }
      return
    }
    // Only blank space in the current card canvas clears selection. Project
    // tabs, navigation, toolbars, filters and explicit controls preserve it.
    const isInteractive = Boolean(target.closest('button, input, select, textarea, a, [role="button"], [role="menu"]'))
    if (!isInteractive && ((view === 'boards' && target.closest('.boards-stage'))
      || (view === 'inbox' && target.closest('.inbox-content-shell')))) clearCurrentPageFocusTarget()
  }, [clearCurrentPageFocusTarget, selectCurrentPageFocusTarget, view])

  useLayoutEffect(() => {
    applyPageFocusSelection(pageFocusTargetsRef.current[currentPageFocusKey] || null)
  }, [applyPageFocusSelection, currentPageFocusKey, visibleBoards, view])
  const shortcuts = { ...DEFAULT_SHORTCUTS, ...(state?.shortcuts || {}) }
  useEffect(() => {
    if (view !== 'boards' || locatedSearchResult?.type !== 'card') return
    const card = cardsById.get(locatedSearchResult.id)
    if (!card) return
    const isNote = card.kind === 'note' || card.cardType === 'note'
    // Reference navigation changes the project/view before this effect runs.
    // Select the located entity only after its matching task/Notes surface is
    // active so the persisted page-focus key belongs to the destination view.
    if (isNote !== isNotesViewActive) return
    selectCurrentPageFocusTarget('card', card.id)
    if (locatedSearchResult.returnable === false) setLocatedSearchResult(null)
  }, [cardsById, isNotesViewActive, locatedSearchResult, selectCurrentPageFocusTarget, view])
  const selectLocatedCardWhenVisible = useCallback((cardId: string): void => {
    selectCurrentPageFocusTarget('card', cardId)
  }, [selectCurrentPageFocusTarget])
  useBoardsViewport({ boardsViewportRef, view, activeProjectId, boardColumns: state?.displaySettings.boardColumns, boardWidth: state?.displaySettings.boardWidth, visibleBoardLayoutKey, locatedSearchResult: isNotesViewActive ? null : locatedSearchResult, setLocatedSearchResult, setHasMoreBoardsRight, setHasMoreBoardsBelow,
    onLocatedCardVisible: selectLocatedCardWhenVisible })

  const registerStatusFeedback = useCallback((cardId: string, previousStatus: keyof BoardFilter): void => {
    const existingTimer = statusFeedbackTimersRef.current.get(cardId)
    if (existingTimer !== undefined) window.clearTimeout(existingTimer)
    setStatusFeedback((current) => ({ ...current, [cardId]: previousStatus }))
    const timer = window.setTimeout(() => {
      statusFeedbackTimersRef.current.delete(cardId)
      setStatusFeedback((current) => {
        if (!Object.prototype.hasOwnProperty.call(current, cardId)) return current
        const next = { ...current }
        delete next[cardId]
        return next
      })
    }, 900)
    statusFeedbackTimersRef.current.set(cardId, timer)
  }, [])

  useEffect(() => () => {
    statusFeedbackTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    statusFeedbackTimersRef.current.clear()
  }, [])

  const ops = useBoardAppOperations({ state, setState, purchaseStatus, activeProjectId, activeProjects, activeTags, activeTagViewConfig, allCards, cardsById, boardsById, boardIdByCardId, cardIndexById, childrenByParentId, selectedTagId, dragCardId, dragCardTargetId, dragCardTargetBoardId, themeEditor, editingCard, editingBoard, setEditingCard, setEditingCardAnchor, setEditingBoard, setInlineEditingCardField, setInlineEditingCardId, setInlineEditingBoardId, setCollapsed, setChildDisplaySelections, setSelectedTagId, setProjectManagerOpen, setActiveProjectId, setActiveViewIds, setDragBoardId, setDragBoardTargetId, setFilterBoardId, setDragCardId, setDragCardTargetId, setDragCardTargetBoardId, setNow, setStorageSwitching, setView, setBoardDisplaySelections, setThemeEditor, setSearchOpen, setLocatedSearchResult: setLocatedSearchResultWithReturn, locateDataManagementResult, onCardStatusChanged: registerStatusFeedback, onCardHierarchyChanged: invalidateChildPages, clearOperationHistory, markSnapshotIgnoredNext, showNotice, showCardCompletionNotice, showImportantNotice, dragBoardIdRef, dragBoardTargetIdRef, cardFilterStatus })
  const { updateBoard, setBoardExecutionMode, setBoardHeight, setBoardHeightMode, updateCard, setRepeatPaused, completeRepeatOccurrence, openNewCard, convertCardKind, addCardsBatch, openCardEditor, closeCardEditor, addBoard, addInboxCard, saveBoard, addProject, selectActiveProject, renameProject, setProjectDeleted, archiveProject, reorderProjects, reorderBoards, previewBoardOrder, dropBoard, finishBoardDrag, setBoardStatus, restoreProject, permanentlyDelete, toggleCollapse, setChildDisplaySelection, addTag, renameTag, deleteTag, reorderTags, confirmCardCanStart, cycleCardStatus, moveCard, moveNote, moveCardInTagView, startCardDrag, previewCardPosition, startFocus, startBoardFocus, startProjectFocus, startGlobalFocus, pauseFocus, stopFocus, selectDatabase, locateCardInProject, openSearchResult, openThemeEditor, updateThemeEditorPalette, cancelThemeEditor, saveThemeEditor, deleteTheme } = ops
  useEffect(() => window.api.onReminderOpenCard((cardId) => { void locateCardInProject(cardId) }), [locateCardInProject])
  useEffect(() => {
    if (!state) return
    const visitedAt = Date.now()
    let destination: VisitHistoryDestination
    if (view === 'boards' && activeProjectId) {
      const project = projectsById.get(activeProjectId)
      if (!project) return
      const selectedCard = currentPageFocusTarget?.type === 'card'
        ? cardsById.get(currentPageFocusTarget.id) : undefined
      // A note always belongs to Notes navigation, even when it was selected
      // from Task view or another project surface that happens to show notes.
      const note = selectedCard?.kind === 'note' || selectedCard?.cardType === 'note' ? selectedCard : undefined
      const projectViewId = note ? NOTES_VIEW_ID : activeProjectTagViews?.activeViewId || null
      const viewLabel = projectViewId === STATUS_VIEW_ID ? localize('状态视图', 'Status view')
        : projectViewId === NOTES_VIEW_ID ? localize('笔记', 'Notes')
          : activeTagViewConfig ? localizeGeneratedName(activeTagViewConfig.title, activeTagViewConfig.titleAutoGenerated)
            : localize('任务视图', 'Task view')
      const noteId = note?.id
      const noteLabel = note
        ? localizeGeneratedName(note.title || '无标题', note.titleAutoGenerated || !note.title)
        : localize('笔记', 'Note')
      const projectLabel = localizeGeneratedName(project.title, project.titleAutoGenerated)
      destination = {
        key: `boards:${activeProjectId}:${projectViewId || 'main'}:${noteId || ''}`,
        label: noteId ? `${projectLabel} > ${viewLabel} > ${noteLabel}` : `${projectLabel} > ${viewLabel}`,
        visitedAt, view, projectId: activeProjectId, projectViewId, noteId
      }
    } else {
      const labels: Record<Exclude<AppView, 'boards'>, string> = {
        inbox: localize('收件箱', 'Inbox'), now: localize('今天', 'Today'), flagged: localize('重要', 'Important'), overdue: localize('计划', 'Plan'),
        habits: localize('习惯', 'Habits'), tags: localize('Tag', 'Tags'), statistics: localize('统计', 'Statistics'), settings: localize('设置', 'Settings')
      }
      if (view === 'boards') return
      const tabLabel = view === 'overdue' ? scheduleActiveTab === 'calendar' ? localize('日历', 'Calendar')
        : scheduleActiveTab === 'schedule' ? localize('日程', 'Schedule') : localize('过期', 'Overdue') : undefined
      const calendarViewLabel = calendarView === 'today' ? localize('今天', 'Today')
        : calendarView === 'week' ? localize('本周', 'Week') : localize('本月', 'Month')
      const settingsLabels: Record<SettingsTab, string> = {
        data: localize('数据', 'Data'), display: localize('显示', 'Display'),
        shortcuts: localize('快捷键', 'Shortcuts'), card: localize('卡片', 'Cards'), system: localize('系统', 'System')
      }
      const settingsDetail = settingsLocation.tab === 'data'
        ? `${settingsLabels.data} > ${settingsLocation.dataTab === 'deleted' ? localize('已删除', 'Deleted') : localize('已归档', 'Archived')}`
        : settingsLabels[settingsLocation.tab]
      const selectedTag = view === 'tags' ? activeTags.find((tag) => tag.id === selectedTagId) : undefined
      const tagDetail = selectedTag ? localizeGeneratedName(selectedTag.title, selectedTag.titleAutoGenerated) : undefined
      const label = view === 'overdue' && scheduleActiveTab === 'calendar'
        ? `${labels.overdue} > ${tabLabel} > ${calendarViewLabel} > ${calendarHistoryDate}`
        : view === 'settings' ? `${labels.settings} > ${settingsDetail}`
          : view === 'tags' && tagDetail ? `${labels.tags} > ${tagDetail}`
          : tabLabel ? `${labels[view]} > ${tabLabel}` : labels[view]
      destination = {
        key: `${view}:${view === 'overdue' ? `${scheduleActiveTab}:${scheduleActiveTab === 'calendar' ? `${calendarView}:${calendarHistoryDate}` : ''}` : view === 'tags' ? selectedTagId || '' : view === 'settings' ? `${settingsLocation.tab}:${settingsLocation.dataTab || ''}` : ''}`,
        label, visitedAt, view,
        scheduleTab: view === 'overdue' ? scheduleActiveTab : undefined,
        calendarView: view === 'overdue' && scheduleActiveTab === 'calendar' ? calendarView : undefined,
        calendarDate: view === 'overdue' && scheduleActiveTab === 'calendar' ? calendarHistoryDate : undefined,
        selectedTagId: view === 'tags' ? selectedTagId : undefined,
        settingsLocation: view === 'settings' ? settingsLocation : undefined
      }
    }
    setVisitHistory((current) => {
      const next = [destination, ...current.filter((entry) => entry.key !== destination.key)].slice(0, 200)
      void workspaceRepository.saveVisitHistory(next).catch(() => undefined)
      return next
    })
  }, [activeProjectId, activeProjectTagViews?.activeViewId, activeTagViewConfig, activeTags, calendarHistoryDate, calendarView, cardsById, currentPageFocusTarget?.id, currentPageFocusTarget?.type, projectsById, scheduleActiveTab, selectedTagId, settingsLocation, state?.displaySettings.language, view])

  const openVisitHistoryEntry = useCallback((key: string): void => {
    const destination = visitHistory.find((entry) => entry.key === key)
    if (!destination) return
    if (projectFocusEnabled && destination.projectId && !projectFocusIds.has(destination.projectId)) {
      showImportantNotice(localize('该位置不在当前项目聚焦范围内', 'This location is outside the current project focus'))
      return
    }
    const openProjectDestination = (projectId: string, projectViewId: string | null): void => {
      setView('boards')
      setActiveProjectId(projectId)
      setActiveViewIds((current) => ({ ...current, [projectId]: projectViewId }))
      setState((current) => {
        if (!current) return current
        const previous = current.tagViewSettings[projectId] || {
          activeViewId: null, projectInboxVisible: true, taskViewPinned: true, statusViewPinned: true,
          notesViewPinned: true, notesShowArchived: false, notesHideEmptyContainers: false, views: [],
          statusViewBoardOrder: [], statusViewBoardHeights: {}, statusViewWaitingMergeRepeats: true
        }
        const nextSettings = { ...previous, activeViewId: projectViewId }
        void workspaceRepository.patchViewSettings({ [projectId]: nextSettings })
          .catch((error) => console.error('保存足迹项目视图失败', error))
        return {
          ...current,
          lastProjectId: projectId,
          tagViewSettings: { ...current.tagViewSettings, [projectId]: nextSettings }
        }
      })
      void workspaceRepository.saveNavigation(projectId, 'boards')
        .catch((error) => console.error('保存足迹导航失败', error))
    }
    if (destination.view === 'boards' && destination.projectId) {
      if (destination.noteId) {
        void workspaceRepository.loadCardContext(destination.noteId).then((context) => {
          const note = context?.board.cards.find((card) => card.id === destination.noteId)
          if (!context || !note || note.cardType !== 'note' && note.kind !== 'note') {
            showImportantNotice(localize('这篇笔记已不可访问', 'This note is no longer available'))
            return
          }
          const currentProjectId = context.board.projectId
          if (!projectsById.has(currentProjectId)) {
            showImportantNotice(localize('这篇笔记所在的项目已不可访问', 'The project containing this note is no longer available'))
            return
          }
          const { cards: contextCards, ...boardMetadata } = context.board
          const boardShell: BoardShell = {
            ...boardMetadata,
            cardCount: contextCards.length,
            rootCardCount: contextCards.filter((card) => !card.parentId).length
          }
          // The same note may already be resident as a query-only Today row.
          // Promote the destination context before leaving Today so its cleanup
          // cannot evict the note (or its kanban) after Notes view has selected
          // it. This is destination hydration, not a global-surface cache entry.
          for (const card of contextCards) {
            globalInjectedCardIdsRef.current.delete(card.id)
            globallyPromotedCardIdsRef.current.add(card.id)
          }
          globalInjectedBoardIdsRef.current.delete(context.board.id)
          globallyPromotedBoardIdsRef.current.add(context.board.id)
          mergeGlobalCardPage({ cards: contextCards, boards: [boardShell], total: contextCards.length, nextCursor: null }, false, true)
          // History navigation is absolute and persistent. Updating only the
          // transient active-view override lets project restoration race the
          // navigation back to Task view, especially after restart or when
          // returning from another project.
          const pageKey = `boards:${currentProjectId}:${NOTES_VIEW_ID}`
          persistPageFocusTarget(pageKey, { type: 'card', id: note.id })
          // Commit the authoritative destination context before changing the
          // global surface. Otherwise React may batch this merge with Today's
          // cache-eviction cleanup and briefly render Notes view with an empty
          // kanban, losing the controlled selection until another page load.
          window.requestAnimationFrame(() => {
            openProjectDestination(currentProjectId, NOTES_VIEW_ID)
            window.requestAnimationFrame(() => setPageFocusRenderVersion((version) => version + 1))
          })
        }).catch(() => showImportantNotice(localize('无法打开这篇笔记，请稍后重试', 'Could not open this note. Please try again.')))
        return
      }
      if (!projectsById.has(destination.projectId)) {
        showImportantNotice(localize('这个项目已不可访问', 'This project is no longer available'))
        return
      }
      openProjectDestination(destination.projectId, destination.projectViewId ?? null)
    } else {
      setView(destination.view)
      if (destination.scheduleTab) {
        setScheduleTab(destination.scheduleTab)
        if (destination.calendarView) updatePageFilterSettings({ calendarView: destination.calendarView })
        if (destination.calendarDate) {
          setCalendarHistoryDate(destination.calendarDate)
          setCalendarCursorRequest((current) => ({ date: destination.calendarDate as string, requestId: (current?.requestId || 0) + 1 }))
        }
      }
      if (destination.view === 'tags' && destination.selectedTagId !== undefined) setSelectedTagId(destination.selectedTagId)
      if (destination.view === 'settings' && destination.settingsLocation) setSettingsLocation(destination.settingsLocation)
    }
  }, [mergeGlobalCardPage, persistPageFocusTarget, projectFocusEnabled, projectFocusIds, projectsById, setScheduleTab, setSelectedTagId, showImportantNotice, updatePageFilterSettings, visitHistory])
  useEffect(() => {
    let requestGeneration = 0
    const navigate = (event: Event): void => {
      const target = (event as CustomEvent<ReferenceNavigationTarget>).detail
      if (!target) return
      const generation = ++requestGeneration
      void workspaceRepository.resolveReferenceTarget(target.targetType, target.targetId).then((location) => {
        if (generation !== requestGeneration) return
        if (!location) {
          showImportantNotice(localize('引用目标已不存在', 'The referenced item no longer exists'))
          return
        }
        if (location.blockId && location.noteId) requestBlockReveal(location.noteId, location.blockId)
        openSearchResult({
          id: location.cardId, type: 'card', title: location.title, content: location.content,
          lifecycle: location.lifecycle, projectId: location.projectId, boardId: location.boardId,
          cardStatus: null, cardKind: location.cardKind, updatedAt: null, navigable: location.navigable
        })
      }).catch(() => showImportantNotice(localize('暂时无法打开引用目标', 'The referenced item cannot be opened right now')))
    }
    window.addEventListener('yishankanban:navigate-reference', navigate)
    return () => { requestGeneration += 1; window.removeEventListener('yishankanban:navigate-reference', navigate) }
  }, [openSearchResult, showImportantNotice])
  const openRecentNote = useCallback(async (noteId: string): Promise<void> => {
    const active = captureWorkspaceGuard()
    window.dispatchEvent(new Event('yishankanban:flush-before-close'))
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
      await workspaceRepository.flushPendingWrites()
      if (!active()) return
      const location = await workspaceRepository.resolveReferenceTarget('note', noteId)
      if (!active()) return
      if (!location) {
        showImportantNotice(localize('引用目标已不存在', 'The referenced item no longer exists'))
        return
      }
      // The target may only exist in Today's cache. Load its context and
      // select the owning project's Notes view using the same path as search.
      openSearchResult({
        id: location.cardId, type: 'card', title: location.title, content: location.content,
        lifecycle: location.lifecycle, projectId: location.projectId, boardId: location.boardId,
        cardStatus: null, cardKind: location.cardKind, updatedAt: null, navigable: location.navigable
      }, undefined, false)
    } catch {
      showImportantNotice(localize('暂时无法打开引用目标', 'The referenced item cannot be opened right now'))
    }
  }, [openSearchResult, showImportantNotice])
  const addCalendarCardAt = useCallback((startAt: string, dueAt: string): void => {
    if (calendarProjectIds.size === 1) ensureProjectBoardShells([...calendarProjectIds][0])
    setPendingCalendarRange({ startAt, dueAt })
  }, [calendarProjectIds, ensureProjectBoardShells])
  const confirmCalendarCard = useCallback((requestedBoardId: string, title: string, content: string): void => {
    const range = pendingCalendarRange
    if (!range) return
    const targetBoard = stateRef.current?.boards.find((board) => board.id === requestedBoardId)
    if (!targetBoard) {
      // Never silently redirect a project-scoped calendar card to the system
      // inbox. The optimistic calendar row can make that mistake look valid
      // until a refresh reapplies the project filter and hides the card.
      showImportantNotice(localize('目标看板仍在加载，请稍后再试', 'The target kanban is still loading. Please try again.'))
      return
    }
    // Calendar creation must remain inside the active query after the
    // optimistic row is replaced by SQLite. A new task can be classified as
    // either waiting or in progress depending on its kanban/ancestors, so
    // reveal both execution buckets. When Important-only is active, create an
    // important card instead of briefly showing an item the query must hide.
    if (!calendarFilter.waiting || !calendarFilter.in_progress) {
      updatePageFilterSettings({ calendarFilter: { ...calendarFilter, waiting: true, in_progress: true } })
    }
    if (calendarProjectIds.size > 0) {
      if (targetBoard.projectId) {
        if (!calendarProjectIds.has(targetBoard.projectId)) {
          updateScopedProjectFilter('calendar', 'calendarProjectIds', new Set([...calendarProjectIds, targetBoard.projectId]))
        }
      } else {
        // An unassigned card belongs to the system inbox, which is represented
        // by an empty project filter rather than a synthetic project id.
        updateScopedProjectFilter('calendar', 'calendarProjectIds', new Set())
      }
    }
    setInlineEditingCardId(null)
    const cardId = openNewCard(
      targetBoard.id,
      null,
      null,
      'task',
      range.startAt,
      { title, titleAutoGenerated: false, content, dueAt: range.dueAt, flagged: calendarFlaggedOnly },
      (card) => window.dispatchEvent(new CustomEvent('yishankanban:calendar-card-created', { detail: card })),
      { autoEditTitle: false }
    )
    if (!cardId) return
    setPendingCalendarRange(null)
    // ScheduleView owns the narrow post-write lookup for this card. Do not
    // invalidate the complete visible calendar range here.
  }, [calendarFilter, calendarFlaggedOnly, calendarProjectIds, openNewCard, pendingCalendarRange, showImportantNotice,
    updatePageFilterSettings, updateScopedProjectFilter])
  const toggleCardCollapse = useCallback((cardId: string): void => {
    const current = stateRef.current
    const board = current?.boards.find((candidate) => candidate.cards.some((card) => card.id === cardId))
    const card = board?.cards.find((candidate) => candidate.id === cardId)
    const loadedChildCount = board?.cards.reduce((count, candidate) => count + (candidate.parentId === cardId ? 1 : 0), 0) || 0
    if (card && (card.directChildCount || 0) > 0 && loadedChildCount === 0) {
      loadCardChildren(cardId, () => setCollapsed((value) => {
        if (!value.has(cardId)) return value
        const next = new Set(value); next.delete(cardId); return next
      }))
      return
    }
    toggleCollapse(cardId)
  }, [loadCardChildren, toggleCollapse])
  const addCardFromVirtualBoard = useCallback((board: Board): void => {
    if (!activeProjectId) return
    const inboxId = projectInboxBoardId(activeProjectId)
    let patch: Partial<BoardCard> = {}
    if (board.id.startsWith(`${STATUS_VIEW_ID}:${activeProjectId}:`)) {
      const status = board.id.slice(`${STATUS_VIEW_ID}:${activeProjectId}:`.length) as (typeof STATUS_VIEW_STATUSES)[number]
      if (status === 'waiting') {
        showImportantNotice(localize('等待状态由开始时间或依赖关系自动产生，不能直接创建。', 'Waiting is derived from start times or dependencies and cannot be created directly.'))
        return
      }
      patch = {
        status,
        executionStatus: status === 'abandoned' ? 'paused' : status,
        statusChangedAt: new Date().toISOString()
      }
    } else if (board.id.startsWith(`__tag_view__:${activeProjectId}:`)) {
      const encodedSelection = board.id.slice(`__tag_view__:${activeProjectId}:`.length)
      const tagIds = (encodedSelection.startsWith('combo:') ? encodedSelection.slice('combo:'.length).split('|') : [encodedSelection])
        .map((value) => decodeURIComponent(value))
        .filter((value) => value !== 'unassigned')
      patch = { tagIds }
    } else return
    const updatedAt = new Date().toISOString()
    openNewCard(inboxId, null, null, 'task', null, { ...patch, statusChangedAt: patch.status ? updatedAt : undefined }, (card) => {
      if (!card) return
      if (!board.id.startsWith(`${STATUS_VIEW_ID}:${activeProjectId}:`)) return
      setDatabaseStatusCards((current) => [card, ...current.filter((candidate) => candidate.id !== card.id)])
      const displayStatus = board.id.slice(`${STATUS_VIEW_ID}:${activeProjectId}:`.length) as keyof BoardFilter
      statusPlacementRef.current.set(card.id, { executionStatus: card.status, displayStatus, evaluatedAt: blockerNow })
    })
  }, [activeProjectId, blockerNow, openNewCard, showImportantNotice])

  const completeInlineBoardEdit = useCallback(() => setInlineEditingBoardId(null), [])
  const completeInlineCardEdit = useCallback(() => setInlineEditingCardId(null), [])
  const toggleManagedBoard = useCallback((boardId: string) => setFilterBoardId((current) => current === boardId ? null : boardId), [])
  const beginBoardDrag = useCallback((boardId: string) => {
    setDragBoardId(boardId)
    if (boardId) setDragBoardTargetId(null)
  }, [])
  const addCardToBoard = useCallback((boardId: string, parentId?: string | null) => {
    openNewCard(boardId, parentId, null, isNotesViewActive ? 'note' : 'task')
  }, [isNotesViewActive, openNewCard])
  const addDirectoryToBoard = useCallback((boardId: string, parentId?: string | null) => {
    return openNewCard(boardId, parentId, null, 'task', null, {
      title: '未命名', titleAutoGenerated: true, cardType: 'directory', isDirectory: true
    })
  }, [openNewCard])
  const batchAddCardsToBoard = useCallback((boardId: string) => {
    const board = boardsById.get(boardId)
    if (board) setBatchAddTarget({ boardId, parentId: null, name: localizeGeneratedName(board.title, board.titleAutoGenerated), kind: isNotesViewActive ? 'note' : 'task' })
  }, [boardsById, isNotesViewActive, state?.boards])
  const renameBoardInline = useCallback((boardId: string, title: string) => {
    void updateBoard(boardId, (board) => ({ ...board, title, titleAutoGenerated: false }))
  }, [updateBoard])
  const moveBoardToProject = useCallback((boardId: string, projectId: string) => {
    void updateBoard(boardId, (board) => ({ ...board, projectId }))
  }, [updateBoard])

  const handleAddBoard = useCallback((): void => {
    if (activeProjects.length > 0) {
      addBoard()
      return
    }
    const projectId = addProject('未命名项目', true)
    if (!projectId) return
    setPendingBoardProjectId(projectId)
    setRequestedProjectRenameId(projectId)
  }, [activeProjects.length, addBoard, addProject])

  const handleProjectRenameComplete = (projectId: string, confirmed: boolean): void => {
    if (projectId !== pendingBoardProjectId) return
    if (confirmed) setCompletedProjectRenameId(projectId)
    else setPendingBoardProjectId(null)
  }

  useEffect(() => {
    if (!completedProjectRenameId || completedProjectRenameId !== pendingBoardProjectId) return
    if (!state?.projects.some((project) => project.id === completedProjectRenameId && !project.deletedAt && !project.archivedAt)) return
    setCompletedProjectRenameId(null)
    setPendingBoardProjectId(null)
    addBoard()
  }, [completedProjectRenameId, pendingBoardProjectId, state?.projects])

  const submitBatchCards = useCallback((items: BatchCardInput[]): boolean => {
    if (!batchAddTarget) return false
    return addCardsBatch(batchAddTarget.boardId, batchAddTarget.parentId, items, batchAddTarget.kind) > 0
  }, [addCardsBatch, batchAddTarget])
  const rememberCreatedCardFocus = useCallback((cardId: string): void => {
    selectCurrentPageFocusTarget('card', cardId)
  }, [selectCurrentPageFocusTarget])
  const addSiblingToFocusedCard = useCallback((): void => {
    const focusTarget = pageFocusTargetsRef.current[currentPageFocusKey]
    if (focusTarget?.type !== 'card') return
    const card = cardsById.get(focusTarget.id)
    if (!card || card.status === 'deleted') return
    if (card.repeatInstance) {
      showShortcutNotice(localize('重复子卡片由重复规则自动生成，不允许手动添加同级卡片。', 'Recurring child cards are generated automatically and do not allow manually added siblings.'))
      return
    }
    rememberCreatedCardFocus(openNewCard(card.boardId, card.parentId, card.id, card.kind))
  }, [cardsById, currentPageFocusKey, openNewCard, rememberCreatedCardFocus, showShortcutNotice])
  const addChildToFocusedCard = useCallback((): void => {
    const focusTarget = pageFocusTargetsRef.current[currentPageFocusKey]
    if (focusTarget?.type !== 'card') return
    const card = cardsById.get(focusTarget.id)
    if (!card || card.status === 'deleted') return
    if (card.repeatEnabled || card.repeatInstance) {
      showShortcutNotice(localize('子卡片通过重复规则自动生成，不允许手动添加。', 'Child cards are generated automatically by the recurrence and cannot be added manually.'))
      return
    }
    rememberCreatedCardFocus(openNewCard(card.boardId, card.id, null, card.kind))
  }, [cardsById, currentPageFocusKey, openNewCard, rememberCreatedCardFocus, showShortcutNotice])
  const editFocusedCardContent = useCallback((): void => {
    const focusTarget = pageFocusTargetsRef.current[currentPageFocusKey]
    if (focusTarget?.type !== 'card') return
    const card = cardsById.get(focusTarget.id)
    if (!card || card.status === 'deleted') return
    if (card.kind === 'note' && !isNotesViewActive) {
      setEditingCard({ ...card })
      setEditingCardAnchor(null)
      return
    }
    setInlineEditingCardField('content')
    setInlineEditingCardId(card.id)
  }, [cardsById, currentPageFocusKey, isNotesViewActive])
  const deleteFocusedCard = useCallback((): boolean => {
    const focusTarget = pageFocusTargetsRef.current[currentPageFocusKey]
    if (focusTarget?.type !== 'card') return false
    const card = cardsById.get(focusTarget.id)
    if (!card || card.status === 'deleted') return false
    void (async () => {
      let childCount = Math.max(0, card.directChildCount || 0)
      try {
        childCount = (await workspaceRepository.loadCardHierarchySummary(card.id)).descendantCount
      } catch (error) {
        console.error('读取删除卡片影响失败', error)
      }
      const title = localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title)
      const confirmed = await showAppConfirm({
        title: localize('确认删除卡片', 'Confirm deleting card'),
        message: childCount > 0
          ? formatLocalized('“{title}”将移到已删除，其 {count} 张子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted, and its {count} child card(s) will be hidden. Restoring the parent preserves their previous states.', { title, count: childCount })
          : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title }),
        cancelLabel: localize('取消', 'Cancel'),
        confirmLabel: localize('确认删除', 'Confirm deletion'),
        danger: true
      })
      if (!confirmed) return
      if (await updateCard(card.id, { status: 'deleted' })) clearCurrentPageFocusTarget()
    })()
    return true
  }, [cardsById, clearCurrentPageFocusTarget, currentPageFocusKey, updateCard])
  const assignmentDestinationValue = useMemo(() => ({
    memory: state?.assignmentDestinations || { projects: {} },
    remember: (scopeProjectId: string | null, projectId: string, boardId: string): void => {
      const previous = state?.assignmentDestinations || { projects: {} }
      const assignmentDestinations = scopeProjectId === null
        ? { ...previous, systemInbox: { projectId, boardId } }
        : { ...previous, projects: { ...previous.projects, [scopeProjectId]: boardId } }
      void workspaceRepository.patchAppSetting('assignment_destinations', scopeProjectId === null
        ? { systemInbox: { projectId, boardId } }
        : { projects: { [scopeProjectId]: boardId } })
        .then(() => setState((current) => current ? { ...current, assignmentDestinations } : current))
        .catch((error) => console.error('保存分配位置失败', error))
    }
  }), [state?.assignmentDestinations])
  useEffect(() => {
    visiblePageCardElementsRef.current = null
    const pageRoot = document.querySelector<HTMLElement>('main.page-workspace')
    if (!pageRoot) return
    const ObserverConstructor = window['Mutation' + 'Observer']
    const observer = new ObserverConstructor(() => { visiblePageCardElementsRef.current = null })
    observer.observe(pageRoot, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [currentPageFocusKey])
  const visiblePageCardElements = useCallback((pageRoot: HTMLElement): HTMLElement[] => {
    const cached = visiblePageCardElementsRef.current
    if (cached?.every((element) => element.isConnected)) return cached
    const elements = Array.from(pageRoot.querySelectorAll<HTMLElement>('[data-page-focus-type="card"][data-page-focus-id]'))
      .filter((element) => element.getClientRects().length > 0)
    visiblePageCardElementsRef.current = elements
    return elements
  }, [])
  const moveCardSelection = useCallback((direction: 'up' | 'down' | 'left' | 'right'): boolean => {
    const focusTarget = pageFocusTargetsRef.current[currentPageFocusKey]
    if (focusTarget?.type !== 'card') return false
    const pageRoot = document.querySelector<HTMLElement>('main.page-workspace')
    if (!pageRoot) return false
    const visibleCardElements = visiblePageCardElements(pageRoot)
    const currentElement = visibleCardElements.find((element) => element.classList.contains('current-page-focus')
      && element.dataset.pageFocusId === focusTarget.id)
      || visibleCardElements.find((element) => element.dataset.pageFocusId === focusTarget.id)
    if (!currentElement) return false

    if (direction === 'up' || direction === 'down') {
      const boardElement = currentElement.closest<HTMLElement>('[data-page-focus-type="board"][data-page-focus-id]')
      const candidates = boardElement
        ? visibleCardElements.filter((element) => element.closest('[data-page-focus-type="board"][data-page-focus-id]') === boardElement)
        : visibleCardElements.filter((element) => !element.closest('[data-page-focus-type="board"][data-page-focus-id]'))
      const index = candidates.indexOf(currentElement)
      const next = candidates[index + (direction === 'up' ? -1 : 1)]
      if (next?.dataset.pageFocusId) {
        selectCurrentPageFocusTarget('card', next.dataset.pageFocusId)
        next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      return true
    }

    const card = cardsById.get(focusTarget.id)
    if (!card) return false
    if (direction === 'left') {
      if (card.parentId) {
        selectCurrentPageFocusTarget('card', card.parentId)
        visibleCardElements.find((element) => element.dataset.pageFocusId === card.parentId)
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return true
      }
      const boardElement = currentElement.closest<HTMLElement>('[data-page-focus-type="board"][data-page-focus-id]')
      if (boardElement?.dataset.pageFocusId) {
        selectCurrentPageFocusTarget('board', boardElement.dataset.pageFocusId)
        boardElement.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      return true
    }

    const childIds = new Set((childrenByParentId.get(card.id) || []).filter((candidate) => candidate.status !== 'deleted').map((candidate) => candidate.id))
    if (childIds.size === 0) {
      showShortcutNotice(localize('已经到最后一级。', 'Already at the last level.'))
      return true
    }
    const visibleChild = Array.from(currentElement.querySelectorAll<HTMLElement>('[data-page-focus-type="card"][data-page-focus-id]'))
      .find((element) => element.getClientRects().length > 0 && childIds.has(element.dataset.pageFocusId || ''))
    if (!visibleChild?.dataset.pageFocusId) {
      showShortcutNotice(localize('当前显示状态下没有可见子卡片。', 'There are no visible child cards with the current display settings.'))
      return true
    }
    selectCurrentPageFocusTarget('card', visibleChild.dataset.pageFocusId)
    visibleChild.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return true
  }, [cardsById, childrenByParentId, currentPageFocusKey, selectCurrentPageFocusTarget, showShortcutNotice, visiblePageCardElements])
  useKeyboardShortcuts({
    shortcuts, view, activeProjects, activeProjectId, setSearchOpen, setView, setScheduleTab,
    setActiveProjectId, setState, undo: undoLastOperation, redo: redoLastOperation,
    onNewSiblingCard: addSiblingToFocusedCard, onNewChildCard: addChildToFocusedCard,
    onEditCardContent: editFocusedCardContent,
    onDeleteSelectedCard: deleteFocusedCard,
    onMoveCardSelection: moveCardSelection
  })

  useEffect(() => {
    const root = document.documentElement
    const themeId = state?.themeSettings.activeThemeId
    const savedTheme = state?.themeSettings.themes.find((theme) => theme.id === themeId)
    const palette = themeId === 'custom' ? state?.themeSettings.customDraft
        : savedTheme || DEFAULT_THEME_PALETTE
    if (palette) {
      const controls = createControlPalette(palette.color)
      root.style.setProperty('--theme-color', palette.color)
      // Keep the long-standing primary contract pointed at the corrected
      // interactive accent so legacy hover/active rules cannot cross palettes.
      root.style.setProperty('--primary', controls.accent)
      root.style.setProperty('--primary-hover', controls.hover)
      root.style.setProperty('--primary-soft', controls.soft)
      root.style.setProperty('--control-primary', controls.accent)
      root.style.setProperty('--control-primary-hover', controls.hover)
      root.style.setProperty('--control-soft', controls.soft)
      root.style.setProperty('--control-soft-hover', controls.softHover)
      root.style.setProperty('--control-quiet', controls.quiet)
      root.style.setProperty('--control-border', controls.border)
      root.style.setProperty('--control-focus-ring', `color-mix(in srgb, ${controls.accent} 17%, transparent)`)
      root.style.setProperty('--surface-radius', `${palette.cornerRadius}px`)
    }
    return () => {
      root.style.removeProperty('--theme-color')
      root.style.removeProperty('--primary')
      root.style.removeProperty('--primary-hover')
      root.style.removeProperty('--primary-soft')
      root.style.removeProperty('--control-primary')
      root.style.removeProperty('--control-primary-hover')
      root.style.removeProperty('--control-soft')
      root.style.removeProperty('--control-soft-hover')
      root.style.removeProperty('--control-quiet')
      root.style.removeProperty('--control-border')
      root.style.removeProperty('--control-focus-ring')
      root.style.removeProperty('--surface-radius')
    }
  }, [state?.themeSettings.activeThemeId, state?.themeSettings.customDraft, state?.themeSettings.themes])
  // Must stay above the `if (!state) return` early exit below: defining this Hook
  // after a conditional return changes the hook order between renders and crashes React.
  const statusFeedbackValue = useMemo(() => ({
    cardIds: new Set(Object.keys(statusFeedback)),
    previousStatuses: new Map(Object.entries(statusFeedback))
  }), [statusFeedback])

  if (!state || !projectPrivacy) return (
    <div className="loading-screen" style={{ flexDirection: 'column', gap: 16, color: '#253c38', background: '#f3f3f2' }}>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{localize("正在打开 YishanKanban…", "Opening YishanKanban…")}</div>
      <button
        type="button"
        style={{ padding: '6px 14px', border: '1px solid #168f83', background: '#168f83', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
        onClick={() => { window.location.href = window.location.href }}
      >
        {localize("重新加载", "Reload")}
      </button>
      <div style={{ fontSize: 11, color: '#858783' }}>
        {localize('诊断版本号：', 'Diagnostic generation: ')}{loadGenerationRef.current}
      </div>
    </div>
  )
  activateLanguage(state.displaySettings.language)
  const activeSavedTheme = state.themeSettings.themes.find((t) => t.id === state.themeSettings.activeThemeId)
  const surfacePalette = state.themeSettings.activeThemeId === 'custom' ? state.themeSettings.customDraft : activeSavedTheme || DEFAULT_THEME_PALETTE
  const surfaceBrightness: AppLayoutSurfaceBrightness = { project: surfacePalette.projectBrightness, board: surfacePalette.boardBrightness, card: surfacePalette.cardBrightness }
  const surfaceThemeColor = surfacePalette.color
  const focusTargetType = state.focus?.targetType || 'card'
  // The workspace index is deliberately scoped to the current project for
  // performance. A running focus session is global, so resolving its target
  // through `allCards` made the banner disappear as soon as another project
  // became active. Resident project pages remain bounded; looking up this one
  // target across them keeps the global timer independent of page scope.
  const focusCard = focusTargetType === 'card'
    ? state.boards.find((board) => board.cards.some((card) => card.id === state.focus?.cardId))
      ?.cards.find((card) => card.id === state.focus?.cardId) || null
    : null
  const focusBoard = focusTargetType === 'board' ? state.boards.find((board) => board.id === state.focus?.cardId) || null : null
  const focusProject = state.focus?.targetType === 'project' ? state.projects.find((project) => project.id === state.focus?.cardId) || null : null
  const focusOwningProjectId = focusProject?.id || focusBoard?.projectId || (focusCard ? state.boards.find((board) => board.id === focusCard.boardId)?.projectId : null)
  const resolvedFocusTargetTitle = focusOwningProjectId && !projectsById.has(focusOwningProjectId) ? localize('当前推进', 'Current focus') : focusProject
    ? localizeGeneratedName(focusProject.title, focusProject.titleAutoGenerated)
    : focusBoard ? localizeGeneratedName(focusBoard.title || '未命名看板', focusBoard.titleAutoGenerated)
      : focusCard ? localizeGeneratedName(focusCard.title || '无标题', focusCard.titleAutoGenerated || !focusCard.title)
        : state.focus ? localize('当前推进', 'Current focus') : null
  const focusHeading = formatFocusBannerHeading(focusTargetType, state.focus?.running !== false, state.displaySettings.language)
  const focusTargetTitle = focusBannerTargetTitle(focusTargetType, resolvedFocusTargetTitle)
  const fixedBoardWidthPixels = state.displaySettings.boardWidth === 'auto' ? null : ({ narrow: 220, medium: 276, wide: 340, 'extra-wide': 420 } as const)[state.displaySettings.boardWidth]
  const fixedBoardColumns = state.displaySettings.boardColumns === 'auto' ? null : state.displaySettings.boardColumns
  const boardLayoutTestingEnabled = import.meta.env.DEV
  const activeBoardLayoutTuning = boardLayoutTestingEnabled
    ? boardLayoutTunerOpen
      ? boardLayoutTuning
      : state.displaySettings.customBoardLayoutEnabled ? state.displaySettings.customBoardLayout : null
    : null

  const handleEditorChange = async (nextCard: BoardCard): Promise<void> => {
    if (nextCard.availableAt && nextCard.dueAt && new Date(nextCard.dueAt).getTime() < new Date(nextCard.availableAt).getTime()) {
      await showAppAlert({ title: localize('时间设置无效', 'Invalid time settings'), message: localize('截止时间不能早于开始时间。', 'The due time cannot be earlier than the start time.') })
      return
    }
    if (nextCard.status === 'in_progress' && editingCard!.status !== 'in_progress') {
      const result = await confirmCardCanStart(nextCard.id)
      if (!result.allowed) return
      const forcedAt = dateTimeInputValue(new Date())
      for (const cardId of result.forceTimeIds) {
        if (cardId === nextCard.id) nextCard = { ...nextCard, availableAt: forcedAt }
        else void updateCard(cardId, { availableAt: forcedAt })
      }
    }
    const sourceCard = editingCard
    if (!sourceCard) return
    const patch = Object.fromEntries((Object.keys(nextCard) as Array<keyof BoardCard>)
      .filter((key) => {
        const before = sourceCard[key]
        const after = nextCard[key]
        if (Array.isArray(before) || Array.isArray(after)) {
          return JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)
        }
        return before !== after
      })
      .map((key) => [key, nextCard[key]])) as Partial<BoardCard>
    if (!Object.keys(patch).length) return
    // Keep controlled editor fields responsive while structural mutations read
    // and merge the authoritative SQLite row. Revert only if persistence fails.
    setEditingCard(nextCard)
    if (await updateCard(nextCard.id, patch, sourceCard)) {
      if (sourceCard.repeatEnabled && !nextCard.repeatEnabled) {
        setState((current) => current ? { ...current, boards: current.boards.map((board) => ({
          ...board,
          cards: board.cards.map((child) => child.parentId === sourceCard.id
            && (child.repeatInstance || child.generatedByRuleId === sourceCard.id) ? {
              ...child, repeatInstance: false, generatedByRuleId: null, triggerAt: null,
              repeatCycleInterval: null, repeatCycleUnit: null
            } : child)
        })) } : current)
      }
    } else {
      setEditingCard((current) => current?.id === sourceCard.id ? sourceCard : current)
    }
  }
  const handleEditorEditField = (field: 'title' | 'content'): void => {
    if (editingCard?.kind === 'note' && !isNotesViewActive) {
      setEditingCardAnchor(null)
      return
    }
    const cardId = editingCard!.id
    closeCardEditor(); setInlineEditingCardField(field); setInlineEditingCardId(cardId)
  }
  const handleBoardFilterChange = (boardId: string, filter: BoardFilter): void => {
    const board = state.boards.find((candidate) => candidate.id === boardId)
    if (!board) return
    void workspaceRepository.patchBoard(boardId, { filter }).then(() => {
      boardRequests.current.invalidate(boardId)
      setState((current) => current ? {
        ...current,
        boards: current.boards.map((candidate) => candidate.id === boardId ? { ...candidate, filter } : candidate),
        deferredBoardIds: [...new Set([...(current.deferredBoardIds || []), boardId])],
        boardPageCursors: Object.fromEntries(Object.entries(current.boardPageCursors || {}).filter(([id]) => id !== boardId)),
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      } : current)
    }).catch((error) => console.error('保存看板筛选失败', error))
  }
  const handleTagViewChange = (projectId: string, settings: ProjectTagViewSettings): void => {
    const currentSettings = state.tagViewSettings[projectId]
    const onlySelectionChanged = Boolean(currentSettings
      && currentSettings.views === settings.views
      && currentSettings.projectInboxVisible === settings.projectInboxVisible
      && currentSettings.taskViewPinned === settings.taskViewPinned
      && currentSettings.statusViewPinned === settings.statusViewPinned
      && currentSettings.notesViewPinned === settings.notesViewPinned
      && currentSettings.notesShowArchived === settings.notesShowArchived
      && currentSettings.notesHideEmptyContainers === settings.notesHideEmptyContainers
      && currentSettings.statusViewBoardOrder === settings.statusViewBoardOrder
      && currentSettings.statusViewBoardHeights === settings.statusViewBoardHeights
      && currentSettings.statusViewWaitingMergeRepeats === settings.statusViewWaitingMergeRepeats)
    if (onlySelectionChanged) {
      void workspaceRepository.patchViewSettings({
        [projectId]: { ...currentSettings, activeViewId: settings.activeViewId }
      }).then(() => setActiveViewIds((current) => current[projectId] === settings.activeViewId
        ? current
        : { ...current, [projectId]: settings.activeViewId }))
        .catch((e) => console.error('保存项目视图配置失败', e))
      return
    }
    void workspaceRepository.patchViewSettings({ [projectId]: settings }).then(() => {
      setState((current) => current ? {
        ...current,
        tagViewSettings: { ...current.tagViewSettings, [projectId]: settings },
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      } : current)
      setActiveViewIds((current) => {
        if (!Object.prototype.hasOwnProperty.call(current, projectId)) return current
        const next = { ...current }
        delete next[projectId]
        return next
      })
    }).catch((e) => console.error('保存项目视图配置失败', e))
  }
  const handleTagViewBoardHeight = (boardId: string, height: number | null): void => {
    if (!activeProjectId || !activeProjectTagViews || !activeTagViewConfig) return
    const boardHeights = { ...activeTagViewConfig.boardHeights }
    if (height === null) delete boardHeights[boardId]
    else boardHeights[boardId] = height
    handleTagViewChange(activeProjectId, {
      ...activeProjectTagViews,
      views: activeProjectTagViews.views.map((config) => config.id === activeTagViewConfig.id
        ? { ...config, boardHeights }
        : config)
      })
  }
  const handleStatusViewBoardHeight = (boardId: string, height: number | null): void => {
    if (!activeProjectId || !activeProjectTagViews) return
    const statusViewBoardHeights = { ...(activeProjectTagViews.statusViewBoardHeights || {}) }
    if (height === null) delete statusViewBoardHeights[boardId]
    else statusViewBoardHeights[boardId] = height
    handleTagViewChange(activeProjectId, { ...activeProjectTagViews, statusViewBoardHeights })
  }
  const handleStatusViewWaitingMergeRepeatsChange = (statusViewWaitingMergeRepeats: boolean): void => {
    if (!activeProjectId || !activeProjectTagViews) return
    handleTagViewChange(activeProjectId, { ...activeProjectTagViews, statusViewWaitingMergeRepeats })
  }
  const reorderTagViewBoards = (draggedId: string, targetId: string): void => {
    if (!activeProjectId || draggedId === targetId) return
    const current = stateRef.current
    if (!current) return
    const settings = current.tagViewSettings[activeProjectId]
    const activeConfig = settings?.views.find((config) => config.id === settings.activeViewId)
    if (!settings || !activeConfig) return
    const visibleIds = new Set(visibleBoards.map((board) => board.id))
    const boardOrder = [
      ...activeConfig.boardOrder.filter((boardId) => visibleIds.has(boardId)),
      ...visibleBoards.map((board) => board.id).filter((boardId) => !activeConfig.boardOrder.includes(boardId))
    ]
    const from = boardOrder.indexOf(draggedId)
    const to = boardOrder.indexOf(targetId)
    if (from < 0 || to < 0) return
    const [moving] = boardOrder.splice(from, 1)
    boardOrder.splice(to, 0, moving)
    const next = {
      ...current,
      tagViewSettings: {
        ...current.tagViewSettings,
        [activeProjectId]: {
          ...settings,
          views: settings.views.map((config) => config.id === activeConfig.id ? { ...config, boardOrder } : config)
        }
      }
    }
    void workspaceRepository.patchViewSettings({ [activeProjectId]: next.tagViewSettings[activeProjectId] }).then(() => {
      setState((latest) => latest ? {
        ...latest,
        tagViewSettings: { ...latest.tagViewSettings, [activeProjectId]: next.tagViewSettings[activeProjectId] },
        incrementalPersistenceVersion: (latest.incrementalPersistenceVersion || 0) + 1
      } : latest)
    }).catch((error) => console.error('保存标签视图看板顺序失败', error))
  }
  const handleTagViewBoardDragEnter = (targetId: string): void => {
    const draggedId = dragBoardIdRef.current
    if (!draggedId || draggedId === targetId || dragBoardTargetIdRef.current === targetId) return
    dragBoardTargetIdRef.current = targetId
    setDragBoardTargetId(targetId)
    reorderTagViewBoards(draggedId, targetId)
  }
  const handleTagViewBoardDrop = (draggedId: string, targetId: string): void => {
    if (draggedId && draggedId !== targetId && dragBoardTargetIdRef.current !== targetId) reorderTagViewBoards(draggedId, targetId)
    finishBoardDrag()
  }
  const reorderStatusViewBoards = (draggedId: string, targetId: string): void => {
    if (!activeProjectId || draggedId === targetId) return
    const current = stateRef.current
    if (!current) return
    const settings = current.tagViewSettings[activeProjectId]
    if (!settings || settings.activeViewId !== STATUS_VIEW_ID) return
    const visibleIds = new Set(visibleBoards.map((board) => board.id))
    const statusViewBoardOrder = [
      ...(settings.statusViewBoardOrder || []).filter((boardId) => visibleIds.has(boardId)),
      ...visibleBoards.map((board) => board.id).filter((boardId) => !(settings.statusViewBoardOrder || []).includes(boardId))
    ]
    const from = statusViewBoardOrder.indexOf(draggedId)
    const to = statusViewBoardOrder.indexOf(targetId)
    if (from < 0 || to < 0) return
    const [moving] = statusViewBoardOrder.splice(from, 1)
    statusViewBoardOrder.splice(to, 0, moving)
    const next = {
      ...current,
      tagViewSettings: {
        ...current.tagViewSettings,
        [activeProjectId]: { ...settings, statusViewBoardOrder }
      }
    }
    void workspaceRepository.patchViewSettings({ [activeProjectId]: next.tagViewSettings[activeProjectId] }).then(() => {
      setState((latest) => latest ? {
        ...latest,
        tagViewSettings: { ...latest.tagViewSettings, [activeProjectId]: next.tagViewSettings[activeProjectId] },
        incrementalPersistenceVersion: (latest.incrementalPersistenceVersion || 0) + 1
      } : latest)
    }).catch((error) => console.error('保存状态视图看板顺序失败', error))
  }
  const handleStatusViewBoardDragEnter = (targetId: string): void => {
    const draggedId = dragBoardIdRef.current
    if (!draggedId || draggedId === targetId || dragBoardTargetIdRef.current === targetId) return
    dragBoardTargetIdRef.current = targetId
    setDragBoardTargetId(targetId)
    reorderStatusViewBoards(draggedId, targetId)
  }
  const handleStatusViewBoardDrop = (draggedId: string, targetId: string): void => {
    if (draggedId && draggedId !== targetId && dragBoardTargetIdRef.current !== targetId) reorderStatusViewBoards(draggedId, targetId)
    finishBoardDrag()
  }
  const handleStatusViewCardDrop = async (cardId: string, targetBoardId: string): Promise<void> => {
    if (!state || !activeProjectId) return
    const prefix = `${STATUS_VIEW_ID}:${activeProjectId}:`
    if (!targetBoardId.startsWith(prefix)) return
    const rawTargetStatus = targetBoardId.slice(prefix.length)
    if (!STATUS_VIEW_STATUSES.some((status) => status === rawTargetStatus)) return
    const targetStatus = rawTargetStatus as (typeof STATUS_VIEW_STATUSES)[number]
    const card = cardsById.get(cardId)
    if (!card || card.status === 'deleted' || cardFilterStatus(state, card, now) === targetStatus) return

    if (targetStatus === 'waiting') {
      const exact = await workspaceRepository.loadCardExecutionContext(cardId)
      const exactState = exact
        ? { ...state, boards: [...state.boards.filter((board) => board.id !== exact.board.id), exact.board] }
        : state
      const blockers = exact ? cardStartBlockersFromExecutionContext(exactState, exact, cardId, now) : []
      if (!blockers.length) {
        await showAppAlert({
          title: localize('无法直接设为等待中', 'Cannot set Waiting directly'),
          message: localize(
            '“等待中”不是手动状态，而是进行中的卡片存在尚未解除的开始条件时自动显示。\n\n你可以：\n• 为卡片设置晚于当前时间的开始时间；\n• 将所在看板设为“顺序执行”，并把卡片排在一张未完成卡片之后；\n• 对子卡片使用“顺序执行”，在它前面保留未完成的同级卡片；\n• 让子卡片继承父卡片尚未到达的开始时间或前置阻塞。\n\n设置好等待条件后，再拖入“等待中”。',
            'Waiting is an automatic state for an In Progress card with an unresolved start condition.\n\nYou can:\n• Set its start time later than now;\n• Make its board sequential and place it after an incomplete card;\n• Use sequential subcards and keep an incomplete sibling before it;\n• Let it inherit an unavailable parent start time or blocker.\n\nAfter adding a waiting condition, drag it into Waiting again.'
          )
        })
        return
      }
      await updateCard(cardId, { status: 'in_progress' })
      setNow(Date.now())
      return
    }

    if (targetStatus === 'in_progress') {
      const result = await confirmCardCanStart(cardId)
      if (!result.allowed) return
      const forcedAt = dateTimeInputValue(new Date())
      for (const forceCardId of result.forceTimeIds) {
        if (forceCardId !== cardId) await updateCard(forceCardId, { availableAt: forcedAt })
      }
      await updateCard(cardId, {
        status: 'in_progress',
        ...(result.forceTimeIds.has(cardId) ? { availableAt: forcedAt } : {})
      })
      setNow(Date.now())
      return
    }

    await updateCard(cardId, { status: targetStatus })
    setNow(Date.now())
  }
  const handleProjectDelete = async (project: Project): Promise<void> => {
    const impact = await workspaceRepository.loadPermanentDeletionImpact('project', project.id)
    const confirmed = await showAppConfirm({
      title: localize('确认删除项目', 'Confirm deleting project'),
      message: formatLocalized('“{name}”将移到已删除，项目下的数据会保留，可随时恢复。\n\n{boards}\n{cards}', '“{name}” will be moved to Deleted. Its data will be kept and can be restored.\n\n{boards}\n{cards}', {
        name: localizeGeneratedName(project.title, project.titleAutoGenerated), boards: boardListDescription(impact), cards: cardCountDescription(impact)
      }),
      confirmLabel: localize('确认删除', 'Confirm deletion'),
      danger: true,
      verificationText: impact.totalCardCount > 10 ? localizeGeneratedName(project.title, project.titleAutoGenerated) : undefined
    })
    if (confirmed) setProjectDeleted(project.id, true)
  }
  return (
    <CardStatusFeedbackProvider value={statusFeedbackValue}>
    <LanguageProvider language={state.displaySettings.language}>
      <AssignmentDestinationProvider value={assignmentDestinationValue}>
      <ShortcutSettingsProvider value={shortcuts}>
      <ScheduleSettingsProvider value={state.scheduleSettings}>
      <AppLayout
        view={view}
        fontSize={state.displaySettings.fontSize}
        surfaceThemeColor={surfaceThemeColor}
        surfaceBrightness={surfaceBrightness}
        surfacePalette={surfacePalette}
        defaultTheme={state.themeSettings.activeThemeId === 'default'}
        boardLayoutTuning={activeBoardLayoutTuning}
        activeProjects={activeProjects}
        focusProjects={allActiveProjects}
        activeProjectId={activeProjectId}
        requestedProjectRenameId={requestedProjectRenameId}
        selectedProject={selectedProject}
        visibleProjectCardCount={visibleProjectCardCount}
        projectFocusMinutes={selectedProjectFocusStats.minutes}
        projectPomodoroCount={selectedProjectFocusStats.pomodoros}
        visibleBoards={visibleBoards}
        activeTags={activeTags}
        tagViewSettings={activeProjectTagViews}
        focus={state.focus}
        globalFocusDurationMinutes={state.focusSettings.durationMinutes}
        inAppFocusBannerEnabled={state.displaySettings.inAppFocusBannerEnabled}
        globalFocusStatistics={globalFocusStatistics}
        focusHeading={focusHeading}
        focusTargetTitle={focusTargetTitle}
        shortcuts={shortcuts}
        searchShortcut={shortcuts.search}
        visitHistoryShortcut={shortcuts.visitHistory}
        onViewChange={setView}
        sidebarOrder={pageFilterSettings.sidebarOrder}
        sidebarPinned={pageFilterSettings.sidebarPinned}
        onSidebarLayoutChange={(sidebarOrder, sidebarPinned) => updatePageFilterSettings({ sidebarOrder, sidebarPinned })}
        visitHistory={visibleVisitHistory}
        onVisitHistoryEntry={openVisitHistoryEntry}
        projectFocusEnabled={projectFocusEnabled}
        projectFocusIds={projectFocusIds}
        onProjectFocusChange={applyProjectFocus}
        onSelectActiveProject={selectActiveProject}
        onAddProject={() => {
          const projectId = addProject('未命名项目', true)
          if (projectId && projectFocusEnabled) updatePageFilterSettings({ projectFocusIds: [...new Set([...projectFocusIds, projectId])].sort() })
          return projectId
        }}
        onRenameProject={renameProject}
        onProjectRenameComplete={handleProjectRenameComplete}
        onReorderProjects={reorderProjects}
        onRenameRequestHandled={() => setRequestedProjectRenameId(null)}
        onTagViewChange={handleTagViewChange}
        onViewPinValidationFailure={() => showImportantNotice(localize('至少需要保留一个常驻视图', 'Keep at least one pinned view'))}
        onRenameRequest={setRequestedProjectRenameId}
        onArchiveProject={archiveProject}
        onDeleteProject={(projectId) => {
          const project = state.projects.find((candidate) => candidate.id === projectId)
          if (project) void handleProjectDelete(project)
        }}
        projectPrivacy={projectPrivacy}
        onProjectPrivacyChange={setProjectPrivacy}
        onStartGlobalFocus={startGlobalFocus}
        onToggleFocusRun={state.focus ? (state.focus.running ? pauseFocus
          : state.focus.targetType === 'project' ? () => startProjectFocus(state.focus!.cardId)
            : state.focus.targetType === 'board' ? () => startBoardFocus(state.focus!.cardId)
              : state.focus.targetType === 'global' ? startGlobalFocus
              : focusCard ? () => startFocus(focusCard.id) : () => { /* noop */ }) : () => { /* noop */ }}
        onStopFocus={stopFocus}
        onLocateFocusCard={focusCard ? () => locateCardInProject(focusCard.id) : undefined}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenReminderCard={(cardId) => { void locateCardInProject(cardId) }}
        onFocusTargetPointerDown={handlePageFocusPointerDown}
      >
        <Suspense fallback={<div className="loading-screen" role="status">{localize('正在加载页面…', 'Loading page…')}</div>}>
        {view === 'boards' && projectShellPending && <div className="project-switch-status" role="status"
          aria-label={projectShellErrorId === activeProjectId
            ? localize('项目加载失败', 'Project failed to load')
            : localize('正在加载项目', 'Loading project')}>
          {projectShellErrorId === activeProjectId
            ? <button type="button" onClick={() => {
              setProjectShellErrorId(null)
              setProjectShellRetryVersion((version) => version + 1)
            }}>{localize('项目加载失败，点击重试', 'Project failed to load. Click to retry')}</button>
            : <span className="cards-load-more project-level loading" aria-hidden="true"><OverflowIcon direction="down" /></span>}
        </div>}
        {view === 'boards' && (isNotesViewActive
          ? <NotesView boards={visibleBoards}
            projects={activeProjects}
            hasMoreCardsByBoardId={boardsWithMoreCardPages}
            onLoadMoreCards={loadMoreCardsForBoard}
            onLoadMoreChildren={loadCardChildren}
            selectedNoteId={currentPageFocusTarget?.type === 'card' ? currentPageFocusTarget.id : null}
            onSelectNote={(noteId) => noteId ? selectCurrentPageFocusTarget('card', noteId) : clearCurrentPageFocusTarget()}
            autoEditBoardId={inlineEditingBoardId}
            autoEditCardId={inlineEditingCardId}
            onAddBoard={handleAddBoard}
            hideEmptyContainers={activeProjectTagViews?.notesHideEmptyContainers === true}
            onToggleHideEmptyContainers={() => {
              if (!activeProjectId || !activeProjectTagViews) return
              handleTagViewChange(activeProjectId, {
                ...activeProjectTagViews,
                notesHideEmptyContainers: activeProjectTagViews.notesHideEmptyContainers !== true
              })
            }}
            onRenameBoard={(boardId, title) => void updateBoard(boardId, (board) => ({ ...board, title, titleAutoGenerated: false }))}
            onAutoEditBoardComplete={() => setInlineEditingBoardId(null)}
            onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            openBoardMenuId={filterBoardId}
            onToggleBoardMenu={(boardId) => setFilterBoardId((current) => current === boardId ? null : boardId)}
            onCloseBoardMenu={() => setFilterBoardId(null)}
            onBatchAddNotes={(boardId) => {
              const board = state.boards.find((candidate) => candidate.id === boardId)
              if (board) setBatchAddTarget({ boardId, parentId: null, name: localizeGeneratedName(board.title, board.titleAutoGenerated), kind: 'note' })
            }}
            onRequestRenameBoard={(boardId) => { setFilterBoardId(null); setInlineEditingBoardId(boardId) }}
            onSetBoardStatus={setBoardStatus}
            onSetBoardExecutionMode={setBoardExecutionMode}
            onSetBoardProject={(boardId, projectId) => void updateBoard(boardId, (board) => ({ ...board, projectId }))}
            onAddNote={(boardId, parentId) => {
              const noteId = openNewCard(boardId, parentId || null, null, 'note')
              if (noteId) selectCurrentPageFocusTarget('card', noteId)
              return noteId
            }}
            onAddDirectory={(boardId, parentId) => {
              const directoryId = addDirectoryToBoard(boardId, parentId || null)
              if (directoryId) selectCurrentPageFocusTarget('card', directoryId)
              return directoryId
            }}
            onUpdateNote={updateCard}
            onCreateBoundTask={(title, content, sourceBoardId, parentId, noteId, blockId) => new Promise((resolve) => {
              const createdId = openNewCard(sourceBoardId, parentId, null, 'task', null, {
                title, titleAutoGenerated: false, content, sourceNoteId: noteId, sourceNoteBlockId: blockId
              }, resolve, { autoEditTitle: false, deferPersistence: true })
              if (!createdId || createdId === parentId) resolve(null)
            })}
            onMoveBoundTask={(taskId, boardId, parentId) => moveCard(taskId, boardId, null, parentId)}
            onOpenVersionHistory={setVersionHistoryNoteId}
            onManageNote={openCardEditor}
            onMoveNote={(noteId, targetBoardId, beforeId, parentId) => moveNote(noteId, targetBoardId, beforeId, parentId)}
            onReorderBoard={reorderBoards}
          />
          : <BoardsView
            onHideProjectInbox={projectId => handleTagViewChange(projectId, {
              ...(state.tagViewSettings[projectId] ?? {
                activeViewId: null, taskViewPinned: true, statusViewPinned: true, notesViewPinned: true,
                notesShowArchived: false, notesHideEmptyContainers: false, views: [],
                statusViewBoardOrder: [], statusViewBoardHeights: {}, statusViewWaitingMergeRepeats: true
              }),
              ...(projectId === contentProjectId ? effectiveActiveProjectTagViews : undefined),
              projectInboxVisible: false
            })}
            visibleBoards={visibleBoards} activeProjects={activeProjects} activeTags={activeTags} state={state}
            workspaceCardsById={cardsById} workspaceBoardsById={boardsById} workspaceProjectsById={projectsById} startBlockersById={startBlockersById} now={blockerNow}
            ensureBoardId={locationReveal?.boardId || null}
            ensureCardId={locatedSearchResult?.type === 'card' ? locatedSearchResult.id : null}
            collapsed={visibleCollapsed} dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            dragBoardId={dragBoardId} dragBoardTargetId={dragBoardTargetId} inlineEditingBoardId={inlineEditingBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={visibleChildDisplaySelections}
            filterBoardId={filterBoardId} isTagViewActive={isTagViewActive} isStatusViewActive={isStatusViewActive} isNotesViewActive={isNotesViewActive} hasMoreBoardsRight={hasMoreBoardsRight}
            hasMoreBoardsBelow={hasMoreBoardsBelow} fixedBoardWidthPixels={fixedBoardWidthPixels}
            fixedBoardColumns={fixedBoardColumns} tunedBoardWidthPixels={activeBoardLayoutTuning?.boardWidth ?? null}
            tunedBoardGapPixels={activeBoardLayoutTuning?.boardGap ?? null} boardsViewportRef={boardsViewportRef}
            dragBoardIdRef={dragBoardIdRef} dragBoardTargetIdRef={dragBoardTargetIdRef}
            onAutoEditTitleComplete={completeInlineBoardEdit} onAutoEditCardComplete={completeInlineCardEdit}
            onBoardFilterChange={handleBoardFilterChange} onSetChildDisplay={setChildDisplaySelection}
            statusViewWaitingMergeRepeats={activeProjectTagViews?.statusViewWaitingMergeRepeats !== false}
            onStatusViewWaitingMergeRepeatsChange={handleStatusViewWaitingMergeRepeatsChange}
            onManageBoard={toggleManagedBoard}
            onCloseBoardManagement={() => setFilterBoardId(null)}
            onBoardDragStart={beginBoardDrag}
            onAddCard={addCardToBoard} onAddDirectory={addDirectoryToBoard}
            onBatchAddCards={batchAddCardsToBoard} onAddVirtualCard={isStatusViewActive || isTagViewActive ? addCardFromVirtualBoard : undefined}
            onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onRenameBoard={renameBoardInline}
            onSetBoardStatus={setBoardStatus} onSetBoardExecutionMode={setBoardExecutionMode}
            onSetBoardProject={moveBoardToProject}
            onSetBoardHeight={isTagViewActive ? handleTagViewBoardHeight : isStatusViewActive ? handleStatusViewBoardHeight : setBoardHeight}
            onBoardDragEnter={isTagViewActive ? handleTagViewBoardDragEnter : isStatusViewActive ? handleStatusViewBoardDragEnter : previewBoardOrder}
            onBoardDrop={isTagViewActive ? handleTagViewBoardDrop : isStatusViewActive ? handleStatusViewBoardDrop : dropBoard}
            onBoardDragEnd={finishBoardDrag} onToggleCollapse={toggleCardCollapse} onStartCardDrag={startCardDrag}
            onLoadMoreChildren={loadCardChildren}
            onPreviewCardPosition={previewCardPosition}
            onDropCard={isStatusViewActive ? handleStatusViewCardDrop : moveCard}
            onTagViewDropCard={moveCardInTagView}
            onStartFocus={startFocus} onAddBoard={handleAddBoard}
            hasMoreCardsByBoardId={boardsWithMoreCardPages} onLoadMoreCards={loadMoreCardsForBoard}
            statusPageResetKey={isStatusViewActive
              ? databaseStatusCursor ? `${databaseStatusCursor.time}:${databaseStatusCursor.id}` : 'complete'
              : undefined}
            tagPageResetKey={isTagViewActive
              ? databaseTagViewCursor ? JSON.stringify(databaseTagViewCursor) : 'complete'
              : undefined}
            cardCountsByBoardId={visibleCardCountsByBoardId}
          />)}
        {view === 'inbox' && (
          <InboxView
            state={state} displayedInboxBoard={displayedInboxBoard} inboxVisibleCount={inboxVisibleCount} now={blockerNow}
            activeProjects={activeProjects} activeProjectIds={activeProjectIds} activeTags={activeTags}
            collapsed={collapsed} allCards={allCards} startBlockersById={startBlockersById}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections}
            onInboxSettingsChange={(inboxSettings) => updateFilterState((current) => ({ ...current, inboxSettings }))}
            onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            onSetChildDisplay={setChildDisplaySelection} onAssignCard={(card, targetBoardId) => moveCard(card.id, targetBoardId)}
            onAddCard={openNewCard} onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onToggleCollapse={toggleCardCollapse} onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition}
            onDropCard={moveCard} onStartFocus={startFocus} addInboxCard={addInboxCard}
            hasMoreCards={boardsWithMoreCardPages.has(INBOX_BOARD_ID)} onLoadMoreCards={loadNextBoardCardPage}
          />
        )}
        {(view === 'now' || view === 'flagged') && <header className="topbar schedule-tabs-topbar page-top-region now-important-tabs-topbar">
          <nav className="schedule-tabs" aria-label={localize('今天与重要', 'Today and Important')}>
            <button className={view === 'now' ? 'project-tab active' : 'project-tab'} onClick={() => setView('now')}>{localize('今天', 'Today')}</button>
            <button className={view === 'flagged' ? 'project-tab active' : 'project-tab'} onClick={() => setView('flagged')}>{localize('重要', 'Important')}</button>
          </nav>
        </header>}
        {view === 'flagged' && (
          <ImportantView
            hideHeader
            state={state} now={now} activeProjects={activeProjects} activeTags={activeTags}
            collapsed={collapsed} dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} importantProjectFilter={importantProjectFilter}
            importantFilter={state.importantSettings} onImportantFilterChange={(importantSettings) => updateFilterState((current) => ({ ...current, importantSettings }))}
            onImportantProjectIdsChange={(ids) => updateScopedProjectFilter('important', 'importantProjectIds', ids)} onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            mergeRepeats={mergeRepeats.important} onMergeRepeatsChange={(important) => updatePageFilterSettings({ mergeRepeats: { ...mergeRepeats, important } })}
            onSetChildDisplay={setChildDisplaySelection} onAddCard={openNewCard} onEditCard={openCardEditor}
            onUpdateCard={updateCard} onCycleStatus={cycleCardStatus} onToggleCollapse={toggleCardCollapse}
            onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition} onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {nowViewMounted && (
          <NowView active={view === 'now'} hideHeader suspended={Boolean(editingCard?.kind === 'note')} now={now} state={state} activeProjects={activeProjects} activeTags={activeTags} projectIds={activeProjectIds}
            fixedBoardWidthPixels={fixedBoardWidthPixels} fixedBoardColumns={fixedBoardColumns}
            tunedBoardWidthPixels={activeBoardLayoutTuning?.boardWidth ?? null} tunedBoardGapPixels={activeBoardLayoutTuning?.boardGap ?? null}
            onCardsLoaded={mergeNowCardPage}
            skippedUntil={pageFilterSettings.nowSkippedUntil}
            onSkippedUntilChange={updateNowSkippedUntil}
            today={{ date: pageFilterSettings.nowTodayDate, cardIds: pageFilterSettings.nowTodayCardIds }}
            onTodayChange={updateNowToday}
            boardOrder={pageFilterSettings.nowBoardOrder} onBoardOrderChange={updateNowBoardOrder}
            boardHeights={pageFilterSettings.nowBoardHeights || {}} onBoardHeightsChange={updateNowBoardHeights}
            onEditCard={openCardEditor} onOpenRecentNote={(noteId) => { void openRecentNote(noteId) }} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onAddCard={openNewCard} onStartFocus={startFocus} onLocateCard={locateCardInProject} />
        )}
        {view === 'overdue' && (
          <ScheduleView
            state={state} initialScheduleTab={initialScheduleTab} calendarView={calendarView}
            cardDataVersion={workspaceVersion}
            calendarQueryVersion={calendarDataVersion}
            scheduleIndexReady
            scheduleAnchorDate={scheduleAnchorDate} onScheduleAnchorDateChange={setScheduleAnchorDate}
            calendarCursorRequest={calendarCursorRequest} onCalendarCursorChange={setCalendarHistoryDate}
            now={now} activeProjects={activeProjects} activeTags={activeTags} collapsed={collapsed}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} overdueFilter={overdueFilter}
            calendarFilter={calendarFilter} scheduleFilter={scheduleFilter}
            overdueProjectFilter={overdueProjectFilter} calendarProjectFilter={calendarProjectFilter} scheduleProjectFilter={scheduleProjectFilter}
            calendarFlaggedOnly={calendarFlaggedOnly} scheduleFlaggedOnly={scheduleFlaggedOnly}
            overdueFlaggedOnly={overdueFlaggedOnly} mergeRepeats={mergeRepeats}
            onScheduleTabChange={persistScheduleTab} onActiveTabChange={handleScheduleActiveTabChange}
            onOverdueFilterChange={(overdueFilter) => updatePageFilterSettings({ overdueFilter })}
            onCalendarFilterChange={(calendarFilter) => updatePageFilterSettings({ calendarFilter })}
            onScheduleFilterChange={(scheduleFilter) => updatePageFilterSettings({ scheduleFilter })}
            onCalendarViewChange={(calendarView) => updatePageFilterSettings({ calendarView })}
            onOverdueProjectIdsChange={(ids) => updateScopedProjectFilter('overdue', 'overdueProjectIds', ids)}
            onCalendarProjectIdsChange={(ids) => updateScopedProjectFilter('calendar', 'calendarProjectIds', ids)}
            onScheduleProjectIdsChange={(ids) => updateScopedProjectFilter('schedule', 'scheduleProjectIds', ids)}
            onCalendarFlaggedOnlyChange={(calendarFlaggedOnly) => updatePageFilterSettings({ calendarFlaggedOnly })}
            onScheduleFlaggedOnlyChange={(scheduleFlaggedOnly) => updatePageFilterSettings({ scheduleFlaggedOnly })}
            onOverdueFlaggedOnlyChange={(overdueFlaggedOnly) => updatePageFilterSettings({ overdueFlaggedOnly })}
            onMergeRepeatsChange={(tab, value) => updatePageFilterSettings({ mergeRepeats: { ...mergeRepeats, [tab]: value } })}
            onAutoEditCardComplete={() => setInlineEditingCardId(null)} onSetChildDisplay={setChildDisplaySelection}
            onAddCard={openNewCard} onAddCalendarCard={addCalendarCardAt} onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onCompleteRepeatOccurrence={completeRepeatOccurrence}
            onToggleCollapse={toggleCardCollapse} onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition}
            onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {view === 'tags' && (
          <TagsView
            activeTags={activeTags} selectedTagId={selectedTagId} now={now}
            state={state} collapsed={collapsed}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} activeProjects={activeProjects} tagProjectFilter={tagProjectFilter}
            tagFilter={tagFilter} onSelectTag={setSelectedTagId} onAddTag={addTag} onRenameTag={renameTag}
            onDeleteTag={deleteTag} onReorderTags={reorderTags} onTagProjectIdsChange={(ids) => updateScopedProjectFilter('tags', 'tagProjectIds', ids)}
            onTagFilterChange={(tagFilter) => updatePageFilterSettings({ tagFilter })} onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            onSetChildDisplay={setChildDisplaySelection} onAddCard={openNewCard} onEditCard={openCardEditor}
            onUpdateCard={updateCard} onCycleStatus={cycleCardStatus} onToggleCollapse={toggleCardCollapse}
            onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition} onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {view === 'statistics' && <StatisticsView statistics={statistics} projects={activeProjects}
          selectedProjectIds={statisticsProjectFilter.selectedIds}
          onProjectIdsChange={(ids) => updateScopedProjectFilter('statistics', 'statisticsProjectIds', ids)} />}
        {view === 'habits' && <Suspense fallback={null}><HabitsPage projects={activeProjects} projectFilter={habitProjectFilter} focused={projectFocusEnabled}
          onProjectIdsChange={(ids) => updateScopedProjectFilter('habits', 'habitProjectIds', ids)}
          habitView={pageFilterSettings.habitView} onHabitViewChange={(habitView) => updatePageFilterSettings({ habitView })}
          habitStatisticsRange={pageFilterSettings.habitStatisticsRange} onHabitStatisticsRangeChange={(habitStatisticsRange) => updatePageFilterSettings({ habitStatisticsRange })} /></Suspense>}
        {view === 'settings' && (
          <SettingsView
            state={state} workspaceSummary={workspaceSummary} workspaceSummaryHidden={privacyHidesProjects}
            workspaceSummaryError={workspaceSummaryError} switching={storageSwitching}
            hiddenProjectIds={privacyHidesProjects ? privateProjectIds : new Set()}
            dataManagementLocateTarget={dataManagementLocateTarget}
            requestedLocation={settingsLocationHydratedRef.current
              ? settingsLocation
              : pageFilterSettings.settingsLocation || DEFAULT_PAGE_FILTER_SETTINGS.settingsLocation}
            onLocationChange={handleSettingsLocationChange}
            purchaseStatus={purchaseStatus}
            setState={setState} setBoardHeightMode={setBoardHeightMode}
            onCreate={(name, parentDirectory) => selectDatabase('create', name, parentDirectory)} onChoose={() => selectDatabase('choose')} onUseDefault={(id) => selectDatabase('default', id)}
            onDeleteWorkspace={(id) => selectDatabase('delete', id)}
            onOpenBoardLayoutTuner={() => {
              setBoardLayoutTuning({ ...state.displaySettings.customBoardLayout })
              setBoardLayoutTunerOpen(true)
              setView('boards')
            }}
            onCreateTheme={() => openThemeEditor(null)} onEditTheme={openThemeEditor} onDeleteTheme={deleteTheme}
            onPermanentlyDelete={permanentlyDelete}
            onShowNotice={showNotice}
          />
        )}
        </Suspense>
      </AppLayout>
      {locationReveal && locatedSearchResult?.returnable !== false && <div className="project-location-banner" role="status">
        <span>{formatLocalized('正在定位“{card}”', 'Locating “{card}”', { card: locationReveal.cardTitle })}</span>
        <button type="button" onClick={() => finishLocationReveal(true)}>{localize('返回原位置', 'Return to previous location')}</button>
        <button type="button" className="secondary" onClick={() => finishLocationReveal(false)}>{localize('留在当前位置', 'Stay here')}</button>
      </div>}
      {dataManagementLocateTarget && <div className="project-location-banner" role="status">
        <span>{dataManagementLocateTarget.inherited
          ? formatLocalized('“{source}”的状态继承自“{owner}”，已定位到上级数据', '“{source}” inherits its status from “{owner}”; located the owning item', { source: dataManagementLocateTarget.sourceTitle, owner: dataManagementLocateTarget.title })
          : formatLocalized('正在数据管理中定位“{title}”', 'Locating “{title}” in Data Management', { title: dataManagementLocateTarget.title })}</span>
        {dataManagementLocateTarget.returnable !== false && <>
          <button type="button" onClick={() => finishDataManagementLocation(true)}>{localize('返回原位置', 'Return to previous location')}</button>
          <button type="button" className="secondary" onClick={() => finishDataManagementLocation(false)}>{localize('留在当前位置', 'Stay here')}</button>
        </>}
      </div>}
      {searchOpen && <Suspense fallback={null}><SearchDialog state={{ ...state, projects: visibleProjects }} filterSettings={pageFilterSettings.search}
        privateProjectIds={privateProjectIds}
        projectScopeIds={searchableProjectIds}
        initialQuery={searchSessionRef.current.query} initialResultScrollTop={searchSessionRef.current.resultScrollTop}
        onSessionChange={updateSearchSession}
        onFilterSettingsChange={updateSearchFilters}
        onClose={closeSearch} onOpenResult={openSearchResult} /></Suspense>}
      {editingCard && editingCard.kind === 'note' && !isNotesViewActive && !editingCardAnchor && (
        <NoteCardEditModal card={editingCard} onClose={closeCardEditor} onChange={(patch) => {
          return updateCard(editingCard.id, patch, editingCard)
        }} />
      )}
      {editingCard && editingCardAnchor && (
        <CardEditorPopover
          card={editingCard}
          waiting={editingCardWaiting}
          anchor={editingCardAnchor}
          hasChildren={editingCardExecutionContext
            ? editingCardExecutionContext.hierarchy.directChildCount > 0
            : (editingCard.directChildCount || childrenByParentId.get(editingCard.id)?.length || 0) > 0}
          onChange={handleEditorChange}
          onEditField={handleEditorEditField}
          onBatchAddChildren={!editingCard.repeatEnabled && !editingCard.repeatInstance ? () => {
            setBatchAddTarget({ boardId: editingCard.boardId, parentId: editingCard.id, name: localizeGeneratedName(editingCard.title, editingCard.titleAutoGenerated), kind: editingCard.kind })
            closeCardEditor()
          } : undefined}
          projects={activeProjects}
          boards={state.boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && activeProjectIds.has(board.projectId))}
          onMove={(targetBoardId) => { moveCard(editingCard.id, targetBoardId); closeCardEditor() }}
          onToggleRepeatPaused={() => {
            const paused = !editingCard.repeatPaused
            const changedAt = new Date()
            let repeatStart = editingCard.repeatStart
            if (!paused) {
              const anchor = new Date(editingCard.repeatStart || editingCard.createdAt)
              repeatStart = Number.isFinite(anchor.getTime())
                ? dateTimeInputValue(nextRepeatOccurrence(editingCard, anchor, changedAt))
                : defaultRepeatStartValue(editingCard.repeatUnit, state.scheduleSettings.repeatDefaultStartTime, state.scheduleSettings.repeatHourlyStartMinute, changedAt)
            }
            setRepeatPaused(editingCard.id, paused, changedAt)
            setEditingCard({
              ...editingCard,
              repeatPaused: paused,
              repeatPausedAt: paused ? changedAt.toISOString() : null,
              repeatStart,
              updatedAt: changedAt.toISOString()
            })
          }}
          onSetCardType={(type) => { void convertCardKind(editingCard.id, type) }}
          onDelete={() => { void updateCard(editingCard.id, { status: 'deleted' }, editingCard) }}
          onShowInfo={() => setInfoCardId(editingCard.id)}
          hideRepeat={view === 'overdue' && scheduleTabRef.current === 'calendar' && calendarView !== 'today'}
          onLocate={view !== 'now' && (view !== 'boards' || Boolean(activeProjectTagViews?.activeViewId)) && editingCard.status !== 'deleted'
            && state.boards.some((board) => board.id === editingCard.boardId && board.id !== INBOX_BOARD_ID && board.status === 'active'
            && state.projects.some((project) => project.id === board.projectId && !project.deletedAt && !project.archivedAt))
            ? () => locateCardInProject(editingCard.id, editingCard.boardId) : undefined}
          onClose={closeCardEditor}
        />
      )}
      {cardInfo && <CardInfoModal {...cardInfo} tags={state.tags} onClose={() => setInfoCardId(null)} />}
      {versionHistoryNoteId && <NoteVersionPanel noteId={versionHistoryNoteId} onClose={() => setVersionHistoryNoteId(null)}
        onRestored={(markdown) => {
          setEditingCard((current) => current?.id === versionHistoryNoteId ? { ...current, content: markdown } : current)
          setState((current) => current ? { ...current, boards: current.boards.map((board) => ({
            ...board,
            cards: board.cards.map((card) => card.id === versionHistoryNoteId ? { ...card, content: markdown } : card)
          })) } : current)
          window.dispatchEvent(new CustomEvent('yishankanban:note-editor-mode-changed', { detail: { noteId: versionHistoryNoteId } }))
        }} />}
      {batchAddTarget && <BatchAddCardsModal
        targetName={batchAddTarget.name}
        childMode={Boolean(batchAddTarget.parentId)}
        onClose={() => setBatchAddTarget(null)}
        onAdd={submitBatchCards}
      />}
      {pendingCalendarRange && <CalendarAddCardModal startAt={pendingCalendarRange.startAt} dueAt={pendingCalendarRange.dueAt}
        projects={activeProjects} boards={state.boards}
        initialProjectId={calendarProjectIds.size === 1 ? [...calendarProjectIds][0] : ''}
        initialBoardId={calendarProjectIds.size === 1 ? projectInboxBoardId([...calendarProjectIds][0]) : INBOX_BOARD_ID}
        onProjectChange={ensureProjectBoardShells}
        onClose={() => setPendingCalendarRange(null)} onCreate={confirmCalendarCard} />}
      {editingBoard && <BoardEditorModal value={editingBoard} onChange={setEditingBoard} onClose={() => setEditingBoard(null)} onSave={saveBoard} />}
      {themeEditor && (
        <ThemeEditorModal
          palette={state.themeSettings.customDraft}
          initialTitle={themeEditor.themeId ? state.themeSettings.themes.find((t) => t.id === themeEditor.themeId)?.title || '' : ''}
          editing={Boolean(themeEditor.themeId)}
          onChange={updateThemeEditorPalette}
          onCancel={cancelThemeEditor}
          onSave={saveThemeEditor}
        />
      )}
      {boardLayoutTestingEnabled && boardLayoutTunerOpen && <BoardLayoutTuner value={boardLayoutTuning} onChange={setBoardLayoutTuning}
        onReset={() => setBoardLayoutTuning({ ...DEFAULT_BOARD_LAYOUT_TUNING })}
        onCancel={() => setBoardLayoutTunerOpen(false)}
        onSave={() => {
          setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, customBoardLayout: { ...boardLayoutTuning } } } : current)
          setBoardLayoutTunerOpen(false)
        }} />}
      {projectManagerOpen && (
        <ProjectManagerModal
          projects={visibleProjects}
          onClose={() => setProjectManagerOpen(false)}
          onAdd={addProject}
          onRename={renameProject}
          onReorder={reorderProjects}
          onDelete={handleProjectDelete}
          onRestore={restoreProject}
        />
      )}
      {requestedProjectRenameId && <ProjectRenameModal requestedProjectId={requestedProjectRenameId} />}
      <HistoryNotice notice={importantNotice || shortcutNotice || historyNotice} important={Boolean(importantNotice)} />
      <HoverTooltipPortal hoverTooltip={hoverTooltip} />
      <AppDialogPopoverHost />
      </ScheduleSettingsProvider>
      </ShortcutSettingsProvider>
      </AssignmentDestinationProvider>
    </LanguageProvider>
    </CardStatusFeedbackProvider>
  )
}

export default App
