import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { cardFilterStatusFromBlockers, formatTriggerDateTime } from '../../domain/cardLifecycle'
import { type BoardParentDisplay, displayedOrderedChildCards, hideRepeatedCards } from './cardDisplayUtils'
import { DEFAULT_FILTER, REPEAT_CHILD_DEFAULT_FILTER, isInboxBoardId } from '../../../../shared/constants'
import CardItem from './CardItem'
import { Children, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCardStatusFeedback } from '../../contexts/CardStatusFeedbackContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { classifyCardArrayChange } from '../../domain/cardArrayChange'
import { overlayCommittedCards } from '../../domain/committedCardOverlay'
import { AutoLoadMore } from '../../components/AutoLoadMore'
import { newCard } from '../../../../shared/normalizers'
import type { BoardCardPageCursor, NoteTaskGroup } from '../../../../shared/types'
import { isChildPageScrollBoundary, shouldContinueChildPageScan, shouldShowChildPageLoader } from '../../../../shared/utils/childPagination'

const CHILD_VISIBLE_LIMIT = 5
const CHILD_RENDER_PAGE_SIZE = 40

function SubcardsList({ children, scrollLimited, onReachEnd }: {
  children: React.ReactNode
  scrollLimited: boolean
  onReachEnd?: () => void
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [maxHeight, setMaxHeight] = useState<number | undefined>()
  const childCount = Children.count(children)

  useEffect(() => {
    const list = listRef.current
    if (!list || !scrollLimited) return
    let hideTimer: number | undefined
    const showScrollbar = (): void => {
      list.dataset.scrolling = 'true'
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => { delete list.dataset.scrolling }, 800)
    }
    list.addEventListener('scroll', showScrollbar, { passive: true })
    return () => {
      list.removeEventListener('scroll', showScrollbar)
      window.clearTimeout(hideTimer)
      delete list.dataset.scrolling
    }
  }, [scrollLimited])

  const forwardBoundaryWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const list = listRef.current
    if (!list || !scrollLimited || event.deltaY === 0) return
    const movingDown = event.deltaY > 0
    const atBoundary = movingDown
      ? list.scrollTop + list.clientHeight >= list.scrollHeight - 1
      : list.scrollTop <= 1
    if (!atBoundary) return
    let parent = list.parentElement?.closest<HTMLElement>('.subcards-list.repeat-children-scroll, .cards-list') || null
    while (parent) {
      const canScroll = movingDown
        ? parent.scrollTop + parent.clientHeight < parent.scrollHeight - 1
        : parent.scrollTop > 1
      if (canScroll) {
        event.preventDefault()
        event.stopPropagation()
        parent.scrollBy({ top: event.deltaY })
        return
      }
      parent = parent.parentElement?.closest<HTMLElement>('.subcards-list.repeat-children-scroll, .cards-list') || null
    }
  }

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !scrollLimited) {
      setMaxHeight((current) => current === undefined ? current : undefined)
      return
    }
    const updateHeight = (): void => {
      const cards = Array.from(list.children).filter((element): element is HTMLElement => element instanceof HTMLElement)
      const lastVisibleCard = cards[CHILD_VISIBLE_LIMIT - 1]
      const nextHeight = lastVisibleCard ? lastVisibleCard.offsetTop + lastVisibleCard.offsetHeight : undefined
      setMaxHeight((current) => current === nextHeight ? current : nextHeight)
    }
    const observer = new ResizeObserver(updateHeight)
    Array.from(list.children).slice(0, CHILD_VISIBLE_LIMIT).forEach((element) => observer.observe(element))
    updateHeight()
    return () => observer.disconnect()
  }, [childCount, scrollLimited])

  return <div ref={listRef} className={`subcards-list${scrollLimited ? ' repeat-children-scroll' : ''}`}
    onWheel={forwardBoundaryWheel}
    onScroll={(event) => {
      const list = event.currentTarget
      if (scrollLimited && onReachEnd
        && isChildPageScrollBoundary(list.scrollHeight, list.scrollTop, list.clientHeight)) onReachEnd()
    }}
    style={maxHeight ? { maxHeight } : undefined}>{children}</div>
}

interface CardListProps {
  board: Board; tags: CardTag[]; collapsed: Set<string>; focus: FocusSession | null; dragCardId: string | null
  startBlockers?: Record<string, string[]>
  executionChecks?: Record<string, import('../../../../shared/utils/executionContexts').ExecutionCheck>
  virtual?: boolean
  showNoteTaskGroups?: boolean
  noteTaskGroupsVersion?: number
  dragCardTargetId: string | null; dragCardTargetBoardId: string | null
  parentDisplay?: BoardParentDisplay
  flat?: boolean
  showTypeBadges?: boolean
  ensureCardId?: string | null
  minimal?: boolean
  hideDueDateAction?: boolean
  compactTimeAction?: boolean
  mergeRepeats?: boolean
  contextCards?: BoardCard[]
  contextBoards?: Board[]
  contextProjects?: Project[]
  // Optional pre-built lookup maps. Large lists (e.g. the schedule agenda) render
  // one CardList per row; sharing these avoids rebuilding a whole-workspace Map
  // inside every row, which is otherwise O(rows × workspace).
  contextCardsById?: Map<string, BoardCard>
  contextBoardsById?: Map<string, Board>
  contextProjectsById?: Map<string, Project>
  autoEditCardId: string | null; autoEditCardField: 'title' | 'content'; onAutoEditComplete: () => void
  childDisplaySelections: Record<string, ChildDisplay>; onSetChildDisplay: (cardId: string, display: ChildDisplay) => void
  aggregate?: boolean
  disableDrag?: boolean
  assignmentProjects?: Project[]
  assignmentBoards?: Board[]
  assignmentMode?: 'project' | 'board'
  supplementaryActions?: (card: BoardCard) => React.ReactNode
  onActivateCard?: (card: BoardCard) => void
  footer?: React.ReactNode
  hasMoreCards?: boolean
  pageLoadResetKey?: string | number
  onLoadMoreCards?: (boardId: string, onSettled?: () => void) => void
  renderBoardOverflow?: (loading: boolean) => React.ReactNode
  onAssignCard?: (card: BoardCard, targetBoardId: string) => void
  onOpenCardDetails?: (card: BoardCard, anchor: DOMRect) => void
  onAddCard: (boardId: string, parentId?: string | null) => void
  onAddDirectory?: (boardId: string, parentId?: string | null) => void
  onEditCard: (card: BoardCard, anchor: DOMRect, intent?: 'manage' | 'content') => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void; onCycleStatus: (card: BoardCard) => void | Promise<unknown>
  onToggleCollapse: (cardId: string) => void; onDragStart: (cardId: string | null) => void
  onLoadMoreChildren?: (cardId: string, onFirstPage?: () => void, onSettled?: (hasMore?: boolean) => void) => void
  onCardDragEnter: (boardId: string, beforeId?: string | null) => void
  onDropCard: (cardId: string, boardId: string, beforeId?: string | null) => void; onStartFocus: (cardId: string) => void
}

