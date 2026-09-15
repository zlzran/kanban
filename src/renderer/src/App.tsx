import { activateLanguage, formatLocalized, localize, localizeGeneratedName } from './contexts/LanguageContext'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cardFilterStatus, cardStartBlockers, dateTimeInputValue, isCardEffectivelyDeleted } from './domain/cardLifecycle'
import { createBoardAppOperations } from './operations/boardAppOperations'
import { SearchDialog } from './features/search/SearchDialog'
import type { SearchResultType } from '../../shared/types'
import { DEFAULT_PAGE_FILTER_SETTINGS, DEFAULT_THEME_PALETTE, DEFAULT_SHORTCUTS, INBOX_BOARD_ID, COLORS, STATUS_VIEW_ID, STATUS_VIEW_STATUSES } from '../../shared/constants'
import { uid } from '../../shared/utils'
import { useAppBootstrap } from './hooks/useAppBootstrap'
import { useAutosave } from './hooks/useAutosave'
import { useBoardsViewport } from './hooks/useBoardsViewport'
import { useFocusTimer } from './hooks/useFocusTimer'
import { useHoverTooltip, type HoverTooltip } from './hooks/useHoverTooltip'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useRepeatExpander } from './hooks/useRepeatExpander'
import { useUndoRedo } from './hooks/useUndoRedo'
import { CardEditorPopover } from './features/boards/CardEditorPopover'
import { BoardEditorModal } from './features/boards/BoardEditorModal'
import { ProjectManagerModal } from './features/projects/ProjectManagerModal'
import { ProjectRenameModal } from './features/projects/ProjectRenameModal'
import { ThemeEditorModal } from './features/themes/ThemeEditorModal'
import { BoardsView } from './features/boards/BoardsView'
import { InboxView } from './features/inbox/InboxView'
import { ImportantView } from './features/important/ImportantView'
import { ScheduleView } from './features/overdue/ScheduleView'
import { TagsView } from './features/tags/TagsView'
import { HistoryNotice, HoverTooltipPortal } from './layouts/GlobalOverlays'
import { type AppView } from './layouts/AppSidebar'
import { SettingsView, StatisticsView } from './layouts/SettingsAndStats'
import { AppLayout, type AppLayoutSurfaceBrightness } from './layouts/AppLayout'
import { ScheduleSettingsProvider } from './contexts/ScheduleSettingsContext'
import { LanguageProvider } from './contexts/LanguageContext'
import type { BoardParentDisplay } from './features/boards/cardDisplayUtils'
import { hideRepeatedCards, mergeRepeatedCards } from './features/boards/cardDisplayUtils'
import { AppDialogPopoverHost, showAppAlert, showAppConfirm } from './components/feedback/AppDialogPopover'
import { boardListDescription, cardCountDescription, projectDeletionImpact } from './domain/deletionImpact'

// 暂时关闭操作完成浮层；保留通知生成与展示代码，后续可直接恢复为 true。
const OPERATION_NOTICE_OVERLAY_ENABLED = false

