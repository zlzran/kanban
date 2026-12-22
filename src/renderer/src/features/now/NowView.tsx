import { createPortal } from 'react-dom'
import { AimOutlined, ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, FileTextOutlined, PlusOutlined, UndoOutlined } from '../../components/icons/Glyph'
import CardItem from '../boards/CardItem'
import { DEFAULT_FILTER } from '../../../../shared/constants'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardShell, BoardState, CardTag, GlobalCardPage, NowCandidate, NowCardPage, Project } from '../../../../shared/types'
import { dateTimeInputValue } from '../../../../shared/utils'
import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { CardActionIcon, MoreIcon } from '../../components/icons/AppIcons'
import { showAppAlert, showAppConfirm } from '../../components/feedback/AppDialogPopover'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'
import { preloadNoteBlockEditor } from '../notes/NoteEditorHost'
import { useCommittedCardOverlay } from '../../hooks/useCommittedCardOverlay'

interface NowViewProps {
  active?: boolean; hideHeader?: boolean; suspended?: boolean; now: number; state: BoardState
  fixedBoardWidthPixels: number | null; fixedBoardColumns: number | null
  tunedBoardWidthPixels?: number | null; tunedBoardGapPixels?: number | null
  activeProjects: Project[]; activeTags: CardTag[]; projectIds: Set<string>
  onCardsLoaded: (page: GlobalCardPage) => void
  skippedUntil: Record<string, string>
  onSkippedUntilChange: (value: Record<string, string>) => Promise<void>
  today: { date: string | null; cardIds: string[] }
  onTodayChange: (value: { date: string; cardIds: string[] }) => Promise<void>
  boardOrder: string[]
  onBoardOrderChange: (value: string[]) => Promise<void>
  boardHeights: Record<string, number>
  onBoardHeightsChange: (value: Record<string, number>) => Promise<void>
  onEditCard: (card: BoardCard, anchor: DOMRect, intent?: 'manage' | 'content') => void
  onOpenRecentNote: (noteId: string) => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void
  onCycleStatus: (card: BoardCard) => void | Promise<unknown>
  onAddCard: (boardId: string, parentId: string | null) => unknown
  onStartFocus: (cardId: string) => void
  onLocateCard: (cardId: string, boardId: string) => void
}

function localDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function signalSet(card: BoardCard, candidate: NowCandidate | undefined, now: number): Set<string> {
  const signals = new Set<string>(candidate?.signals || [])
  if (card.flagged) signals.add('flagged')
  if (card.status === 'in_progress') signals.add('in_progress')
  if (card.dueAt) {
    const remaining = new Date(card.dueAt).getTime() - now
    if (Number.isFinite(remaining)) {
      if (remaining < 0) signals.add('overdue')
      else if (remaining <= 86_400_000) signals.add('due_24h')
      else if (remaining <= 3 * 86_400_000) signals.add('due_3d')
    }
  }
  return signals
}

function recommendationReasons(card: BoardCard, candidate: NowCandidate | undefined, now: number) {
  const reasons: { text: string; tone?: 'late' | 'soon' | 'active' }[] = []
  const signals = signalSet(card, candidate, now)
  if (signals.has('focused')) reasons.push({ text: localize('当前正在专注', 'Current focus'), tone: 'active' })
  if (signals.has('overdue')) {
    const minutes = Math.floor((now - Date.parse(card.dueAt || '')) / 60000)
    const text = minutes >= 1440 ? formatLocalized('已逾期 {count} 天', 'Overdue by {count} day(s)', { count: Math.floor(minutes / 1440) })
      : minutes >= 60 ? formatLocalized('已逾期 {count} 小时', 'Overdue by {count} hour(s)', { count: Math.floor(minutes / 60) })
      : minutes > 0 ? formatLocalized('已逾期 {count} 分钟', 'Overdue by {count} min', { count: minutes }) : localize('刚刚逾期', 'Just overdue')
    reasons.push({ text, tone: 'late' })
  } else if (signals.has('due_24h')) reasons.push({ text: localize('24 小时内截止', 'Due within 24 hours'), tone: 'soon' })
  else if (signals.has('due_3d')) reasons.push({ text: localize('3 天内截止', 'Due within 3 days'), tone: 'soon' })
  if (signals.has('unblocks_tasks')) reasons.push({ text: formatLocalized('有 {count} 个后续任务依赖它', '{count} dependent task(s)', { count: candidate?.unblocksTaskCount || 0 }) })
  if (signals.has('stale_important')) reasons.push({ text: localize('重要且至少 7 天未推进', 'Important and inactive for at least 7 days') })
  else if (signals.has('flagged')) reasons.push({ text: localize('已标记重要', 'Marked important') })
  if (signals.has('recent_focus')) {
    const focusedAt = formatTime(candidate?.recentlyFocusedAt)
    reasons.push({ text: focusedAt ? formatLocalized('上次专注 · {time}', 'Last focused · {time}', { time: focusedAt }) : localize('曾经专注过', 'Focused before') })
  }
  if (signals.has('in_progress')) reasons.push({ text: localize('正在推进', 'In progress'), tone: 'active' })
  if (signals.has('backlog')) reasons.push({ text: localize('待处理超过 7 天', 'Waiting for more than 7 days') })
  if (!reasons.length) reasons.push({ text: localize('没有阻塞，现在可开始', 'Unblocked and ready to start') })
  return reasons
}