export default function CardList(props: CardListProps): React.JSX.Element {
  const { board } = props
  const statusFeedback = useCardStatusFeedback()
  const overdueMinute = Math.floor(Date.now() / 60_000)
  const [databaseDescendantStats, setDatabaseDescendantStats] = useState<Record<string, import('../../../../shared/types').CardHierarchyStatistics>>({})
  const [noteTaskGroups, setNoteTaskGroups] = useState<NoteTaskGroup[]>([])
  const noteTaskGroupsRef = useRef<NoteTaskGroup[]>([])
  const [noteTaskGroupCards, setNoteTaskGroupCards] = useState<Record<string, BoardCard[]>>({})
  useEffect(() => {
    const applyCommittedCards = (event: Event): void => {
      const committed = (event as CustomEvent<BoardCard[]>).detail || []
      if (!committed.length) return
      setNoteTaskGroupCards((current) => {
        let changed = false
        const next = Object.fromEntries(Object.entries(current).map(([noteId, cards]) => {
          const overlaid = overlayCommittedCards(cards, committed)
          if (overlaid !== cards) changed = true
          return [noteId, overlaid]
        }))
        return changed ? next : current
      })
    }
    window.addEventListener('yishankanban:card-entities-refreshed', applyCommittedCards)
    return () => window.removeEventListener('yishankanban:card-entities-refreshed', applyCommittedCards)
  }, [])
  const noteTaskGroupCursorsRef = useRef(new Map<string, BoardCardPageCursor | null>())
  const loadingNoteTaskGroupsRef = useRef(new Set<string>())
  const cardsByIdCacheRef = useRef<{ map: Map<string, BoardCard>; cards: BoardCard[] }>({ map: new Map(), cards: [] })
  const cardsById = useMemo(() => {
    const cached = cardsByIdCacheRef.current
    const change = classifyCardArrayChange(cached.cards, board.cards)
    if (change.kind === 'single-card' && cached.map.size) {
      const changed = board.cards.find((card) => card.id === change.cardId)
      if (changed) cached.map.set(changed.id, changed)
      cached.cards = board.cards
      return cached.map
    }
    if (change.kind === 'unchanged' && cached.map.size) {
      cached.cards = board.cards
      return cached.map
    }
    const map = new Map(board.cards.map((card) => [card.id, card]))
    cardsByIdCacheRef.current = { map, cards: board.cards }
    return map
  }, [board.cards])
  const childrenByParent = useMemo(() => {
    const result = new Map<string, BoardCard[]>()
    const groupedCardsById = new Map(Object.values(noteTaskGroupCards).flat().map((card) => [card.id, card]))
    for (const card of board.cards) {
      if (!card.parentId) continue
      if (props.showNoteTaskGroups && card.sourceNoteId && !card.sourceNoteMissing) {
        // Note-generated root tasks are rendered by the virtual note group,
        // but their nested tasks remain ordinary children of those roots.
        // Excluding every sourced task here made SQLite report the correct
        // count while the loaded child page could never become visible.
        const parent = cardsById.get(card.parentId) || groupedCardsById.get(card.parentId)
        if (!parent || parent.sourceNoteId !== card.sourceNoteId || parent.sourceNoteMissing) continue
      }
      const children = result.get(card.parentId) || []
      children.push(card)
      result.set(card.parentId, children)
    }
    for (const [parentId, children] of result) {
      const parent = cardsById.get(parentId)
      const hasRepeatInstances = Boolean(parent?.repeatEnabled || children.some((card) => card.repeatInstance))
      const newestRepeatFirst = Boolean(parent?.repeatEnabled && parent.childMode !== 'serial')
      children.sort((left, right) => {
        if (hasRepeatInstances) {
          const leftDue = left.dueAt ? new Date(left.dueAt).getTime() : Number.POSITIVE_INFINITY
          const rightDue = right.dueAt ? new Date(right.dueAt).getTime() : Number.POSITIVE_INFINITY
          if (leftDue !== rightDue) return newestRepeatFirst ? rightDue - leftDue : leftDue - rightDue
        }
        return newestRepeatFirst
          ? right.sort - left.sort || right.createdAt.localeCompare(left.createdAt)
          : left.sort - right.sort || left.createdAt.localeCompare(right.createdAt)
      })
    }
    return result
  }, [board.cards, cardsById, noteTaskGroupCards, props.showNoteTaskGroups])
  // Root pages can already contain a card that was injected by another view
  // before its direct-child metadata was loaded. Include visible roots in the
  // bounded SQLite summary so a real child can never become undiscoverable.
  const hierarchyStatisticIds = useMemo(() => board.cards
    .filter((card) => card.isDirectory || card.repeatEnabled
      || card.directChildCount === undefined || card.directChildCount > 0)
    .map((card) => card.id), [board.cards])
  const hierarchyStatisticKey = hierarchyStatisticIds.join('|')
  useEffect(() => {
    if (!hierarchyStatisticIds.length) { setDatabaseDescendantStats({}); return }
    let cancelled = false
    const timer = window.setTimeout(() => {
      const chunks: string[][] = []
      for (let index = 0; index < hierarchyStatisticIds.length; index += 400) chunks.push(hierarchyStatisticIds.slice(index, index + 400))
      void Promise.all(chunks.map((ids) =>
        workspaceRepository.loadCardHierarchyStatistics(ids, new Date(overdueMinute * 60_000).toISOString())))
        .then((statistics) => { if (!cancelled) setDatabaseDescendantStats(Object.assign({}, ...statistics)) })
        .catch((error) => console.error('加载子卡片统计失败', error))
    }, 60)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [board.cards, hierarchyStatisticKey, overdueMinute])
  const descendantStatsFor = useMemo(() => {
    if (props.flat) return (): { count: number; completed: number; overdue: number } => ({ count: 0, completed: 0, overdue: 0 })
    const result = new Map<string, { count: number; completed: number; overdue: number }>()
    const visiting = new Set<string>()
    const now = Date.now()
    const calculate = (cardId: string): { count: number; completed: number; overdue: number } => {
      const cached = result.get(cardId)
      if (cached) return cached
      if (visiting.has(cardId)) return { count: 0, completed: 0, overdue: 0 }
      visiting.add(cardId)
      const totals = { count: 0, completed: 0, overdue: 0 }
      for (const child of childrenByParent.get(cardId) || []) {
        const nested = calculate(child.id)
        totals.count += 1 + nested.count
        totals.completed += (child.status === 'done' ? 1 : 0) + nested.completed
        totals.overdue += (child.status !== 'done' && child.status !== 'abandoned' && child.status !== 'deleted'
          && Boolean(child.dueAt && new Date(child.dueAt).getTime() < now) ? 1 : 0) + nested.overdue
      }
      visiting.delete(cardId)
      result.set(cardId, totals)
      return totals
    }
    // Calculate only branches that are actually rendered. Previously this
    // eagerly walked every card in the kanban before the first 40-card page
    // could paint, defeating progressive rendering on very large kanbans.
    return calculate
  }, [cardsById, childrenByParent, overdueMinute, props.flat])
  const contextCardsById = useMemo(() => props.contextCardsById
    ?? new Map((props.contextCards || board.cards).map((card) => [card.id, card])), [board.cards, props.contextCards, props.contextCardsById])
  const contextBoardsById = useMemo(() => props.contextBoardsById
    ?? new Map((props.contextBoards || [board]).map((candidate) => [candidate.id, candidate])), [board, props.contextBoards, props.contextBoardsById])
  const contextProjectsById = useMemo(() => props.contextProjectsById
    ?? new Map([...(props.contextProjects || []), ...(props.assignmentProjects || [])].map((project) => [project.id, project])), [props.assignmentProjects, props.contextProjects, props.contextProjectsById])
  const displayStatus = (card: BoardCard): keyof BoardFilter => statusFeedback.previousStatuses.get(card.id)
    || cardFilterStatusFromBlockers(card, props.startBlockers?.[card.id])
  const matchesParentDisplay = (card: BoardCard): boolean => {
    if (card.status === 'deleted') return false
    // Execution classification is asynchronous. CardItem owns the pending and
    // retry presentation, so an unresolved check must never remove the card
    // itself from the paged surface.
    // Status/tag virtual kanbans receive cards that App has already assigned to
    // their exact destination column. Filtering the same cards again here can
    // disagree after an interacted query result is materialized (most visibly,
    // an in-progress card can become derived waiting on title blur) and unmount
    // the card halfway through inline editing.
    if (props.virtual) return true
    return props.parentDisplay
      ? props.parentDisplay === 'all' || displayStatus(card) === props.parentDisplay
      : board.filter[displayStatus(card)] !== false
  }
  const noteTaskQuery = useMemo(() => ({
    statuses: (['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const)
      .filter((status) => board.filter[status] !== false
        || Boolean(props.ensureCardId && cardsById.get(props.ensureCardId)
          && displayStatus(cardsById.get(props.ensureCardId) as BoardCard) === status)),
    cardTypes: ['task' as const],
    now: new Date(overdueMinute * 60_000).toISOString()
  }), [board.filter, cardsById, overdueMinute, props.ensureCardId])
  const noteTaskQueryKey = JSON.stringify({ statuses: noteTaskQuery.statuses, cardTypes: noteTaskQuery.cardTypes })
  useEffect(() => {
    if (!props.showNoteTaskGroups || props.flat || props.virtual) {
      setNoteTaskGroups([])
      noteTaskGroupsRef.current = []
      setNoteTaskGroupCards({})
      noteTaskGroupCursorsRef.current.clear()
      return
    }
    let cancelled = false
    void workspaceRepository.loadNoteTaskGroups(board.id, noteTaskQuery.now)
      .then((groups) => {
        if (cancelled) return
        const counts = new Map(noteTaskGroupsRef.current.map((group) => [group.noteId, group.directChildCount]))
        const changed = new Set(groups.filter((group) => counts.get(group.noteId) !== group.directChildCount).map((group) => group.noteId))
        for (const noteId of changed) noteTaskGroupCursorsRef.current.delete(noteId)
        if (changed.size) setNoteTaskGroupCards((cards) => Object.fromEntries(Object.entries(cards)
          .filter(([noteId]) => !changed.has(noteId))))
        noteTaskGroupsRef.current = groups
        setNoteTaskGroups(groups)
      })
      .catch((error) => console.error('加载笔记任务分组失败', error))
    return () => { cancelled = true }
  }, [board.cards, board.id, noteTaskQuery.now, props.flat, props.noteTaskGroupsVersion, props.showNoteTaskGroups, props.virtual])
  useEffect(() => {
    noteTaskGroupCursorsRef.current.clear()
    loadingNoteTaskGroupsRef.current.clear()
    setNoteTaskGroupCards({})
  }, [board.id, noteTaskQueryKey])
  const loadNoteTaskGroupPage = useCallback((group: NoteTaskGroup): void => {
    if (loadingNoteTaskGroupsRef.current.has(group.noteId)
      || noteTaskGroupCursorsRef.current.get(group.noteId) === null) return
    loadingNoteTaskGroupsRef.current.add(group.noteId)
    const cursor = noteTaskGroupCursorsRef.current.get(group.noteId) || null
    void workspaceRepository.loadNoteTaskGroupCards(group.noteId, board.id, cursor, 40, noteTaskQuery)
      .then((page) => {
        setNoteTaskGroupCards((current) => {
          const byId = new Map((current[group.noteId] || []).map((card) => [card.id, card]))
          for (const card of page.cards) byId.set(card.id, card)
          return { ...current, [group.noteId]: [...byId.values()].sort((left, right) => left.sort - right.sort || left.id.localeCompare(right.id)) }
        })
        noteTaskGroupCursorsRef.current.set(group.noteId, page.nextCursor)
      })
      .catch((error) => console.error('加载笔记关联任务失败', error))
      .finally(() => loadingNoteTaskGroupsRef.current.delete(group.noteId))
  }, [board.id, noteTaskQuery])
  useEffect(() => {
    const ensuredNoteId = props.ensureCardId ? cardsById.get(props.ensureCardId)?.sourceNoteId : null
    for (const group of noteTaskGroups) {
      const virtualId = `note-task-group:${group.noteId}`
      if (props.collapsed.has(virtualId) && group.noteId !== ensuredNoteId
        || noteTaskGroupCursorsRef.current.has(group.noteId)
        || loadingNoteTaskGroupsRef.current.has(group.noteId)) continue
      loadNoteTaskGroupPage(group)
    }
  }, [cardsById, loadNoteTaskGroupPage, noteTaskGroups, props.collapsed, props.ensureCardId])
  const cards = useMemo(() => {
    const byPersistedPosition = (left: BoardCard, right: BoardCard): number => left.sort - right.sort
      || left.createdAt.localeCompare(right.createdAt)
      || left.id.localeCompare(right.id)
    if (props.flat) {
      const filteredCards = board.cards.filter(matchesParentDisplay).sort(byPersistedPosition)
      return props.mergeRepeats ? hideRepeatedCards(filteredCards, props.contextCards || board.cards) : filteredCards
    }
    // Locating an exact note-generated task must reveal that task even when
    // its virtual note group is absent (for example, every bound task is
    // completed and the ordinary group query intentionally omits it).
    const isVirtuallyGrouped = (card: BoardCard): boolean => Boolean(props.showNoteTaskGroups
      && card.sourceNoteId && !card.sourceNoteMissing && card.id !== props.ensureCardId)
    const visibleParents = board.cards.filter((card) => !card.parentId && !isVirtuallyGrouped(card) && matchesParentDisplay(card))
    const orphans = board.cards.filter((card) => card.parentId && !isVirtuallyGrouped(card) && !cardsById.has(card.parentId) && matchesParentDisplay(card))
    // Renderer arrays are merge caches, not ordering authority. Narrow writes
    // may replace an entity or merge a bounded query page; neither operation
    // may visually move a card. The persisted sparse sort key is authoritative.
    const roots = [...visibleParents, ...orphans].sort(byPersistedPosition)
    return props.mergeRepeats ? hideRepeatedCards(roots, props.contextCards || board.cards) : roots
  // Metadata-only updates intentionally mutate the shared lookup Map in place
  // to avoid rebuilding a whole project index. The card array itself is the
  // immutable change token; without this dependency, root cards keep the old
  // object (most visibly an old title) until a full reload rebuilds the Map.
  }, [board.cards, board.filter, cardsById, props.contextCards, props.executionChecks, props.flat, props.mergeRepeats, props.parentDisplay, props.showNoteTaskGroups, props.startBlockers, props.virtual, statusFeedback.previousStatuses])
  const INITIAL_CARD_RENDER_BUDGET = props.minimal ? 80 : 40
  const CARD_RENDER_PAGE_SIZE = props.minimal ? 80 : 40
  const ensuredRootIndex = useMemo(() => {
    if (!props.ensureCardId) return -1
    let target = cardsById.get(props.ensureCardId)
    const visited = new Set<string>()
    while (target?.parentId && !visited.has(target.id)) {
      visited.add(target.id)
      const parent = cardsById.get(target.parentId)
      if (!parent) break
      target = parent
    }
    return target ? cards.findIndex((card) => card.id === target?.id) : -1
  }, [cards, cardsById, props.ensureCardId])
  const [cardRenderBudget, setCardRenderBudget] = useState(INITIAL_CARD_RENDER_BUDGET)
  const [childRenderBudgets, setChildRenderBudgets] = useState<Record<string, number>>({})
  const [rootPageLoading, setRootPageLoading] = useState(false)
  const [rootPageAttempt, setRootPageAttempt] = useState(0)
  const [loadingChildIds, setLoadingChildIds] = useState<Set<string>>(new Set())
  const [childPageHasMore, setChildPageHasMore] = useState<Record<string, boolean | undefined>>({})
  const [childPageAttempts, setChildPageAttempts] = useState<Record<string, number>>({})
  const visibleChildCountsRef = useRef(new Map<string, number>())
  // An expanded parent may have a persisted child count while its children are
  // absent from this bounded surface (for example, a status column can place a
  // child in another column).  Retrying that same empty page after every
  // settled callback creates a synchronous loading on/off update loop.  Keep
  // one attempt per observed parent/count/page state; a changed count or a
  // newly merged child naturally produces a new key and permits another load.
  const attemptedChildPageKeysRef = useRef<Set<string>>(new Set())
  const loadChildPagesToVisibleTarget = useCallback((cardId: string, targetVisibleCount: number,
    onComplete: (hasMore: boolean) => void): void => {
    const requestNext = (): void => {
      props.onLoadMoreChildren?.(cardId, undefined, (hasMore) => {
        const more = Boolean(hasMore)
        const visibleCount = visibleChildCountsRef.current.get(cardId) || 0
        // Child-page SQL intentionally includes execution candidates which
        // exact classification can hide under the active filter. Keep paging
        // those invisible rows in the background until the first five visible
        // children are filled, or the database cursor is truly exhausted.
        if (shouldContinueChildPageScan(more, visibleCount, targetVisibleCount)) {
          requestNext()
          return
        }
        onComplete(more)
      })
    }
    requestNext()
  }, [props.onLoadMoreChildren])
  const cardsListRef = useRef<HTMLDivElement | null>(null)
  const renderedCards = useMemo(() => cards.slice(0, Math.max(cardRenderBudget, ensuredRootIndex + 1)),
    [cardRenderBudget, cards, ensuredRootIndex])
  const revealMoreCards = useCallback(() => {
    if (renderedCards.length < cards.length) {
      setCardRenderBudget((current) => Math.min(cards.length, current + CARD_RENDER_PAGE_SIZE))
      return
    }
    if (props.hasMoreCards && props.onLoadMoreCards && !rootPageLoading) {
      setRootPageLoading(true)
      props.onLoadMoreCards(board.id, () => {
        setRootPageLoading(false)
        setRootPageAttempt((attempt) => attempt + 1)
      })
    }
  }, [CARD_RENDER_PAGE_SIZE, board.id, cards.length, props.hasMoreCards, props.onLoadMoreCards, renderedCards.length, rootPageLoading])

  useEffect(() => {
    setRootPageLoading(false)
  }, [board.id, props.hasMoreCards, props.pageLoadResetKey])

  useEffect(() => {
    // Child-page requests may themselves append cards to this kanban. Clearing
    // their in-flight/attempt state on every length change makes an empty or
    // filtered child page immediately eligible again, producing a perpetual
    // loading-indicator mount/unmount loop. Reset only when the kanban or its
    // authoritative page scope changes.
    setLoadingChildIds(new Set())
    setChildPageAttempts({})
    attemptedChildPageKeysRef.current.clear()
  }, [board.id, props.pageLoadResetKey])

  useEffect(() => {
    setChildPageHasMore({})
    setChildPageAttempts({})
    attemptedChildPageKeysRef.current.clear()
  }, [board.id, props.childDisplaySelections, props.parentDisplay])

  useEffect(() => {
    if (props.flat || !props.onLoadMoreChildren) return
    const candidateCards = [...new Map([
      ...board.cards,
      ...Object.values(noteTaskGroupCards).flat()
    ].map((card) => [card.id, card])).values()]
    const requests = candidateCards.flatMap((card) => {
      const knownCount = Math.max(card.directChildCount || 0,
        databaseDescendantStats[card.id]?.directChildCount || 0)
      const loadedCount = childrenByParent.get(card.id)?.length || 0
      const attemptKey = `${card.id}:${knownCount}:${loadedCount}`
      return knownCount > 0
        && !props.collapsed.has(card.id)
        && loadedCount === 0
        && !loadingChildIds.has(card.id)
        && !attemptedChildPageKeysRef.current.has(attemptKey)
        ? [{ cardId: card.id, attemptKey }]
        : []
    })
    if (!requests.length) return
    requests.forEach(({ attemptKey }) => attemptedChildPageKeysRef.current.add(attemptKey))
    setLoadingChildIds((current) => new Set([...current, ...requests.map(({ cardId }) => cardId)]))
    requests.forEach(({ cardId }) => loadChildPagesToVisibleTarget(cardId, CHILD_VISIBLE_LIMIT, (hasMore) => {
      setChildPageHasMore((current) => ({ ...current, [cardId]: hasMore }))
      setChildPageAttempts((current) => ({ ...current, [cardId]: (current[cardId] || 0) + 1 }))
      setLoadingChildIds((current) => {
        if (!current.has(cardId)) return current
        const next = new Set(current); next.delete(cardId); return next
      })
    }))
  }, [board.cards, childrenByParent, databaseDescendantStats, loadChildPagesToVisibleTarget, loadingChildIds, noteTaskGroupCards, props.collapsed, props.flat, props.onLoadMoreChildren])

  useEffect(() => {
    const list = cardsListRef.current
    if (!list || renderedCards.length >= cards.length && !props.hasMoreCards) return
    let loading = false
    const handleScroll = (): void => {
      if (loading || list.scrollHeight - list.scrollTop - list.clientHeight > 160) return
      loading = true
      revealMoreCards()
    }
    list.addEventListener('scroll', handleScroll, { passive: true })
    return () => list.removeEventListener('scroll', handleScroll)
  }, [cards.length, props.hasMoreCards, renderedCards.length, revealMoreCards])
  const listDropTarget = !props.aggregate && Boolean(props.dragCardId) && props.dragCardTargetBoardId === board.id && props.dragCardTargetId === null

  const sourceDescription = (source: BoardCard): string => {
    const sourceCard = contextCardsById.get(source.id) || source
    const sourceBoard = contextBoardsById.get(sourceCard.boardId) || contextBoardsById.get(board.id)
    const sourceProject = contextProjectsById.get(sourceBoard?.projectId || '') || contextProjectsById.get(board.projectId)

    if (sourceBoard && isInboxBoardId(sourceBoard.id)) {
      return formatLocalized(
        '看板“{board}”的卡片“{card}”',
        'card “{card}” in board “{board}”',
        {
          board: localizeGeneratedName(sourceBoard.title, sourceBoard.titleAutoGenerated),
          card: localizeGeneratedName(sourceCard.title || '无标题', sourceCard.titleAutoGenerated)
        }
      )
    }

    if (sourceProject && sourceBoard) {
      return formatLocalized(
        '项目“{project}”中看板“{board}”的卡片“{card}”',
        'card “{card}” in board “{board}” of project “{project}”',
        {
          project: localizeGeneratedName(sourceProject.title, sourceProject.titleAutoGenerated),
          board: localizeGeneratedName(sourceBoard.title, sourceBoard.titleAutoGenerated),
          card: localizeGeneratedName(sourceCard.title || '无标题', sourceCard.titleAutoGenerated)
        }
      )
    }

    if (sourceBoard) {
      return formatLocalized(
        '看板“{board}”的卡片“{card}”',
        'card “{card}” in board “{board}”',
        {
          board: localizeGeneratedName(sourceBoard.title, sourceBoard.titleAutoGenerated),
          card: localizeGeneratedName(sourceCard.title || '无标题', sourceCard.titleAutoGenerated)
        }
      )
    }

    return formatLocalized(
      '卡片“{card}”',
      'card “{card}”',
      {
        card: localizeGeneratedName(sourceCard.title || '无标题', sourceCard.titleAutoGenerated)
      }
    )
  }

  const sourcePath = (source: BoardCard): string => {
    const sourceCard = contextCardsById.get(source.id) || source
    const sourceBoard = contextBoardsById.get(sourceCard.boardId) || contextBoardsById.get(board.id)
    const sourceProject = contextProjectsById.get(sourceBoard?.projectId || '') || contextProjectsById.get(board.projectId)
    return [
      sourceProject ? localizeGeneratedName(sourceProject.title, sourceProject.titleAutoGenerated) : null,
      sourceBoard ? localizeGeneratedName(sourceBoard.title, sourceBoard.titleAutoGenerated) : null,
      localizeGeneratedName(sourceCard.title || '无标题', sourceCard.titleAutoGenerated)
    ].filter((part): part is string => Boolean(part)).join(' > ')
  }

  const renderCard = (card: BoardCard, depth: number, ancestors = new Set<string>()): React.ReactNode => {
    if (ancestors.has(card.id)) return null
    const nextAncestors = new Set(ancestors).add(card.id)
    const directChildren = props.flat ? [] : childrenByParent.get(card.id) || []
    const loadedStats = descendantStatsFor(card.id)
    const persistedStats = databaseDescendantStats[card.id]
    const stats = persistedStats ? {
      count: persistedStats.descendantCount,
      completed: persistedStats.completedDescendantCount,
      overdue: persistedStats.overdueDescendantCount
    } : loadedStats
    const knownDirectChildCount = Math.max(card.directChildCount || 0, persistedStats?.directChildCount || 0)
    const knownChildCount = Math.max(stats.count, knownDirectChildCount)
    const hasUnloadedChildPage = shouldShowChildPageLoader(
      knownDirectChildCount, directChildren.length, childPageHasMore[card.id])
    // Flat query-backed surfaces (such as Overdue) intentionally render each
    // returned card as an independent row and do not hydrate its hierarchy.
    // Do not mount the child-page sentinel there: without a child loader it
    // would enter its loading state and spin forever.
    const childrenNotLoaded = !props.flat && Boolean(props.onLoadMoreChildren)
      && knownChildCount > 0 && directChildren.length === 0 && hasUnloadedChildPage
    const childDisplay = props.childDisplaySelections[card.id]
      || (card.repeatEnabled ? REPEAT_CHILD_DEFAULT_FILTER : DEFAULT_FILTER)
    let revealCompletedBranch = false
    if (props.ensureCardId) {
      let target = cardsById.get(props.ensureCardId)
      const visited = new Set<string>()
      while (target?.parentId && !visited.has(target.id)) {
        visited.add(target.id)
        if (target.parentId === card.id) { revealCompletedBranch = true; break }
        target = cardsById.get(target.parentId)
      }
    }
    const displayedChildren = displayedOrderedChildCards(card, directChildren, childDisplay,
      displayStatus, revealCompletedBranch)
    const allChildren = props.flat || props.collapsed.has(card.id) ? []
      : props.mergeRepeats ? hideRepeatedCards(displayedChildren, board.cards) : displayedChildren
    visibleChildCountsRef.current.set(card.id, allChildren.length)
    let ensuredChildIndex = -1
    if (props.ensureCardId && allChildren.length) {
      let target = cardsById.get(props.ensureCardId)
      const path = new Set<string>()
      while (target && !path.has(target.id)) {
        path.add(target.id)
        if (!target.parentId) break
        target = cardsById.get(target.parentId)
      }
      ensuredChildIndex = allChildren.findIndex((child) => path.has(child.id))
    }
    const childBudget = Math.max(childRenderBudgets[card.id] || CHILD_RENDER_PAGE_SIZE, ensuredChildIndex + 1)
    const children = allChildren.slice(0, childBudget)
    const limitRepeatChildren = Boolean(card.repeatEnabled && knownChildCount > CHILD_VISIBLE_LIMIT)
    const sourceParent = card.parentId ? contextCardsById.get(card.parentId) : undefined
    const repeatSource = card.repeatInstance && sourceParent ? sourceParent : sourceParent?.repeatEnabled ? sourceParent : card.repeatEnabled ? card : undefined
    const instanceTriggerTime = card.repeatInstance ? (card.triggerAt || card.dueAt) : null
    const instanceCycleUnit = card.repeatCycleUnit || repeatSource?.repeatUnit || card.repeatUnit
    const instanceTriggerLabel = instanceTriggerTime ? formatTriggerDateTime(instanceTriggerTime, instanceCycleUnit) : ''
    const repeatTaskBadgeTooltip = repeatSource
      ? repeatSource.id === card.id
        ? instanceTriggerLabel
          ? formatLocalized('该卡片为重复任务，重复规则设置在{source}上。\n实例触发时间：{time}', 'This is a recurring task. Its recurrence is configured on the {source}.\nInstance trigger time: {time}', { source: sourceDescription(card), time: instanceTriggerLabel })
          : formatLocalized('该卡片为重复任务，重复规则设置在{source}上。', 'This is a recurring task. Its recurrence is configured on the {source}.', { source: sourceDescription(card) })
        : instanceTriggerLabel
          ? formatLocalized('该卡片为重复任务，由{source}生成。\n实例触发时间：{time}', 'This recurring task was generated by the {source}.\nInstance trigger time: {time}', { source: sourceDescription(repeatSource), time: instanceTriggerLabel })
          : formatLocalized('该卡片为重复任务，由{source}生成。', 'This recurring task was generated by the {source}.', { source: sourceDescription(repeatSource) })
      : instanceTriggerLabel
        ? formatLocalized('该卡片为重复任务。\n实例触发时间：{time}', 'This is a recurring task.\nInstance trigger time: {time}', { time: instanceTriggerLabel })
        : undefined
    const loadNextChildPage = (): void => {
      if (loadingChildIds.has(card.id) || !hasUnloadedChildPage) return
      setLoadingChildIds((current) => new Set(current).add(card.id))
      loadChildPagesToVisibleTarget(card.id, allChildren.length + CHILD_VISIBLE_LIMIT, (hasMore) => {
        setChildPageHasMore((current) => ({ ...current, [card.id]: hasMore }))
        setChildPageAttempts((current) => ({ ...current, [card.id]: (current[card.id] || 0) + 1 }))
        setLoadingChildIds((current) => {
          if (!current.has(card.id)) return current
          const next = new Set(current); next.delete(card.id); return next
        })
      })
    }
    return <CardItem key={card.id} card={card} isChild={depth > 0} childCount={knownChildCount}
      minimal={props.minimal} embedded={depth > 0}
      startBlockers={props.startBlockers?.[card.id] || []}
      executionCheck={props.executionChecks?.[card.id]}
      tags={props.tags}
      disableDrag={props.disableDrag}
      dragging={props.dragCardId === card.id} dragTarget={props.dragCardId !== card.id && props.dragCardTargetId === card.id}
      completedChildCount={stats.completed} overdueChildCount={stats.overdue}
      childDisplay={childDisplay}
      showRepeatTaskBadge={Boolean(!card.repeatEnabled && (props.showTypeBadges || depth > 0) && (card.repeatInstance || sourceParent?.repeatEnabled))}
      repeatTaskBadgeTooltip={repeatTaskBadgeTooltip}
      repeatTaskBadgeDetails={repeatSource && repeatSource.id !== card.id ? {
        rulePath: sourcePath(repeatSource),
        triggerInstance: instanceTriggerLabel
      } : undefined}
      hideChildDisplayControl={Boolean(props.flat || knownChildCount === 0 && !card.isDirectory)} hideDueDateAction={props.hideDueDateAction} compactTimeAction={props.compactTimeAction}
      collapsed={props.collapsed.has(card.id)} focus={(props.focus?.targetType || 'card') === 'card' && props.focus?.cardId === card.id ? props.focus : null}
      autoEditField={props.autoEditCardId === card.id ? props.autoEditCardField : null} onAutoEditComplete={props.onAutoEditComplete}
      onEdit={(anchor) => props.onEditCard(card, anchor, 'manage')}
      onEditContent={(anchor) => props.onEditCard(card, anchor, 'content')} onCycle={() => props.onCycleStatus(card)}
      onUpdateText={(patch) => props.onUpdateCard(card.id, 'title' in patch ? { ...patch, titleAutoGenerated: false } : patch, card)}
      onSetTags={(tagIds) => props.onUpdateCard(card.id, { tagIds }, card)}
      onFlag={() => props.onUpdateCard(card.id, { flagged: !card.flagged }, card)}
      onOpenDetails={props.onOpenCardDetails ? (anchor) => props.onOpenCardDetails?.(card, anchor) : undefined}
      onDelete={() => props.onUpdateCard(card.id, { status: 'deleted' }, card)}
      onSetTime={(patch) => props.onUpdateCard(card.id, patch, card)}
      onAddChild={() => props.onAddCard(card.boardId, card.id)}
      onAddDirectoryChild={card.isDirectory && props.onAddDirectory ? () => props.onAddDirectory?.(card.boardId, card.id) : undefined}
      onToggleCollapse={() => props.onToggleCollapse(card.id)}
      onSetChildDisplay={(display) => {
        if (props.collapsed.has(card.id)) props.onToggleCollapse(card.id)
        setChildPageHasMore((current) => {
          if (!(card.id in current)) return current
          const next = { ...current }
          delete next[card.id]
          return next
        })
        props.onSetChildDisplay(card.id, display)
      }}
      assignmentProjects={props.assignmentProjects} assignmentBoards={props.assignmentBoards}
      assignmentMode={props.assignmentMode}
      supplementaryActions={props.supplementaryActions?.(card)}
      onActivate={props.onActivateCard ? () => props.onActivateCard?.(card) : undefined}
      onAssign={props.onAssignCard && !card.repeatInstance ? (targetBoardId) => props.onAssignCard?.(card, targetBoardId) : undefined}
      onStartFocus={() => props.onStartFocus(card.id)} onDragStart={() => props.onDragStart(card.id)} onDragEnd={() => props.onDragStart(null)}
      onDragEnter={() => props.onCardDragEnter(props.virtual ? board.id : card.boardId, card.id)}
      onDrop={() => { if (props.dragCardId) props.onDropCard(props.dragCardId, props.virtual ? board.id : card.boardId, card.id); props.onDragStart(null) }}>
      {!props.collapsed.has(card.id) && (children.length > 0 || childrenNotLoaded) && <SubcardsList
        scrollLimited={limitRepeatChildren || allChildren.length > CHILD_VISIBLE_LIMIT
          || hasUnloadedChildPage}
        onReachEnd={hasUnloadedChildPage ? loadNextChildPage : undefined}>
        {children.map((child) => renderCard(child, depth + 1, nextAncestors))}
        {children.length < allChildren.length && <AutoLoadMore className="cards-load-more parent-level" resetKey={children.length}
          label={localize('正在加载更多子卡片', 'Loading more subcards')}
          onLoad={() => setChildRenderBudgets((current) => ({ ...current, [card.id]: childBudget + CHILD_RENDER_PAGE_SIZE }))} />}
        {hasUnloadedChildPage && !loadingChildIds.has(card.id) && <AutoLoadMore className="cards-load-more parent-level"
          loading={loadingChildIds.has(card.id)}
          observe={false}
          resetKey={`${directChildren.length}:${childPageAttempts[card.id] || 0}`}
          label={localize('滚动到底部时自动加载更多子卡片', 'More subcards load automatically near the bottom')}
          onLoad={loadNextChildPage} />}
      </SubcardsList>}
    </CardItem>
  }

  const renderNoteTaskGroup = (group: NoteTaskGroup): React.ReactNode => {
    const virtualId = `note-task-group:${group.noteId}`
    const virtualCard = {
      ...newCard(board.id, null, 'task'),
      id: virtualId,
      title: group.title,
      titleAutoGenerated: group.titleAutoGenerated,
      sourceNoteId: group.noteId,
      directChildCount: group.directChildCount,
      startedAt: null,
      sort: Number.MIN_SAFE_INTEGER
    }
    const loaded = (noteTaskGroupCards[group.noteId] || []).map((card) => cardsById.get(card.id) || card)
    const revealEnsuredTask = Boolean(props.ensureCardId
      && cardsById.get(props.ensureCardId)?.sourceNoteId === group.noteId)
    const childDisplay = revealEnsuredTask
      ? { waiting: true, in_progress: true, done: true, staged: true, abandoned: true, deleted: false }
      : props.childDisplaySelections[virtualId] || DEFAULT_FILTER
    const visible = displayedOrderedChildCards(virtualCard, loaded, childDisplay, displayStatus, false)
    const collapsed = props.collapsed.has(virtualId) && !revealEnsuredTask
    const hasMore = noteTaskGroupCursorsRef.current.get(group.noteId) !== null
    return <CardItem key={virtualId} card={virtualCard} isChild={false}
      virtualNoteGroup disableDrag childCount={group.descendantCount}
      completedChildCount={group.completedDescendantCount} overdueChildCount={group.overdueDescendantCount}
      startBlockers={[]} tags={props.tags} dragging={false} dragTarget={false}
      childDisplay={childDisplay} collapsed={collapsed} focus={null}
      autoEditField={null} onAutoEditComplete={() => undefined}
      onEdit={() => undefined} onEditContent={() => undefined} onCycle={() => undefined}
      onUpdateText={() => undefined} onSetTags={() => undefined} onFlag={() => undefined}
      onDelete={() => undefined} onSetTime={() => undefined} onAddChild={() => undefined}
      onToggleCollapse={() => props.onToggleCollapse(virtualId)}
      onSetChildDisplay={(display) => {
        if (collapsed) props.onToggleCollapse(virtualId)
        props.onSetChildDisplay(virtualId, display)
      }}
      onStartFocus={() => undefined} onDragStart={() => undefined} onDragEnd={() => undefined}
      onDragEnter={() => undefined} onDrop={() => undefined}>
      {!collapsed && <SubcardsList scrollLimited={group.directChildCount > CHILD_VISIBLE_LIMIT}>
        {visible.map((card) => renderCard(card, 1, new Set([virtualId])))}
        {hasMore && <AutoLoadMore className="cards-load-more parent-level" resetKey={`${group.noteId}:${loaded.length}:${noteTaskQueryKey}`}
          label={localize('正在加载更多关联任务', 'Loading more linked tasks')}
          onLoad={() => loadNoteTaskGroupPage(group)} />}
      </SubcardsList>}
    </CardItem>
  }

  return <><div ref={cardsListRef} className={`cards-list${props.minimal ? ' minimal-cards-list' : ''}${listDropTarget ? ' card-drop-target' : ''}`}
    onDragEnter={(event) => {
      if (props.aggregate || !props.dragCardId || event.target !== event.currentTarget) return
      event.preventDefault()
      props.onCardDragEnter(board.id, null)
    }}
    onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }}
    onDrop={(event) => {
      event.preventDefault()
      if (!props.aggregate && props.dragCardId) props.onDropCard(props.dragCardId, board.id)
      props.onDragStart(null)
    }}>
    {cards.length === 0 && noteTaskGroups.length === 0 && !props.hasMoreCards
      && <div className="board-empty">{localize("暂无卡片", "No cards")}</div>}
    {noteTaskGroups.map(renderNoteTaskGroup)}
    {renderedCards.map((card) => {
      const currentCard = cardsById.get(card.id) || card
      return renderCard(currentCard, props.flat || !cardsById.has(currentCard.parentId || '') ? 0 : 1)
    })}
    {(renderedCards.length < cards.length || props.hasMoreCards) && <AutoLoadMore
      className={props.renderBoardOverflow ? 'board-page-sentinel' : 'cards-load-more board-level'}
      resetKey={`${renderedCards.length}:${cards.length}:${props.pageLoadResetKey ?? ''}:${rootPageAttempt}`}
      label={localize('正在加载更多卡片', 'Loading more cards')}
      loading={rootPageLoading}
      onLoad={revealMoreCards} />}
    {props.footer}
  </div>
  {props.renderBoardOverflow?.(rootPageLoading)}
  </>
}