function App(): React.JSX.Element {
  const [state, setState] = useState<BoardState | null>(null)
  const [view, setView] = useState<AppView>('boards')
  const [editingCard, setEditingCard] = useState<BoardCard | null>(null)
  const [editingCardAnchor, setEditingCardAnchor] = useState<DOMRect | null>(null)
  const [editingBoard, setEditingBoard] = useState<{ id: string | null; title: string } | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)
  const [locatedSearchResult, setLocatedSearchResult] = useState<{ type: SearchResultType; id: string } | null>(null)
  const [projectManagerOpen, setProjectManagerOpen] = useState(false)
  const [themeEditor, setThemeEditor] = useState<{ themeId: string | null; previousActiveThemeId: string; previousDraft: ThemePalette } | null>(null)
  const [requestedProjectRenameId, setRequestedProjectRenameId] = useState<string | null>(null)
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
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
  const [inlineEditingCardId, setInlineEditingCardId] = useState<string | null>(null)
  const [inlineEditingCardField, setInlineEditingCardField] = useState<'title' | 'content'>('title')
  const [inlineEditingBoardId, setInlineEditingBoardId] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const [storageSwitching, setStorageSwitching] = useState(false)
  const [hasMoreBoardsRight, setHasMoreBoardsRight] = useState(false)
  const [hasMoreBoardsBelow, setHasMoreBoardsBelow] = useState(false)
  const boardsViewportRef = useRef<HTMLDivElement | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const shortcutNoticeTimerRef = useRef<number | null>(null)
  const childDisplaySelections = state?.pageFilterSettings.childDisplaySettings || DEFAULT_PAGE_FILTER_SETTINGS.childDisplaySettings
  const setChildDisplaySelections = useCallback<React.Dispatch<React.SetStateAction<Record<string, ChildDisplay>>>>((value) => {
    setState((current) => {
      if (!current) return current
      const selections = typeof value === 'function'
        ? value(current.pageFilterSettings.childDisplaySettings)
        : value
      if (selections === current.pageFilterSettings.childDisplaySettings) return current
      const next = {
        ...current,
        pageFilterSettings: { ...current.pageFilterSettings, childDisplaySettings: selections }
      }
      void window.api.saveBoards(next).catch((error) => console.error('保存子卡片筛选失败', error))
      return next
    })
  }, [])

  const hoverTooltip: HoverTooltip | null = useHoverTooltip()
  const {
    undo: undoLastOperation,
    redo: redoLastOperation,
    clearHistory: clearOperationHistory,
    historyNotice,
    showNotice,
    markSnapshotIgnoredNext
  } = useUndoRedo({ state, setState, setBoardDisplaySelections, uid })

  useAppBootstrap({
    state, view, setState, setView,
    setBoardDisplaySelections:
      setBoardDisplaySelections as unknown as React.Dispatch<React.SetStateAction<Record<string, unknown>>>,
    setActiveProjectId, activeProjectId
  })
  useAutosave(state, storageSwitching, saveTimerRef)
  useRepeatExpander(setState, markSnapshotIgnoredNext, setNow)
  useFocusTimer({ state, setState, markSnapshotIgnoredNext, now, setNow })

  const updateFilterState = useCallback((updater: (current: BoardState) => BoardState): void => {
    setState((current) => {
      if (!current) return current
      const next = updater(current)
      if (next === current) return current
      void window.api.saveBoards(next).catch((error) => console.error('保存页面筛选失败', error))
      return next
    })
  }, [])
  const updatePageFilterSettings = useCallback((patch: Partial<BoardState['pageFilterSettings']>): void => {
    updateFilterState((current) => ({
      ...current,
      pageFilterSettings: { ...current.pageFilterSettings, ...patch }
    }))
  }, [updateFilterState])
  const showShortcutNotice = useCallback((message: string): void => {
    if (shortcutNoticeTimerRef.current !== null) window.clearTimeout(shortcutNoticeTimerRef.current)
    setShortcutNotice(message)
    shortcutNoticeTimerRef.current = window.setTimeout(() => {
      shortcutNoticeTimerRef.current = null
      setShortcutNotice(null)
    }, 3500)
  }, [])
  useEffect(() => () => {
    if (shortcutNoticeTimerRef.current !== null) window.clearTimeout(shortcutNoticeTimerRef.current)
  }, [])
  const setSelectedTagId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>((value) => {
    setState((current) => {
      if (!current) return current
      const selectedTagId = typeof value === 'function'
        ? value(current.pageFilterSettings.selectedTagId)
        : value
      if (selectedTagId === current.pageFilterSettings.selectedTagId) return current
      const next = { ...current, pageFilterSettings: { ...current.pageFilterSettings, selectedTagId } }
      void window.api.saveBoards(next).catch((error) => console.error('保存标签筛选失败', error))
      return next
    })
  }, [])
  const setScheduleTab = useCallback<React.Dispatch<React.SetStateAction<BoardState['pageFilterSettings']['scheduleTab']>>>((value) => {
    setState((current) => {
      if (!current) return current
      const scheduleTab = typeof value === 'function'
        ? value(current.pageFilterSettings.scheduleTab)
        : value
      if (scheduleTab === current.pageFilterSettings.scheduleTab) return current
      const next = { ...current, pageFilterSettings: { ...current.pageFilterSettings, scheduleTab } }
      void window.api.saveBoards(next).catch((error) => console.error('保存计划页签失败', error))
      return next
    })
  }, [])

  const activeProjects = useMemo(() => state?.projects.filter((p) => !p.deletedAt && !p.archivedAt).sort((a, b) => a.sort - b.sort) ?? [], [state])
  const activeTags = useMemo(() => state?.tags.filter((t) => !t.deletedAt).sort((a, b) => a.sort - b.sort) ?? [], [state])
  const activeProjectIds = useMemo(() => new Set(activeProjects.map((p) => p.id)), [activeProjects])
  const pageFilterSettings = state?.pageFilterSettings || DEFAULT_PAGE_FILTER_SETTINGS
  const selectedTagId = pageFilterSettings.selectedTagId
  const scheduleTab = pageFilterSettings.scheduleTab
  const calendarView = pageFilterSettings.calendarView
  const calendarFilter = pageFilterSettings.calendarFilter
  const scheduleFilter = pageFilterSettings.scheduleFilter
  const overdueFilter = pageFilterSettings.overdueFilter
  const calendarFlaggedOnly = pageFilterSettings.calendarFlaggedOnly
  const scheduleFlaggedOnly = pageFilterSettings.scheduleFlaggedOnly
  const overdueFlaggedOnly = pageFilterSettings.overdueFlaggedOnly
  const mergeRepeats = pageFilterSettings.mergeRepeats
  const tagCardStatus = pageFilterSettings.tagCardStatus
  const calendarProjectIds = useMemo(() => new Set(pageFilterSettings.calendarProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.calendarProjectIds])
  const scheduleProjectIds = useMemo(() => new Set(pageFilterSettings.scheduleProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.scheduleProjectIds])
  const tagProjectIds = useMemo(() => new Set(pageFilterSettings.tagProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.tagProjectIds])
  const importantProjectIds = useMemo(() => new Set(pageFilterSettings.importantProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.importantProjectIds])
  const overdueProjectIds = useMemo(() => new Set(pageFilterSettings.overdueProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.overdueProjectIds])
  const statisticsProjectIds = useMemo(() => new Set(pageFilterSettings.statisticsProjectIds.filter((id) => activeProjectIds.has(id))), [activeProjectIds, pageFilterSettings.statisticsProjectIds])
  const allCards = useMemo(() => state?.boards
    .filter((b) => b.id === INBOX_BOARD_ID || (b.status === 'active' && activeProjectIds.has(b.projectId)))
    .flatMap((b) => b.cards)
    .filter((card) => !isCardEffectivelyDeleted(state, card)) ?? [], [activeProjectIds, state])
  const selectedTagIds = useMemo(() => {
    const ids = new Set<string>()
    if (!selectedTagId || !state) return ids
    const visit = (tagId: string): void => {
      if (ids.has(tagId)) return
      ids.add(tagId)
      activeTags.filter((t) => t.parentId === tagId).forEach((t) => visit(t.id))
    }
    visit(selectedTagId)
    return ids
  }, [activeTags, selectedTagId, state])
  const taggedCards = useMemo(() => {
    if (!selectedTagIds.size) return []
    const projectBoardIds = tagProjectIds.size && state
      ? new Set(state.boards.filter((b) => b.id !== INBOX_BOARD_ID && b.status === 'active' && tagProjectIds.has(b.projectId)).map((b) => b.id))
      : null
    return allCards.filter((c) => c.status !== 'deleted'
      && (!projectBoardIds || projectBoardIds.has(c.boardId))
      && (tagCardStatus === 'all' || state && cardFilterStatus(state, c) === tagCardStatus)
      && c.tagIds.some((t) => selectedTagIds.has(t)))
  }, [allCards, selectedTagIds, state, tagCardStatus, tagProjectIds])
  const visibleTaggedCards = useMemo(() => mergeRepeats.tags
    ? hideRepeatedCards(taggedCards, allCards) : taggedCards,
  [allCards, mergeRepeats.tags, taggedCards])
  const tagBoard = useMemo<Board>(() => ({
    id: '__vistask_tags__', projectId: '', status: 'active', statusChangedAt: null, title: 'Tag', titleAutoGenerated: true, color: '#25ae9f', sort: 0, height: null,
    executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { waiting: true, staged: true, in_progress: true, done: true, abandoned: false, deleted: false }, cards: visibleTaggedCards
  }), [visibleTaggedCards])

  useEffect(() => {
    if (!activeTags.length) { if (selectedTagId) setSelectedTagId(null); return }
    if (!selectedTagId || !activeTags.some((t) => t.id === selectedTagId)) setSelectedTagId(activeTags[0].id)
  }, [activeTags, selectedTagId])
  const flaggedCards = useMemo(() => {
    const boardIds = importantProjectIds.size && state
      ? new Set(state.boards.filter((b) => b.status === 'active' && importantProjectIds.has(b.projectId)).map((b) => b.id)) : null
    return allCards.filter((c) => !c.isDirectory && (!boardIds || boardIds.has(c.boardId)) && c.flagged && c.status !== 'deleted'
      && Boolean(state?.importantSettings[cardFilterStatus(state, c, now)]))
  }, [allCards, importantProjectIds, now, state])
  const displayedFlaggedCards = useMemo(() => {
    const candidateIds = new Set<string>()
    for (const card of flaggedCards) {
      const descendants: BoardCard[] = []
      const pending = allCards.filter((candidate) => candidate.parentId === card.id)
      const visited = new Set<string>([card.id])
      while (pending.length) {
        const descendant = pending.shift()!
        if (visited.has(descendant.id)) continue
        visited.add(descendant.id)
        descendants.push(descendant)
        pending.push(...allCards.filter((candidate) => candidate.parentId === descendant.id))
      }
      if (!card.isDirectory || descendants.length === 0) {
        candidateIds.add(card.id)
        continue
      }
      descendants.filter((candidate) => !candidate.isDirectory && candidate.status !== 'deleted'
        && Boolean(state?.importantSettings[cardFilterStatus(state, candidate, now)]))
        .forEach((candidate) => candidateIds.add(candidate.id))
    }
    const candidates = allCards.filter((c) => candidateIds.has(c.id))
    return candidates
  }, [allCards, flaggedCards, now, state])
  const visibleFlaggedCards = useMemo(() => mergeRepeats.important
    ? hideRepeatedCards(displayedFlaggedCards, allCards) : displayedFlaggedCards,
  [allCards, displayedFlaggedCards, mergeRepeats.important])
  const importantBoard = useMemo<Board>(() => ({
    id: '__cardex_important__', projectId: '', status: 'active', statusChangedAt: null, title: localize('重要', 'Important'), titleAutoGenerated: true, color: '#e6a02d', sort: 0, height: null,
    executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...state?.importantSettings, deleted: false } as BoardFilter, cards: visibleFlaggedCards
  }), [state?.displaySettings.language, state?.importantSettings, visibleFlaggedCards])
  const overdueCards = useMemo(() => {
    const boardIds = overdueProjectIds.size && state
      ? new Set(state.boards.filter((b) => b.status === 'active' && overdueProjectIds.has(b.projectId)).map((b) => b.id)) : null
    return allCards.filter((c) => {
      if (c.isDirectory) return false
      if (boardIds && !boardIds.has(c.boardId)) return false
      if (c.status === 'deleted' || !c.dueAt || !state) return false
      const due = new Date(c.dueAt).getTime()
      return Number.isFinite(due) && due < now && overdueFilter[cardFilterStatus(state, c, now)]
    })
  }, [allCards, now, overdueFilter, overdueProjectIds, state])
  const filteredOverdueCards = useMemo(() => overdueFlaggedOnly ? overdueCards.filter((c) => c.flagged) : overdueCards, [overdueCards, overdueFlaggedOnly])
  const visibleOverdueCards = useMemo(() => mergeRepeats.overdue
    ? mergeRepeatedCards(filteredOverdueCards) : filteredOverdueCards,
  [filteredOverdueCards, mergeRepeats.overdue])
  const overdueBoard = useMemo<Board>(() => ({
    id: '__cardex_overdue__', projectId: '', status: 'active', statusChangedAt: null, title: localize('过期', 'Overdue'), titleAutoGenerated: true, color: '#d96767', sort: 0, height: null,
    executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...overdueFilter, deleted: false }, cards: visibleOverdueCards
  }), [overdueFilter, state?.displaySettings.language, visibleOverdueCards])
  const scheduledCards = useMemo(() => allCards
    .filter((c) => !c.isDirectory && c.status !== 'deleted' && c.dueAt && Number.isFinite(new Date(c.dueAt).getTime()))
    .sort((l, r) => {
      const dueDiff = new Date(r.dueAt as string).getTime() - new Date(l.dueAt as string).getTime()
      return dueDiff || new Date(r.updatedAt).getTime() - new Date(l.updatedAt).getTime()
    }), [allCards])
  const boardsById = useMemo(() => new Map(state?.boards.map((b) => [b.id, b]) || []), [state])
  const startBlockersById = useMemo<Record<string, string[]>>(() => state ? Object.fromEntries(
    allCards.filter((c) => c.status === 'in_progress').map((c) => [c.id, cardStartBlockers(state, c.id, now).map((b) => b.message)])
  ) : {}, [allCards, now, state])
  const statistics = useMemo(() => {
    const statisticsBoardIds = statisticsProjectIds.size && state
      ? new Set(state.boards.filter((board) => board.status === 'active' && statisticsProjectIds.has(board.projectId)).map((board) => board.id))
      : null
    const actionableCards = allCards.filter((card) => !card.isDirectory && (!statisticsBoardIds || statisticsBoardIds.has(card.boardId)))
    const currentCards = actionableCards.filter((c) => c.status === 'in_progress')
    const waitingCards = currentCards.filter((c) => state && cardStartBlockers(state, c.id, now).length > 0)
    const currentOverdue = currentCards.filter((c) => c.dueAt && new Date(c.dueAt).getTime() < now)
    const selectedFocusRecords = (state?.focusRecords || []).filter((record) =>
      !statisticsProjectIds.size || Boolean(record.projectId && statisticsProjectIds.has(record.projectId)))
    const totalPomodoros = selectedFocusRecords.reduce((sum, record) => sum + record.pomodoros, 0)
    const totalMinutes = selectedFocusRecords.reduce((sum, record) => sum + record.minutes, 0)
    const current = {
      started: currentCards.length - waitingCards.length,
      important: currentCards.filter((c) => c.flagged).length,
      overdue: currentOverdue.length,
      importantOverdue: currentOverdue.filter((c) => c.flagged).length,
      totalCompletedCards: actionableCards.filter((card) => card.status === 'done').length,
      totalPomodoros,
      totalHours: totalMinutes / 60
    }
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0)
    const monthStart = new Date(now); monthStart.setMonth(monthStart.getMonth() - 1)
    const period = (start: number) => {
      const completed = actionableCards.filter((c) => c.status === 'done' && new Date(c.updatedAt).getTime() >= start)
      const focusRecords = selectedFocusRecords.filter((record) => new Date(record.completedAt).getTime() >= start)
      const pomodoros = focusRecords.reduce((sum, record) => sum + record.pomodoros, 0)
      const minutes = focusRecords.reduce((sum, record) => sum + record.minutes, 0)
      return { completedCards: completed.length, pomodoros, hours: minutes / 60 }
    }
    return { current, today: period(todayStart.getTime()), week: period(now - 7 * 24 * 60 * 60 * 1000), month: period(monthStart.getTime()) }
  }, [allCards, now, state, statisticsProjectIds])
  const inboxBoard = useMemo(() => state?.boards.find((b) => b.id === INBOX_BOARD_ID) ?? null, [state])
  const displayedInboxBoard = useMemo<Board | null>(() => inboxBoard && state ? {
    ...inboxBoard, filter: {
      waiting: state.inboxSettings.waiting, staged: state.inboxSettings.staged,
      in_progress: state.inboxSettings.in_progress, done: state.inboxSettings.done,
      abandoned: state.inboxSettings.abandoned, deleted: false
    }
  } : null, [inboxBoard, state])
  const inboxVisibleCount = displayedInboxBoard?.cards.filter((c) => state && displayedInboxBoard.filter[cardFilterStatus(state, c, now)] !== false).length ?? 0
  const regularVisibleBoards = useMemo(() => {
    if (!state) return []
    const boards = state.boards.filter((b) => b.id !== INBOX_BOARD_ID && b.status === 'active' && activeProjectIds.has(b.projectId)).sort((a, b) => a.sort - b.sort)
    return activeProjectId ? boards.filter((b) => b.projectId === activeProjectId) : boards
  }, [activeProjectId, activeProjectIds, state])
  const activeProjectTagViews = activeProjectId ? state?.tagViewSettings[activeProjectId] : undefined
  const isStatusViewActive = Boolean(activeProjectId && activeProjectTagViews?.activeViewId === STATUS_VIEW_ID)
  const activeTagViewConfig = activeProjectTagViews?.views.find((c) => c.id === activeProjectTagViews.activeViewId)
  const visibleBoards = useMemo(() => {
    if (!state || !activeProjectId) return regularVisibleBoards
    if (activeProjectTagViews?.activeViewId === STATUS_VIEW_ID) {
      const statusTitles: Record<(typeof STATUS_VIEW_STATUSES)[number], string> = {
        staged: localize('将来某时', 'Someday'), in_progress: localize('进行中', 'In progress'),
        done: localize('已完成', 'Completed'), abandoned: localize('已放弃', 'Abandoned'), waiting: localize('等待中', 'Waiting')
      }
      const statusColors: Record<(typeof STATUS_VIEW_STATUSES)[number], string> = {
        staged: '#8b82b8', in_progress: '#25ae9f', done: '#69a779', abandoned: '#8a8f8c', waiting: '#d6a348'
      }
      const projectCards = state.boards
        .filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && board.projectId === activeProjectId)
        .flatMap((board) => board.cards)
        .filter((card) => card.status !== 'deleted' && !card.isDirectory)
      const generatedBoards = STATUS_VIEW_STATUSES.map((status, index): Board => {
        const boardId = `${STATUS_VIEW_ID}:${activeProjectId}:${status}`
        const statusCards = projectCards.filter((card) => cardFilterStatus(state, card) === status)
        return {
          id: boardId, projectId: activeProjectId, status: 'active', statusChangedAt: null,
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
    if (!activeTagViewConfig) return regularVisibleBoards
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
    const projectCards = state.boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && board.projectId === activeProjectId)
      .flatMap((board) => board.cards)
      .filter((card) => activeTagViewConfig.statuses[cardFilterStatus(state, card)])
    const combinations = dimensions.reduce<Array<Array<CardTag | null>>>((result, dimension) =>
      result.flatMap((combination) => dimension.values.map((value) => [...combination, value])), [[]])
    const generatedBoards = combinations.map((combination, index): Board => {
      const cards = projectCards.filter((card) => combination.every((value, dimensionIndex) => value
        ? card.tagIds.some((tagId) => descendantIds(value.id).has(tagId))
        : !card.tagIds.some((tagId) => dimensions[dimensionIndex].allValueIds.has(tagId))))
      const boardId = dimensions.length === 1
        ? `__tag_view__:${activeProjectId}:${combination[0]?.id || 'unassigned'}`
        : `__tag_view__:${activeProjectId}:combo:${combination.map((value) => encodeURIComponent(value?.id || 'unassigned')).join('|')}`
      const title = combination.map((value, dimensionIndex) => value
        ? localizeGeneratedName(value.title, value.titleAutoGenerated)
        : formatLocalized('无{category}标签', 'No {category} tag', {
          category: localizeGeneratedName(dimensions[dimensionIndex].category.title, dimensions[dimensionIndex].category.titleAutoGenerated)
        })).join(' · ')
      return {
        id: boardId, projectId: activeProjectId, status: 'active', statusChangedAt: null,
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
  }, [activeProjectId, activeProjectTagViews, activeTagViewConfig, activeTags, regularVisibleBoards, state])
  const isTagViewActive = Boolean(activeProjectId && activeTagViewConfig && activeTagViewConfig.categoryTagIds.length > 0
    && activeTagViewConfig.categoryTagIds.every((categoryId) => activeTags.some((tag) => tag.parentId === categoryId)))
  const visibleBoardLayoutKey = visibleBoards.map((b) => b.id).join('|')
  const selectedProject = activeProjectId ? activeProjects.find((p) => p.id === activeProjectId) || null : null
  const visibleProjectCardCount = new Set(visibleBoards.flatMap((b) => b.cards.map((c) => c.id))).size
  const selectedProjectFocusStats = useMemo(() => {
    if (!selectedProject || !state) return { minutes: 0, pomodoros: 0 }
    const cards = state.boards
      .filter((board) => board.projectId === selectedProject.id && board.status !== 'deleted')
      .flatMap((board) => board.cards)
      .filter((card) => card.status !== 'deleted')
    const boards = state.boards.filter((board) => board.projectId === selectedProject.id && board.status !== 'deleted')
    return {
      minutes: selectedProject.focusMinutes + boards.reduce((total, board) => total + board.focusMinutes, 0)
        + cards.reduce((total, card) => total + card.focusMinutes, 0),
      pomodoros: selectedProject.pomodoroCount + boards.reduce((total, board) => total + board.pomodoroCount, 0)
        + cards.reduce((total, card) => total + (card.pomodoroCount > 0 ? card.pomodoroCount : card.focusMinutes / 50), 0)
    }
  }, [selectedProject, state])
  const currentPageFocusKey = view === 'boards'
    ? `boards:${activeProjectId || 'none'}:${activeProjectTagViews?.activeViewId || 'main'}`
    : view === 'overdue' ? `overdue:${scheduleTab}` : view
  const currentPageFocusTarget = pageFilterSettings.pageFocusTargets[currentPageFocusKey] || null
  const selectCurrentPageFocusTarget = useCallback((type: 'board' | 'card', id: string): void => {
    updateFilterState((current) => {
      const previous = current.pageFilterSettings.pageFocusTargets[currentPageFocusKey]
      if (previous?.type === type && previous.id === id) return current
      return {
        ...current,
        pageFilterSettings: {
          ...current.pageFilterSettings,
          pageFocusTargets: {
            ...current.pageFilterSettings.pageFocusTargets,
            [currentPageFocusKey]: { type, id }
          }
        }
      }
    })
  }, [currentPageFocusKey, updateFilterState])
  const handlePageFocusPointerDown = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    const element = (event.target as Element).closest<HTMLElement>('[data-page-focus-type][data-page-focus-id]')
    if (!element || !event.currentTarget.contains(element)) return
    const type = element.dataset.pageFocusType
    const id = element.dataset.pageFocusId
    if ((type !== 'board' && type !== 'card') || !id) return
    selectCurrentPageFocusTarget(type, id)
  }, [selectCurrentPageFocusTarget])

  useLayoutEffect(() => {
    const elements = document.querySelectorAll<HTMLElement>('[data-page-focus-type][data-page-focus-id]')
    elements.forEach((element) => {
      const selected = Boolean(currentPageFocusTarget
        && element.dataset.pageFocusType === currentPageFocusTarget.type
        && element.dataset.pageFocusId === currentPageFocusTarget.id)
      element.classList.toggle('current-page-focus', selected)
      if (selected) element.setAttribute('aria-current', 'true')
      else element.removeAttribute('aria-current')
    })
  }, [currentPageFocusKey, currentPageFocusTarget, visibleBoards, view])
  const shortcuts = state?.shortcuts || DEFAULT_SHORTCUTS
  useBoardsViewport({ boardsViewportRef, view, activeProjectId, boardColumns: state?.displaySettings.boardColumns, boardWidth: state?.displaySettings.boardWidth, visibleBoardLayoutKey, locatedSearchResult, setLocatedSearchResult, setHasMoreBoardsRight, setHasMoreBoardsBelow })

  const ops = createBoardAppOperations({ state, setState, activeProjectId, activeProjects, activeTags, activeTagViewConfig, allCards, selectedTagId, dragCardId, dragCardTargetId, dragCardTargetBoardId, themeEditor, editingCard, editingBoard, setEditingCard, setEditingCardAnchor, setEditingBoard, setInlineEditingCardField, setInlineEditingCardId, setInlineEditingBoardId, setCollapsed, setChildDisplaySelections, setSelectedTagId, setProjectManagerOpen, setActiveProjectId, setDragBoardId, setDragBoardTargetId, setFilterBoardId, setDragCardId, setDragCardTargetId, setDragCardTargetBoardId, setNow, setStorageSwitching, setView, setBoardDisplaySelections, setThemeEditor, setSearchOpen, setLocatedSearchResult, clearOperationHistory, markSnapshotIgnoredNext, showNotice, dragBoardIdRef, dragBoardTargetIdRef, saveTimerRef, cardFilterStatus })
  const { updateBoard, setBoardExecutionMode, setBoardHeight, setBoardHeightMode, updateCard, completeRepeatOccurrence, openNewCard, openCardEditor, closeCardEditor, addBoard, addInboxCard, saveBoard, addProject, selectActiveProject, renameProject, setProjectDeleted, archiveProject, reorderProjects, previewBoardOrder, dropBoard, finishBoardDrag, setBoardStatus, restoreProject, restoreCard, restoreTag, permanentlyDelete, toggleCollapse, setChildDisplaySelection, addTag, renameTag, deleteTag, reorderTags, confirmCardCanStart, cycleCardStatus, moveCard, moveCardInTagView, startCardDrag, previewCardPosition, startFocus, startBoardFocus, startProjectFocus, pauseFocus, stopFocus, selectDatabase, locateCardInProject, openSearchResult, openThemeEditor, updateThemeEditorPalette, cancelThemeEditor, saveThemeEditor, deleteTheme } = ops
  const rememberCreatedCardFocus = useCallback((cardId: string): void => {
    selectCurrentPageFocusTarget('card', cardId)
  }, [selectCurrentPageFocusTarget])
  const addSiblingToFocusedCard = useCallback((): void => {
    if (currentPageFocusTarget?.type !== 'card') return
    const card = allCards.find((candidate) => candidate.id === currentPageFocusTarget.id)
    if (!card || card.status === 'deleted') return
    if (card.repeatInstance) {
      showShortcutNotice(localize('重复子卡片由重复规则自动生成，不允许手动添加同级卡片。', 'Recurring child cards are generated automatically and do not allow manually added siblings.'))
      return
    }
    rememberCreatedCardFocus(openNewCard(card.boardId, card.parentId, card.id))
  }, [allCards, currentPageFocusTarget, openNewCard, rememberCreatedCardFocus, showShortcutNotice])
  const addChildToFocusedCard = useCallback((): void => {
    if (currentPageFocusTarget?.type !== 'card') return
    const card = allCards.find((candidate) => candidate.id === currentPageFocusTarget.id)
    if (!card || card.status === 'deleted') return
    if (card.repeatEnabled || card.repeatInstance) {
      showShortcutNotice(localize('子卡片通过重复规则自动生成，不允许手动添加。', 'Child cards are generated automatically by the recurrence and cannot be added manually.'))
      return
    }
    rememberCreatedCardFocus(openNewCard(card.boardId, card.id))
  }, [allCards, currentPageFocusTarget, openNewCard, rememberCreatedCardFocus, showShortcutNotice])
  const moveCardSelection = useCallback((direction: 'up' | 'down' | 'left' | 'right'): boolean => {
    if (currentPageFocusTarget?.type !== 'card') return false
    const pageRoot = document.querySelector<HTMLElement>('main.page-workspace')
    if (!pageRoot) return false
    const visibleCardElements = Array.from(pageRoot.querySelectorAll<HTMLElement>('[data-page-focus-type="card"][data-page-focus-id]'))
      .filter((element) => element.getClientRects().length > 0)
    const currentElement = visibleCardElements.find((element) => element.classList.contains('current-page-focus')
      && element.dataset.pageFocusId === currentPageFocusTarget.id)
      || visibleCardElements.find((element) => element.dataset.pageFocusId === currentPageFocusTarget.id)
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

    const card = allCards.find((candidate) => candidate.id === currentPageFocusTarget.id)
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

    const childIds = new Set(allCards.filter((candidate) => candidate.parentId === card.id && candidate.status !== 'deleted').map((candidate) => candidate.id))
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
  }, [allCards, currentPageFocusTarget, selectCurrentPageFocusTarget, showShortcutNotice])
  useKeyboardShortcuts({
    shortcuts, view, activeProjects, activeProjectId, setSearchOpen, setView, setScheduleTab,
    setActiveProjectId, setState, undo: undoLastOperation, redo: redoLastOperation,
    onNewSiblingCard: addSiblingToFocusedCard, onNewChildCard: addChildToFocusedCard,
    onMoveCardSelection: moveCardSelection
  })

  if (!state) return <div className="loading-screen">{localize("正在打开 Vistask…", "Opening Vistask…")}</div>
  activateLanguage(state.displaySettings.language)
  const activeSavedTheme = state.themeSettings.themes.find((t) => t.id === state.themeSettings.activeThemeId)
  const surfacePalette = state.themeSettings.activeThemeId === 'custom' ? state.themeSettings.customDraft : activeSavedTheme || DEFAULT_THEME_PALETTE
  const surfaceBrightness: AppLayoutSurfaceBrightness = { project: surfacePalette.projectBrightness, board: surfacePalette.boardBrightness, card: surfacePalette.cardBrightness }
  const surfaceThemeColor = surfacePalette.color
  const focusTargetType = state.focus?.targetType || 'card'
  const focusCard = focusTargetType === 'card' ? allCards.find((c) => c.id === state.focus?.cardId) || null : null
  const focusBoard = focusTargetType === 'board' ? state.boards.find((board) => board.id === state.focus?.cardId) || null : null
  const focusProject = state.focus?.targetType === 'project' ? state.projects.find((project) => project.id === state.focus?.cardId) || null : null
  const focusTargetTitle = focusProject
    ? localizeGeneratedName(focusProject.title, focusProject.titleAutoGenerated)
    : focusBoard ? localizeGeneratedName(focusBoard.title || '未命名看板', focusBoard.titleAutoGenerated)
      : focusCard ? localizeGeneratedName(focusCard.title || '无标题', focusCard.titleAutoGenerated || !focusCard.title) : null
  const focusRemaining = state.focus ? (state.focus.running ? state.focus.endsAt - now : state.focus.remainingMs) : 0
  const fixedBoardWidthPixels = state.displaySettings.boardWidth === 'auto' ? null : ({ narrow: 220, medium: 276, wide: 340 } as const)[state.displaySettings.boardWidth]
  const fixedBoardColumns = state.displaySettings.boardColumns === 'auto' ? null : state.displaySettings.boardColumns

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
    if (await updateCard(nextCard.id, nextCard)) setEditingCard(nextCard)
  }
  const handleEditorEditField = (field: 'title' | 'content'): void => {
    const cardId = editingCard!.id
    closeCardEditor(); setInlineEditingCardField(field); setInlineEditingCardId(cardId)
  }
  const handleBoardFilterChange = (boardId: string, filter: BoardFilter): void => {
    updateFilterState((current) => ({
      ...current,
      boards: current.boards.map((board) => board.id === boardId ? { ...board, filter } : board)
    }))
  }
  const handleTagViewChange = (projectId: string, settings: ProjectTagViewSettings): void => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    setState((c) => {
      if (!c) return c
      const next = { ...c, tagViewSettings: { ...c.tagViewSettings, [projectId]: settings } }
      void window.api.saveBoards(next).catch((e) => console.error('保存项目视图配置失败', e))
      return next
    })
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
    setState((current) => {
      if (!current) return current
      const settings = current.tagViewSettings[activeProjectId]
      const activeConfig = settings?.views.find((config) => config.id === settings.activeViewId)
      if (!settings || !activeConfig) return current
      const visibleIds = new Set(visibleBoards.map((board) => board.id))
      const boardOrder = [
        ...activeConfig.boardOrder.filter((boardId) => visibleIds.has(boardId)),
        ...visibleBoards.map((board) => board.id).filter((boardId) => !activeConfig.boardOrder.includes(boardId))
      ]
      const from = boardOrder.indexOf(draggedId)
      const to = boardOrder.indexOf(targetId)
      if (from < 0 || to < 0) return current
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
      void window.api.saveBoards(next).catch((error) => console.error('保存标签视图看板顺序失败', error))
      return next
    })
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
    setState((current) => {
      if (!current) return current
      const settings = current.tagViewSettings[activeProjectId]
      if (!settings || settings.activeViewId !== STATUS_VIEW_ID) return current
      const visibleIds = new Set(visibleBoards.map((board) => board.id))
      const statusViewBoardOrder = [
        ...(settings.statusViewBoardOrder || []).filter((boardId) => visibleIds.has(boardId)),
        ...visibleBoards.map((board) => board.id).filter((boardId) => !(settings.statusViewBoardOrder || []).includes(boardId))
      ]
      const from = statusViewBoardOrder.indexOf(draggedId)
      const to = statusViewBoardOrder.indexOf(targetId)
      if (from < 0 || to < 0) return current
      const [moving] = statusViewBoardOrder.splice(from, 1)
      statusViewBoardOrder.splice(to, 0, moving)
      const next = {
        ...current,
        tagViewSettings: {
          ...current.tagViewSettings,
          [activeProjectId]: { ...settings, statusViewBoardOrder }
        }
      }
      void window.api.saveBoards(next).catch((error) => console.error('保存状态视图看板顺序失败', error))
      return next
    })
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
    const card = state.boards.flatMap((board) => board.cards).find((candidate) => candidate.id === cardId)
    if (!card || card.status === 'deleted' || cardFilterStatus(state, card, now) === targetStatus) return

    if (targetStatus === 'waiting') {
      const blockers = cardStartBlockers(state, cardId, now)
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
    const impact = projectDeletionImpact(state, project.id)
    const confirmed = await showAppConfirm({
      title: localize('删除项目？', 'Delete project?'),
      message: formatLocalized('“{name}”将移到已删除，项目下的数据会保留，可随时恢复。\n\n{boards}\n{cards}', '“{name}” will be moved to Deleted. Its data will be kept and can be restored.\n\n{boards}\n{cards}', {
        name: localizeGeneratedName(project.title, project.titleAutoGenerated), boards: boardListDescription(impact), cards: cardCountDescription(impact)
      }),
      confirmLabel: localize('删除', 'Delete'),
      danger: true,
      verificationText: impact.totalCardCount > 10 ? localizeGeneratedName(project.title, project.titleAutoGenerated) : undefined
    })
    if (confirmed) setProjectDeleted(project.id, true)
  }
  return (
    <LanguageProvider language={state.displaySettings.language}>
      <ScheduleSettingsProvider value={state.scheduleSettings}>
      <AppLayout
        view={view}
        fontSize={state.displaySettings.fontSize}
        surfaceThemeColor={surfaceThemeColor}
        surfaceBrightness={surfaceBrightness}
        surfacePalette={surfacePalette}
        activeProjects={activeProjects}
        activeProjectId={activeProjectId}
        requestedProjectRenameId={requestedProjectRenameId}
        selectedProject={selectedProject}
        visibleProjectCardCount={visibleProjectCardCount}
        projectFocusMinutes={selectedProjectFocusStats.minutes}
        projectPomodoroCount={selectedProjectFocusStats.pomodoros}
        visibleBoards={visibleBoards}
        activeTags={activeTags}
        tagViewSettings={activeProjectId ? state.tagViewSettings[activeProjectId] : undefined}
        focus={state.focus}
        focusTargetTitle={focusTargetTitle}
        focusRemainingMs={focusRemaining}
        inAppFocusBannerEnabled={state.displaySettings.inAppFocusBannerEnabled}
        onViewChange={setView}
        onSelectActiveProject={selectActiveProject}
        onAddProject={() => addProject('未命名项目', true)}
        onRenameProject={renameProject}
        onReorderProjects={reorderProjects}
        onRenameRequestHandled={() => setRequestedProjectRenameId(null)}
        onTagViewChange={handleTagViewChange}
        onRenameRequest={setRequestedProjectRenameId}
        onArchiveProject={archiveProject}
        onDeleteProject={(projectId) => {
          const project = state.projects.find((candidate) => candidate.id === projectId)
          if (project) void handleProjectDelete(project)
        }}
        onStartProjectFocus={startProjectFocus}
        onToggleFocusRun={state.focus ? (state.focus.running ? pauseFocus
          : state.focus.targetType === 'project' ? () => startProjectFocus(state.focus!.cardId)
            : state.focus.targetType === 'board' ? () => startBoardFocus(state.focus!.cardId)
              : focusCard ? () => startFocus(focusCard.id) : () => { /* noop */ }) : () => { /* noop */ }}
        onStopFocus={stopFocus}
        onOpenSearch={() => setSearchOpen(true)}
        onFocusTargetPointerDown={handlePageFocusPointerDown}
      >
        {view === 'boards' && (
          <BoardsView
            visibleBoards={visibleBoards} activeProjects={activeProjects} activeTags={activeTags} state={state} startBlockersById={startBlockersById}
            collapsed={collapsed} dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            dragBoardId={dragBoardId} dragBoardTargetId={dragBoardTargetId} inlineEditingBoardId={inlineEditingBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections}
            filterBoardId={filterBoardId} isTagViewActive={isTagViewActive} isStatusViewActive={isStatusViewActive} hasMoreBoardsRight={hasMoreBoardsRight}
            hasMoreBoardsBelow={hasMoreBoardsBelow} fixedBoardWidthPixels={fixedBoardWidthPixels}
            fixedBoardColumns={fixedBoardColumns} boardsViewportRef={boardsViewportRef}
            dragBoardIdRef={dragBoardIdRef} dragBoardTargetIdRef={dragBoardTargetIdRef}
            onAutoEditTitleComplete={() => setInlineEditingBoardId(null)} onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            onBoardFilterChange={handleBoardFilterChange} onSetChildDisplay={setChildDisplaySelection}
            tagViewMergeRepeats={Boolean(activeTagViewConfig?.mergeRepeats)}
            statusViewWaitingMergeRepeats={activeProjectTagViews?.statusViewWaitingMergeRepeats !== false}
            onStatusViewWaitingMergeRepeatsChange={handleStatusViewWaitingMergeRepeatsChange}
            onManageBoard={(boardId) => setFilterBoardId((c) => c === boardId ? null : boardId)}
            onBoardDragStart={(boardId) => { setDragBoardId(boardId); if (boardId) setDragBoardTargetId(null) }}
            onAddCard={openNewCard} onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onLocateCard={isTagViewActive || isStatusViewActive ? locateCardInProject : undefined}
            onRenameBoard={(boardId, title) => void updateBoard(boardId, (board) => ({ ...board, title, titleAutoGenerated: false }))}
            onSetBoardStatus={setBoardStatus} onSetBoardExecutionMode={setBoardExecutionMode}
            onSetBoardProject={(boardId, projectId) => void updateBoard(boardId, (board) => ({ ...board, projectId }))}
            onSetBoardHeight={isTagViewActive ? handleTagViewBoardHeight : isStatusViewActive ? handleStatusViewBoardHeight : setBoardHeight}
            onBoardDragEnter={isTagViewActive ? handleTagViewBoardDragEnter : isStatusViewActive ? handleStatusViewBoardDragEnter : previewBoardOrder}
            onBoardDrop={isTagViewActive ? handleTagViewBoardDrop : isStatusViewActive ? handleStatusViewBoardDrop : dropBoard}
            onBoardDragEnd={finishBoardDrag} onToggleCollapse={toggleCollapse} onStartCardDrag={startCardDrag}
            onPreviewCardPosition={previewCardPosition}
            onDropCard={isStatusViewActive ? handleStatusViewCardDrop : moveCard}
            onTagViewDropCard={moveCardInTagView}
            onStartFocus={startFocus} onStartBoardFocus={startBoardFocus} onAddBoard={addBoard}
          />
        )}
        {view === 'inbox' && (
          <InboxView
            state={state} displayedInboxBoard={displayedInboxBoard} inboxVisibleCount={inboxVisibleCount}
            activeProjects={activeProjects} activeProjectIds={activeProjectIds} activeTags={activeTags}
            collapsed={collapsed} allCards={allCards} startBlockersById={startBlockersById}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections}
            onInboxSettingsChange={(inboxSettings) => updateFilterState((current) => ({ ...current, inboxSettings }))}
            onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            onSetChildDisplay={setChildDisplaySelection} onAssignCard={(card, targetBoardId) => moveCard(card.id, targetBoardId)}
            onAddCard={openNewCard} onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onToggleCollapse={toggleCollapse} onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition}
            onDropCard={moveCard} onStartFocus={startFocus} addInboxCard={addInboxCard}
          />
        )}
        {view === 'flagged' && (
          <ImportantView
            state={state} displayedFlaggedCards={visibleFlaggedCards} importantBoard={importantBoard}
            allCards={allCards} startBlockersById={startBlockersById} activeProjects={activeProjects} activeTags={activeTags}
            collapsed={collapsed} dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} importantProjectIds={importantProjectIds}
            importantFilter={state.importantSettings} onImportantFilterChange={(importantSettings) => updateFilterState((current) => ({ ...current, importantSettings }))}
            onImportantProjectIdsChange={(ids) => updatePageFilterSettings({ importantProjectIds: [...ids].sort() })} onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            mergeRepeats={mergeRepeats.important} onMergeRepeatsChange={(important) => updatePageFilterSettings({ mergeRepeats: { ...mergeRepeats, important } })}
            onSetChildDisplay={setChildDisplaySelection} onAddCard={openNewCard} onEditCard={openCardEditor}
            onUpdateCard={updateCard} onLocateCard={locateCardInProject} onCycleStatus={cycleCardStatus} onToggleCollapse={toggleCollapse}
            onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition} onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {view === 'overdue' && (
          <ScheduleView
            state={state} scheduleTab={scheduleTab} calendarView={calendarView} overdueBoard={overdueBoard} scheduledCards={scheduledCards}
            boardsById={boardsById} filteredOverdueCards={visibleOverdueCards} allCards={allCards} now={now}
            startBlockersById={startBlockersById} activeProjects={activeProjects} activeTags={activeTags} collapsed={collapsed}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} overdueFilter={overdueFilter}
            calendarFilter={calendarFilter} scheduleFilter={scheduleFilter}
            overdueProjectIds={overdueProjectIds} calendarProjectIds={calendarProjectIds} scheduleProjectIds={scheduleProjectIds}
            calendarFlaggedOnly={calendarFlaggedOnly} scheduleFlaggedOnly={scheduleFlaggedOnly}
            overdueFlaggedOnly={overdueFlaggedOnly} mergeRepeats={mergeRepeats}
            onScheduleTabChange={setScheduleTab} onOverdueFilterChange={(overdueFilter) => updatePageFilterSettings({ overdueFilter })}
            onCalendarFilterChange={(calendarFilter) => updatePageFilterSettings({ calendarFilter })}
            onScheduleFilterChange={(scheduleFilter) => updatePageFilterSettings({ scheduleFilter })}
            onCalendarViewChange={(calendarView) => updatePageFilterSettings({ calendarView })}
            onOverdueProjectIdsChange={(ids) => updatePageFilterSettings({ overdueProjectIds: [...ids].sort() })}
            onCalendarProjectIdsChange={(ids) => updatePageFilterSettings({ calendarProjectIds: [...ids].sort() })}
            onScheduleProjectIdsChange={(ids) => updatePageFilterSettings({ scheduleProjectIds: [...ids].sort() })}
            onCalendarFlaggedOnlyChange={(calendarFlaggedOnly) => updatePageFilterSettings({ calendarFlaggedOnly })}
            onScheduleFlaggedOnlyChange={(scheduleFlaggedOnly) => updatePageFilterSettings({ scheduleFlaggedOnly })}
            onOverdueFlaggedOnlyChange={(overdueFlaggedOnly) => updatePageFilterSettings({ overdueFlaggedOnly })}
            onMergeRepeatsChange={(tab, value) => updatePageFilterSettings({ mergeRepeats: { ...mergeRepeats, [tab]: value } })}
            onAutoEditCardComplete={() => setInlineEditingCardId(null)} onSetChildDisplay={setChildDisplaySelection}
            onAddCard={openNewCard} onEditCard={openCardEditor} onUpdateCard={updateCard} onCycleStatus={cycleCardStatus}
            onLocateCard={locateCardInProject}
            onShowNotice={showNotice}
            onCompleteRepeatOccurrence={completeRepeatOccurrence}
            onToggleCollapse={toggleCollapse} onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition}
            onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {view === 'tags' && (
          <TagsView
            activeTags={activeTags} selectedTagId={selectedTagId} tagBoard={tagBoard} taggedCards={visibleTaggedCards}
            allCards={allCards} startBlockersById={startBlockersById} state={state} collapsed={collapsed}
            dragCardId={dragCardId} dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
            inlineEditingCardId={inlineEditingCardId} inlineEditingCardField={inlineEditingCardField}
            childDisplaySelections={childDisplaySelections} activeProjects={activeProjects} tagProjectIds={tagProjectIds}
            tagCardStatus={tagCardStatus} onSelectTag={setSelectedTagId} onAddTag={addTag} onRenameTag={renameTag}
            onDeleteTag={deleteTag} onReorderTags={reorderTags} onTagProjectIdsChange={(ids) => updatePageFilterSettings({ tagProjectIds: [...ids].sort() })}
            onTagCardStatusChange={(tagCardStatus) => updatePageFilterSettings({ tagCardStatus })} onAutoEditCardComplete={() => setInlineEditingCardId(null)}
            mergeRepeats={mergeRepeats.tags} onMergeRepeatsChange={(tags) => updatePageFilterSettings({ mergeRepeats: { ...mergeRepeats, tags } })}
            onSetChildDisplay={setChildDisplaySelection} onAddCard={openNewCard} onEditCard={openCardEditor}
            onUpdateCard={updateCard} onLocateCard={locateCardInProject} onCycleStatus={cycleCardStatus} onToggleCollapse={toggleCollapse}
            onStartCardDrag={startCardDrag} onPreviewCardPosition={previewCardPosition} onDropCard={moveCard} onStartFocus={startFocus}
          />
        )}
        {view === 'statistics' && <StatisticsView statistics={statistics} projects={activeProjects}
          selectedProjectIds={statisticsProjectIds}
          onProjectIdsChange={(ids) => updatePageFilterSettings({ statisticsProjectIds: [...ids].sort() })} />}
        {view === 'settings' && (
          <SettingsView
            state={state} activeProjectIds={activeProjectIds} allCards={allCards} switching={storageSwitching}
            setState={setState} setBoardHeightMode={setBoardHeightMode}
            onCreate={(name) => selectDatabase('create', name)} onChoose={(name) => selectDatabase('choose', name)} onUseDefault={(id) => selectDatabase('default', id)}
            onCreateTheme={() => openThemeEditor(null)} onEditTheme={openThemeEditor} onDeleteTheme={deleteTheme}
            onRestoreProject={restoreProject} onRestoreBoard={(boardId) => setBoardStatus(boardId, 'active')}
            onRestoreCard={restoreCard} onRestoreTag={restoreTag} onPermanentlyDelete={permanentlyDelete}
            onShowNotice={showNotice}
          />
        )}
      </AppLayout>
      {searchOpen && <SearchDialog state={state} filterSettings={pageFilterSettings.search}
        onFilterSettingsChange={(search) => updatePageFilterSettings({ search })}
        onClose={() => setSearchOpen(false)} onOpenResult={openSearchResult} />}
      {editingCard && editingCardAnchor && (
        <CardEditorPopover
          card={editingCard}
          waiting={editingCard.status === 'in_progress' && cardStartBlockers(state, editingCard.id, now).length > 0}
          anchor={editingCardAnchor}
          hasChildren={allCards.some((c) => c.parentId === editingCard.id)}
          onChange={handleEditorChange}
          onEditField={handleEditorEditField}
          hideRepeat={view === 'overdue' && scheduleTab === 'calendar' && calendarView !== 'today'}
          onLocate={(view !== 'boards' || Boolean(activeProjectTagViews?.activeViewId)) && state.boards.some((board) => board.id !== INBOX_BOARD_ID && board.status === 'active'
            && board.cards.some((card) => card.id === editingCard.id && card.status !== 'deleted')
            && state.projects.some((project) => project.id === board.projectId && !project.deletedAt && !project.archivedAt))
            ? () => locateCardInProject(editingCard.id) : undefined}
          onClose={closeCardEditor}
        />
      )}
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
      {projectManagerOpen && (
        <ProjectManagerModal
          projects={state.projects}
          onClose={() => setProjectManagerOpen(false)}
          onAdd={addProject}
          onRename={renameProject}
          onReorder={reorderProjects}
          onDelete={handleProjectDelete}
          onRestore={restoreProject}
        />
      )}
      {requestedProjectRenameId && <ProjectRenameModal requestedProjectId={requestedProjectRenameId} />}
      {OPERATION_NOTICE_OVERLAY_ENABLED && <HistoryNotice notice={historyNotice} />}
      <HistoryNotice notice={shortcutNotice} />
      <HoverTooltipPortal hoverTooltip={hoverTooltip} />
      <AppDialogPopoverHost />
      </ScheduleSettingsProvider>
    </LanguageProvider>
  )
}

export default App