function formatTime(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

export function NowView({
  active = true, hideHeader = false, suspended = false, now, state, activeProjects, projectIds,
  onCardsLoaded, skippedUntil, onSkippedUntilChange, today, onTodayChange,
  activeTags, onEditCard, onOpenRecentNote, onUpdateCard, onStartFocus, onLocateCard, onCycleStatus, onAddCard
}: NowViewProps): React.JSX.Element {
  const [cards, setCards] = useState<BoardCard[]>([])
  useCommittedCardOverlay(setCards)
  const [boards, setBoards] = useState<BoardShell[]>([])
  const [candidates, setCandidates] = useState<NowCandidate[]>([])
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [localSkippedUntil, setLocalSkippedUntil] = useState<Record<string, string>>(() => skippedUntil || {})
  const draggedTodayId = useRef<string | null>(null)
  const [dropSlot, setDropSlot] = useState<number | null>(null)
  const [todayIds, setTodayIds] = useState<string[]>(() => today.date === localDateKey(now) ? today.cardIds : [])
  const [lastSkippedId, setLastSkippedId] = useState<string | null>(null)
  const [suggestionType, setSuggestionType] = useState<NowCandidate['queue']>('smart')
  const [smartIds, setSmartIds] = useState<string[] | undefined>([])
  const [hasBatchSkips, setHasBatchSkips] = useState<boolean>()
  const [batchUndo, setBatchUndo] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [savingSkip, setSavingSkip] = useState(false)
  const [skipMenu, setSkipMenu] = useState<{ id: string; top: number; right: number } | null>(null)
  useEffect(() => {
    if (!skipMenu) return
    const close = (): void => setSkipMenu(null)
    const outside = (e: PointerEvent): void => {
      if (!(e.target instanceof Element && e.target.closest('.now-skip-menu, .now-skip-action'))) close()
    }
    const escape = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [skipMenu])
  const smartVisible = suggestionType === 'smart'
  const generationRef = useRef(0)
  const loadedQueryKeyRef = useRef<string | null>(null)
  const inFlightQueryKeyRef = useRef<string | null>(null)
  const refreshAfterFlightRef = useRef(false)
  const suspendedRef = useRef(suspended)
  const activeRef = useRef(active)
  suspendedRef.current = suspended
  activeRef.current = active
  const todayKey = localDateKey(now)
  const queryNow = dateTimeInputValue(new Date(Math.floor(now / 60_000) * 60_000))
  const activeSkippedCardIds = useMemo(() => Object.entries(localSkippedUntil)
    .flatMap(([cardId, until]) => new Date(until).getTime() > new Date(queryNow).getTime() ? [cardId] : [])
    .sort(), [localSkippedUntil, queryNow])
  const queryKey = useMemo(() => JSON.stringify({
    projects: [...projectIds].sort(), queryNow, smartVisible,
    focusCardId: state.focus?.targetType === 'card' ? state.focus.cardId : null,
    todayDate: today.date, todayCardIds: today.cardIds,
    skippedCardIds: activeSkippedCardIds
  }), [smartVisible, activeSkippedCardIds, projectIds, queryNow, state.focus?.cardId, state.focus?.targetType,
    today.cardIds, today.date])

  useEffect(() => { setLocalSkippedUntil(skippedUntil || {}) }, [skippedUntil])
  useEffect(() => { setTodayIds(today.date === todayKey && Array.isArray(today.cardIds) ? today.cardIds : []) }, [today.cardIds, today.date, todayKey])

  const load = useCallback((force = false, rotate = false, batchAction?: { kind: 'skip' | 'undo'; cardId: string }): void => {
    if (!activeRef.current || suspendedRef.current) return
    if (inFlightQueryKeyRef.current === queryKey) {
      if (force) refreshAfterFlightRef.current = true
      return
    }
    if (!force && loadedQueryKeyRef.current === queryKey) return
    const generation = ++generationRef.current
    inFlightQueryKeyRef.current = queryKey
    setLoading(true)
    void workspaceRepository.loadNowCards({
      // An empty query scope means all projects to SQLite. A locked focus
      // selection must still allow only the system inbox.
      projectIds: projectIds.size ? [...projectIds].sort() : ['__no_visible_projects__'],
      now: queryNow, smartVisible, rotate, batchAction,
      focusCardId: state.focus?.targetType === 'card' ? state.focus.cardId : null,
      todayCardIds: today.date === todayKey ? today.cardIds : [], skippedCardIds: activeSkippedCardIds
    }, 48).then((page: NowCardPage) => {
      // A late Today response must never repopulate its query-only cache after
      // navigation has promoted a note into Notes view. Otherwise the Today
      // cleanup can evict that destination note again.
      if (!activeRef.current || suspendedRef.current || generation !== generationRef.current) return
      const normalizedPage: NowCardPage = {
        ...page,
        cards: Array.isArray(page?.cards) ? page.cards : [], boards: Array.isArray(page?.boards) ? page.boards : [],
        candidates: Array.isArray(page?.candidates) ? page.candidates : [], recentNoteIds: Array.isArray(page?.recentNoteIds) ? page.recentNoteIds : [],
        total: Number.isFinite(page?.total) ? page.total : 0, nextCursor: page?.nextCursor || null
      }
      setLoadFailed(false)
      setSmartIds(normalizedPage.smartIds)
      setHasBatchSkips(normalizedPage.hasBatchSkips)
      if (batchAction?.kind === 'skip') {
        setBatchUndo(batchAction.cardId)
        setLastSkippedId(null)
      } else if (rotate || batchAction || !normalizedPage.hasBatchSkips) setBatchUndo(null)
      setCards(normalizedPage.cards); setBoards(normalizedPage.boards); setCandidates(normalizedPage.candidates)
      setRecentNoteIds(normalizedPage.recentNoteIds); onCardsLoaded(normalizedPage)
      loadedQueryKeyRef.current = queryKey
    }).catch((error) => {
      if (generation === generationRef.current) setLoadFailed(true)
      console.error('加载今天推荐失败', error)
    })
      .finally(() => {
        if (inFlightQueryKeyRef.current === queryKey) inFlightQueryKeyRef.current = null
        if (generation === generationRef.current) setLoading(false)
        if (refreshAfterFlightRef.current && activeRef.current && !suspendedRef.current) {
          refreshAfterFlightRef.current = false
          queueMicrotask(() => load(true))
        }
      })
  }, [smartVisible, activeSkippedCardIds, onCardsLoaded, projectIds, queryKey, queryNow, state.focus?.cardId, state.focus?.targetType, today.cardIds, today.date, todayKey])

  useEffect(() => load(), [active, load, suspended])
  useEffect(() => {
    if (active) return
    generationRef.current += 1
    inFlightQueryKeyRef.current = null
    refreshAfterFlightRef.current = false
  }, [active])
  useEffect(() => {
    const refresh = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      if (!changes.some((change) => change.entityType === 'card' || change.entityType === 'board'
        || change.entityType === 'project' || change.entityType === 'focus_record')) return
      loadedQueryKeyRef.current = null
      if (activeRef.current) load(true)
    }
    window.addEventListener('yishankanban:entities-changed', refresh)
    return () => window.removeEventListener('yishankanban:entities-changed', refresh)
  }, [load])

  const cardsById = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards])
  const candidatesById = useMemo(() => new Map(candidates.map((candidate) => [candidate.cardId, candidate])), [candidates])
  const todayCards = todayIds.flatMap((id) => { const card = cardsById.get(id); return card ? [card] : [] })
  const todayIdSet = new Set(todayIds)
  const suggestedCards = cards.filter((card) => candidatesById.has(card.id) && !todayIdSet.has(card.id)
    && !(localSkippedUntil[card.id] && new Date(localSkippedUntil[card.id]).getTime() > now))
  const suggestionsByQueue = useMemo(() => {
    const queues = new Map<NowCandidate['queue'], BoardCard[]>()
    for (const card of suggestedCards) {
      const queue = candidatesById.get(card.id)?.queue
      if (queue) queues.set(queue, [...(queues.get(queue) || []), card])
    }
    const allowed = new Map(suggestedCards.map(card => [card.id, card]))
    // During hot reload the running main process can predate smartIds.
    // Only use its filtered candidates when the field is absent.
    queues.set('smart', smartIds === undefined
      ? suggestedCards.slice(0, 6)
      : smartIds.flatMap(id => allowed.get(id) || []))
    return queues
  }, [smartIds, candidatesById, suggestedCards])
  const recentNotes = recentNoteIds.flatMap((id) => { const card = cardsById.get(id); return card ? [card] : [] })
  useEffect(() => {
    if (!active || !recentNotes.length) return
    // Opening a recent note is a direct user action. Idle callbacks can be
    // postponed indefinitely while paged Today queries keep the renderer busy,
    // leaving the modal stuck on its editor-chunk loading state.
    void preloadNoteBlockEditor()
  }, [active, recentNotes.length])
  const executionCards = useMemo(() => cards.filter((card) => card.kind !== 'note'), [cards])
  // Query-backed cards must be classified against the kanban shells returned
  // by the same SQLite read. The shared workspace cache may still contain the
  // previous execution mode for a kanban that was just changed elsewhere.
  const executionState = useMemo<BoardState>(() => {
    const shellsById = new Map(boards.map((board) => [board.id, board]))
    return {
      ...state,
      boards: state.boards.map((board) => {
        const shell = shellsById.get(board.id)
        return shell ? { ...board, executionMode: shell.executionMode } : board
      })
    }
  }, [boards, state])
  const execution = usePagedCardExecutionFacts(executionCards, executionState, now)
  const projectsById = useMemo(() => new Map(activeProjects.map((project) => [project.id, project])), [activeProjects])
  const boardsById = useMemo(() => new Map(boards.map((board) => [board.id, board])), [boards])
  const suggestionTypes = useMemo(() => [
    { key: 'smart' as const, title: localize('智能推荐', 'Smart picks'), hint: localize('综合截止时间、重要性、最近推进和任务依赖，每天推荐最多 6 项', 'Up to six daily picks based on deadlines, importance, focus and dependencies'), cards: suggestionsByQueue.get('smart') || [] },
    { key: 'quadrant_1' as const, title: localize('紧急重要', 'Urgent & important'), hint: localize('已标记重要，且已逾期或将在 3 天内到期', 'Important and overdue or due within 3 days'), cards: (suggestionsByQueue.get('quadrant_1') || []).slice(0, 6) },
    { key: 'focused_unfinished' as const, title: localize('最近进行', 'Recently active'), hint: localize('当前或过去 7 天内有专注记录', 'Focused now or in the past 7 days'), cards: (suggestionsByQueue.get('focused_unfinished') || []).slice(0, 6) },
    { key: 'quadrant_2' as const, title: localize('长期规划', 'Long-term planning'), hint: localize('已标记重要，但当前并不紧急', 'Important but not currently urgent'), cards: (suggestionsByQueue.get('quadrant_2') || []).slice(0, 6) },
    { key: 'quadrant_3' as const, title: localize('临时急事', 'Urgent requests'), hint: localize('已逾期或将在 3 天内到期，但未标记重要', 'Due soon but not marked important'), cards: (suggestionsByQueue.get('quadrant_3') || []).slice(0, 6) },
    { key: 'backlog' as const, title: localize('积压', 'Backlog'), hint: localize('至少 7 天没有更新，且未进入其他推荐类型', 'Not updated for at least 7 days and not in another type'), cards: (suggestionsByQueue.get('backlog') || []).slice(0, 6) }
  ], [suggestionsByQueue])
  const visibleSuggestions = suggestionTypes.find((type) => type.key === suggestionType)?.cards || []

  const contextLabel = (card: BoardCard): string => {
    const board = boardsById.get(card.boardId)
    const project = board ? projectsById.get(board.projectId) : undefined
    return [project && localizeGeneratedName(project.title, project.titleAutoGenerated), board && localizeGeneratedName(board.title, board.titleAutoGenerated)]
      .filter(Boolean).join(' › ') || localize('收件箱', 'Inbox')
  }

  const persistToday = (cardIds: string[]): void => { setTodayIds(cardIds); void onTodayChange({ date: todayKey, cardIds }) }
  const addToToday = (cardId: string): void => persistToday([...todayIds.filter((id) => id !== cardId), cardId])
  const removeFromToday = (cardId: string): void => persistToday(todayIds.filter((id) => id !== cardId))
  const saveSkip = async (cardId?: string, duration?: number): Promise<void> => {
    if (savingSkip) return
    const next = cardId ? Object.fromEntries(Object.entries(localSkippedUntil).filter(([,until]) => Date.parse(until) > now)) : {}
    if (cardId && duration) {
      const until = new Date(now)
      if (duration === 1) until.setHours(24, 0, 0, 0)
      else until.setDate(until.getDate() + 7)
      next[cardId] = duration === Infinity ? '9999-12-31T00:00:00.000Z' : until.toISOString()
    } else if (cardId) delete next[cardId]
    setSavingSkip(true)
    try {
      await onSkippedUntilChange(next)
      setLocalSkippedUntil(next)
      setBatchUndo(null)
      setLastSkippedId(duration && cardId ? cardId : null)
    } catch {
      await showAppAlert({ title: localize('推荐设置未保存', 'Recommendation settings were not saved'),
        message: localize('请检查工作空间是否可写，然后重试。', 'Check that the workspace is writable and try again.') })
    } finally { setSavingSkip(false) }
  }
  // Only reorder the saved Today list. Hidden ids keep their places.
  const reorderToday = (from: number, to: number): void => {
    if (from === to || from < 0 || to < 0 || to >= todayCards.length) return
    const ordered = todayCards.map(card => card.id)
    ordered.splice(to, 0, ...ordered.splice(from, 1))
    let index = 0
    persistToday(todayIds.map(id => cardsById.has(id) ? ordered[index++] : id))
  }
  const endTodayDrag = (): void => {
    draggedTodayId.current = null
    setDropSlot(null)
  }
  const handleTodayDrag = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!draggedTodayId.current) return
    event.preventDefault()
    event.stopPropagation()
    const from = todayCards.findIndex(card => card.id === draggedTodayId.current)
    if (from < 0) return endTodayDrag()
    // A slot is the gap before a row, including the gap after the last row.
    const list = event.currentTarget
    const row = (event.target as Element).closest<HTMLElement>('.card-item')
    let slot = todayCards.length
    if (row && row.parentElement === list) {
      const index = todayCards.findIndex(card => card.id === row.dataset.pageFocusId)
      if (index < 0) return
      const rect = row.getBoundingClientRect()
      const dy = event.clientY - rect.top - rect.height / 2
      slot = index + (dy > 0 || (Math.abs(dy) <= 1 && index > from) ? 1 : 0)
    } else {
      const next = Array.from(list.children).findIndex(child => child.getBoundingClientRect().top > event.clientY)
      if (next >= 0) slot = next
    }
    const to = slot > from ? slot - 1 : slot
    if (event.type === 'drop') {
      endTodayDrag()
      reorderToday(from, to)
    } else {
      event.dataTransfer.dropEffect = 'move'
      setDropSlot(from === to ? null : slot)
    }
  }
  const cancelCard = async (card: BoardCard): Promise<void> => {
    const title = localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)
    const confirmed = await showAppConfirm({
      title: localize('确认删除卡片', 'Confirm deleting card'),
      message: formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title }),
      cancelLabel: localize('取消', 'Cancel'),
      confirmLabel: localize('确认删除', 'Confirm deletion'), danger: true
    })
    if (confirmed) onUpdateCard(card.id, { status: 'deleted' }, card)
  }
  const renderTodayCard = (card: BoardCard, index: number): React.JSX.Element => {
    const board = boardsById.get(card.boardId) ?? state.boards.find(candidate => candidate.id === card.boardId)
    const canLocateInProject = board && projectsById.has(board.projectId)
    return <CardItem key={card.id} card={card} tags={activeTags} isChild={false} childCount={card.directChildCount ?? 0}
      completedChildCount={0} overdueChildCount={0} hideChildDisplayControl collapsed
      childDisplay={board?.filter ?? DEFAULT_FILTER} showRepeatTaskBadge={Boolean(card.repeatInstance)}
      startBlockers={execution.blockers[card.id] ?? []} executionCheck={execution.checks[card.id]}
      focus={state.focus?.cardId === card.id ? state.focus : null}
      dragging={false} dragTarget={false} todayOrderOnly
      todayDropEdge={dropSlot === index ? 'before' : dropSlot === todayCards.length && index === dropSlot - 1 ? 'after' : undefined}
      autoEditField={null} onAutoEditComplete={() => {}}
      onEdit={anchor => onEditCard(card, anchor, 'manage')} onEditContent={anchor => onEditCard(card, anchor, 'content')}
      onCycle={() => onCycleStatus(card)}
      onUpdateText={patch => onUpdateCard(card.id, 'title' in patch ? { ...patch, titleAutoGenerated: false } : patch, card)}
      onSetTags={tagIds => onUpdateCard(card.id, { tagIds }, card)}
      onFlag={() => onUpdateCard(card.id, { flagged: !card.flagged }, card)}
      onDelete={() => onUpdateCard(card.id, { status: 'deleted' }, card)}
      onSetTime={patch => onUpdateCard(card.id, patch, card)}
      onAddChild={() => onAddCard(card.boardId, card.id)} onStartFocus={() => onStartFocus(card.id)}
      onToggleCollapse={async () => {
        const title = localize('这里无法展开子卡片', 'Child cards cannot expand here')
        if (!canLocateInProject) {
          await showAppAlert({
            title,
            message: localize('「今天要做」只显示加入今天的卡片。请在原卡片所在的收件箱或看板中展开子卡片。',
              'Today only shows cards added to it. Expand this card in its inbox or kanban to see its children.')
          })
          return
        }
        const locate = await showAppConfirm({
          title,
          message: localize('「今天要做」只显示加入今天的卡片。前往项目后，可在看板中展开这张卡片。',
            'Today only shows cards added to it. Open the project to expand this card in its kanban.'),
          confirmLabel: localize('在项目中定位', 'Locate in project'),
          cancelLabel: localize('留在今天', 'Stay in Today')
        })
        if (locate) onLocateCard(card.id, card.boardId)
      }} onSetChildDisplay={() => {}} onDragStart={() => { draggedTodayId.current = card.id }}
      onDragEnd={endTodayDrag} onDragEnter={() => {}} onDrop={() => {}}
      supplementaryActions={<div className="today-card-actions">
        <button type="button" className="card-action-button" disabled={index === 0} aria-label={localize('上移', 'Move up')} title={localize('上移', 'Move up')} onClick={() => reorderToday(index, index - 1)}><ArrowUpOutlined /></button>
        <button type="button" className="card-action-button" disabled={index === todayCards.length - 1} aria-label={localize('下移', 'Move down')} title={localize('下移', 'Move down')} onClick={() => reorderToday(index, index + 1)}><ArrowDownOutlined /></button>
        <button type="button" className="card-action-button" aria-label={localize('移出今天', 'Remove from today')} onClick={() => removeFromToday(card.id)}>{localize('移出', 'Remove')}</button>
        {canLocateInProject && <button type="button" className="card-action-button" aria-label={localize('在项目中定位', 'Locate in project')} title={localize('在项目中定位', 'Locate in project')}
          onClick={() => onLocateCard(card.id, card.boardId)}><AimOutlined /></button>}
      </div>} />
  }
  const renderSuggestion = (card: BoardCard): React.JSX.Element => {
    const reasons = recommendationReasons(card, candidatesById.get(card.id), now)
    const executionCheck = execution.checks[card.id]
    return <div className="now-card suggestion" key={card.id}>
      <div className="now-card-title">{localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)}</div>
      <div className="now-card-reasons" aria-label={localize('推荐理由', 'Recommendation reasons')}>{reasons.map((reason) => <em key={reason.text} data-tone={reason.tone}>{reason.text}</em>)}</div>
      {executionCheck && <button type="button" className="execution-check"
        disabled={executionCheck.status === 'loading'} onClick={executionCheck.retry}
        aria-label={executionCheck.status === 'error'
          ? localize('执行条件加载失败，点击重试', 'Execution check failed. Retry')
          : localize('正在确认执行条件…', 'Checking execution conditions…')}>
        {executionCheck.status === 'error'
          ? localize('执行条件加载失败，点击重试', 'Execution check failed. Retry')
          : localize('正在确认执行条件…', 'Checking execution conditions…')}
      </button>}
      <div className="now-card-actions">
        <button type="button" className="now-add-today-action" onClick={() => addToToday(card.id)}><PlusOutlined aria-hidden="true" />{localize('加入今天', 'Add to today')}</button>
        <button type="button" className="now-skip-action" disabled={savingSkip} aria-expanded={skipMenu?.id === card.id}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect()
            setSkipMenu(skipMenu?.id === card.id ? null : { id: card.id, right: window.innerWidth - rect.right,
              top: rect.bottom + 172 < window.innerHeight ? rect.bottom + 4 : Math.max(4, rect.top - 168) })
          }}>{localize('跳过', 'Skip')}</button>
        {skipMenu?.id === card.id && createPortal(<div className="now-skip-menu app-floating-menu" style={{ top: skipMenu.top, right: skipMenu.right }}>
          {smartVisible && hasBatchSkips !== undefined && <button type="button" disabled={loading} onClick={() => {
            setSkipMenu(null)
            load(true, false, { kind: 'skip', cardId: card.id })
          }}>{localize('本次跳过', 'Skip this batch')}</button>}
          {([ [1, localize('今天跳过', 'Skip today')], [7, localize('跳过 7 天', 'Skip for 7 days')], [Infinity, localize('不再推荐', 'Never suggest')] ] as const)
            .map(([duration, label]) => <button type="button" key={duration} onClick={() => {
              setSkipMenu(null)
              void saveSkip(card.id, duration)
            }}>{label}</button>)}
        </div>, document.body)}
        <button type="button" className="secondary-button icon-only" title={localize('完成', 'Complete')} aria-label={localize('完成', 'Complete')} onClick={() => onUpdateCard(card.id, { status: 'done' }, card)}><CheckOutlined /></button>
        <div className="delete-card-action now-cancel-action"><button type="button" className="card-action-button icon-only" data-tooltip={localize('删除', 'Delete')} aria-label={localize('删除', 'Delete')} onClick={() => { void cancelCard(card) }}><CardActionIcon name="cancel" /></button></div>
        <button type="button" className="secondary-button icon-only now-more-action" data-card-editor-trigger
          title={localize('更多', 'More')} aria-label={localize('更多', 'More')}
          onClick={(event) => onEditCard(card, event.currentTarget.getBoundingClientRect(), 'manage')}><MoreIcon /></button>
      </div>
    </div>
  }
  const renderRecentNote = (card: BoardCard): React.JSX.Element => <button type="button" className="now-recent-note" key={card.id}
    onClick={() => onOpenRecentNote(card.id)}>
    <FileTextOutlined aria-hidden="true" />
    <span><strong>{localizeGeneratedName(card.title || '未命名笔记', card.titleAutoGenerated || !card.title)}</strong>
      <small>{contextLabel(card)}{formatTime(card.updatedAt) ? ` · ${formatTime(card.updatedAt)}` : ''}</small></span>
  </button>

  return <div className={`now-view-host page-content-region${active ? '' : ' hidden'}`} aria-hidden={!active}>
    {!hideHeader && <header className="topbar page-top-region"><div className="topbar-title"><h1>{localize('今天', 'Today')}</h1></div></header>}
    <div className="page-content-shell page-content-region page-content-padded now-page-content">
      <div className="now-layout">
        <section className="now-today-panel">
          <header className="now-section-heading"><div><h2>{localize('今天要做', 'Today')}</h2></div><span>{todayCards.length}</span></header>
          {todayCards.length ? <div className="now-today-list cards-list"
            onDragOverCapture={handleTodayDrag} onDropCapture={handleTodayDrag}
            onDragLeave={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropSlot(null)
            }}>{todayCards.map(renderTodayCard)}</div>
            : <div className="now-today-empty">
              <svg aria-hidden="true" width="44" height="32" viewBox="0 0 44 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <path d="M12 22a10 10 0 0 1 20 0" fill="var(--control-soft)" />
                <path d="M3 22h38M11 27h22M22 3v4M8 9l3 3M36 9l-3 3M4 16l3 1M40 16l-3 1" />
              </svg>
              <strong>{localize('今天还没有任务', 'No tasks for today yet')}</strong>
              <span>{localize('从推荐中挑选今天要做的任务', 'Choose a suggested task to add to today')}</span>
            </div>}
        </section>
        <div className="now-right">
          <section className="now-suggestions-panel">
            <header className="now-section-heading"><div><h2>{localize('为你推荐', 'Suggested for you')}</h2></div>
              <div className="now-batch-actions">
                {!!activeSkippedCardIds.length && <button disabled={savingSkip} onClick={() => void saveSkip()}>{localize('恢复全部跳过项', 'Restore all skipped')}</button>}
                {smartVisible && smartIds && <button disabled={loading || (!smartIds.length && !hasBatchSkips)} onClick={() => load(true, true)}>{localize('换一批', 'Shuffle')}</button>}
              </div>
            </header>
            <nav className="now-suggestion-tabs" aria-label={localize('选择任务类型', 'Choose task type')}>
              {suggestionTypes.map((type) => <button type="button" key={type.key} className={suggestionType === type.key ? 'selected' : ''}
                aria-pressed={suggestionType === type.key} title={type.hint} onClick={() => setSuggestionType(type.key)}><span>{type.title}</span><b>{type.cards.length}</b></button>)}
            </nav>
            {lastSkippedId && <div className="now-undo"><span>{localize('已跳过', 'Skipped')}</span><button type="button" disabled={savingSkip} onClick={() => void saveSkip(lastSkippedId)}><UndoOutlined />{localize('撤销', 'Undo')}</button></div>}
            {smartVisible && batchUndo && <div className="now-undo"><span>{localize('已移至后续推荐', 'Moved to later recommendations')}</span>
              <button type="button" disabled={loading} onClick={() => load(true, false, { kind: 'undo', cardId: batchUndo })}><UndoOutlined />{localize('撤销', 'Undo')}</button></div>}
            {smartVisible && !smartIds && !loadFailed && <p className="now-compact-empty">{localize('暂按分类顺序显示，退出并重新打开应用后启用智能排序。', 'Showing categories in order. Quit and reopen the app to enable smart ranking.')}</p>}
            {loadFailed ? <div className="now-undo" role="alert">{localize('推荐加载失败', 'Could not load suggestions')}<button disabled={loading} onClick={() => load(true)}>{localize('重试', 'Retry')}</button></div>
              : loading && !cards.length ? <div className="now-empty">{localize('正在整理可执行任务…', 'Finding actionable tasks…')}</div>
              : <div className="now-suggestion-list">{visibleSuggestions.length ? visibleSuggestions.map(renderSuggestion)
                : <p className="now-quadrant-empty">{localize('这个类型暂无任务', 'No tasks in this category')}</p>}</div>}
          </section>
          <section className="now-recent-notes">
            <header className="now-section-heading"><div><h2>{localize('最近编辑的笔记', 'Recently edited notes')}</h2></div></header>
            {recentNotes.length ? <div>{recentNotes.map(renderRecentNote)}</div> : <p className="now-compact-empty">{localize('还没有最近编辑的笔记', 'No recently edited notes')}</p>}
          </section>
        </div>
      </div>
    </div>
  </div>
}

export default NowView
