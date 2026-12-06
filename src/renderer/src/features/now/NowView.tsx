import { AimOutlined, ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, FileTextOutlined, ForwardOutlined, MinusOutlined, PlayCircleOutlined, PlusOutlined, UndoOutlined } from '@ant-design/icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardShell, BoardState, CardTag, GlobalCardPage, NowCandidate, NowCardPage, Project } from '../../../../shared/types'
import { dateTimeInputValue } from '../../../../shared/utils'
import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { CardActionIcon, MoreIcon } from '../../components/icons/AppIcons'
import { showAppConfirm } from '../../components/feedback/AppDialogPopover'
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

function recommendationReasons(card: BoardCard, candidate: NowCandidate | undefined, now: number): string[] {
  const reasons: string[] = []
  const signals = signalSet(card, candidate, now)
  if (signals.has('focused')) reasons.push(localize('当前正在专注', 'Current focus'))
  if (signals.has('overdue')) {
    const days = card.dueAt ? Math.max(1, Math.ceil((now - new Date(card.dueAt).getTime()) / 86_400_000)) : 0
    reasons.push(formatLocalized('已逾期 {count} 天', 'Overdue by {count} day(s)', { count: days }))
  } else if (signals.has('due_24h')) reasons.push(localize('24 小时内截止', 'Due within 24 hours'))
  else if (signals.has('due_3d')) reasons.push(localize('3 天内截止', 'Due within 3 days'))
  if (signals.has('unblocks_tasks')) reasons.push(formatLocalized('完成后可解除 {count} 个任务', 'Unblocks {count} task(s)', { count: candidate?.unblocksTaskCount || 0 }))
  if (signals.has('flagged')) reasons.push(localize('已标记重要', 'Marked important'))
  if (signals.has('recent_focus')) {
    const focusedAt = formatTime(candidate?.recentlyFocusedAt)
    reasons.push(focusedAt ? formatLocalized('上次专注 · {time}', 'Last focused · {time}', { time: focusedAt }) : localize('曾经专注过', 'Focused before'))
  }
  if (signals.has('in_progress')) reasons.push(localize('正在推进', 'In progress'))
  if (signals.has('backlog')) reasons.push(localize('待处理超过 7 天', 'Waiting for more than 7 days'))
  if (!reasons.length) reasons.push(localize('没有阻塞，现在可开始', 'Unblocked and ready to start'))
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
  onEditCard, onOpenRecentNote, onUpdateCard, onStartFocus, onLocateCard
}: NowViewProps): React.JSX.Element {
  const [cards, setCards] = useState<BoardCard[]>([])
  useCommittedCardOverlay(setCards)
  const [boards, setBoards] = useState<BoardShell[]>([])
  const [candidates, setCandidates] = useState<NowCandidate[]>([])
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [localSkippedUntil, setLocalSkippedUntil] = useState<Record<string, string>>(() => skippedUntil || {})
  const [todayIds, setTodayIds] = useState<string[]>(() => today.date === localDateKey(now) ? today.cardIds : [])
  const [lastSkippedId, setLastSkippedId] = useState<string | null>(null)
  const [suggestionType, setSuggestionType] = useState<NowCandidate['queue']>('quadrant_1')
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
    projects: [...projectIds].sort(), queryNow,
    focusCardId: state.focus?.targetType === 'card' ? state.focus.cardId : null,
    todayDate: today.date, todayCardIds: today.cardIds,
    skippedCardIds: activeSkippedCardIds
  }), [activeSkippedCardIds, projectIds, queryNow, state.focus?.cardId, state.focus?.targetType,
    today.cardIds, today.date])

  useEffect(() => { setLocalSkippedUntil(skippedUntil || {}) }, [skippedUntil])
  useEffect(() => { setTodayIds(today.date === todayKey && Array.isArray(today.cardIds) ? today.cardIds : []) }, [today.cardIds, today.date, todayKey])

  const load = useCallback((force = false): void => {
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
      projectIds: [...projectIds].sort(), now: queryNow,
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
      setCards(normalizedPage.cards); setBoards(normalizedPage.boards); setCandidates(normalizedPage.candidates)
      setRecentNoteIds(normalizedPage.recentNoteIds); onCardsLoaded(normalizedPage)
      loadedQueryKeyRef.current = queryKey
    }).catch((error) => console.error('加载今天推荐失败', error))
      .finally(() => {
        if (inFlightQueryKeyRef.current === queryKey) inFlightQueryKeyRef.current = null
        if (generation === generationRef.current) setLoading(false)
        if (refreshAfterFlightRef.current && activeRef.current && !suspendedRef.current) {
          refreshAfterFlightRef.current = false
          queueMicrotask(() => load(true))
        }
      })
  }, [activeSkippedCardIds, onCardsLoaded, projectIds, queryKey, queryNow, state.focus?.cardId, state.focus?.targetType, today.cardIds, today.date, todayKey])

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
    return queues
  }, [candidatesById, suggestedCards])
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
    { key: 'quadrant_1' as const, title: localize('紧急重要', 'Urgent & important'), hint: localize('已标记重要，且已逾期或将在 3 天内到期', 'Important and overdue or due within 3 days'), cards: (suggestionsByQueue.get('quadrant_1') || []).slice(0, 6) },
    { key: 'focused_unfinished' as const, title: localize('最近进行', 'Recently active'), hint: localize('当前推进或最近有推进记录', 'Currently or recently focused'), cards: (suggestionsByQueue.get('focused_unfinished') || []).slice(0, 6) },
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
  const skipToday = (cardId: string, remove = false): void => {
    if (remove) removeFromToday(cardId)
    const tomorrow = new Date(now); tomorrow.setHours(24, 0, 0, 0)
    const next = { ...localSkippedUntil, [cardId]: tomorrow.toISOString() }
    setLocalSkippedUntil(next); setLastSkippedId(cardId); void onSkippedUntilChange(next)
  }
  const undoSkip = (): void => {
    if (!lastSkippedId) return
    const next = { ...localSkippedUntil }; delete next[lastSkippedId]
    setLocalSkippedUntil(next); setLastSkippedId(null); void onSkippedUntilChange(next)
  }
  const moveToday = (cardId: string, offset: -1 | 1): void => {
    const index = todayIds.indexOf(cardId)
    const target = index + offset
    if (index < 0 || target < 0 || target >= todayIds.length) return
    const next = [...todayIds]
    ;[next[index], next[target]] = [next[target], next[index]]
    persistToday(next)
  }
  const cancelCard = async (card: BoardCard): Promise<void> => {
    const title = localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)
    const confirmed = await showAppConfirm({
      title: localize('确认删除卡片', 'Confirm deleting card'),
      message: formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title }),
      cancelLabel: localize('保留卡片', 'Keep card'),
      confirmLabel: localize('确认删除', 'Confirm deletion'), danger: true
    })
    if (confirmed) onUpdateCard(card.id, { status: 'deleted' }, card)
  }
  const renderCard = (card: BoardCard, mode: 'today' | 'suggestion', index = 0): React.JSX.Element => {
    const reasons = recommendationReasons(card, candidatesById.get(card.id), now)
    const board = state.boards.find((candidate) => candidate.id === card.boardId && candidate.status === 'active')
    const canLocateInProject = Boolean(board && state.projects.some((project) => project.id === board.projectId && !project.deletedAt && !project.archivedAt))
    const executionCheck = execution.checks[card.id]
    return <div className={`now-card ${mode}`} key={card.id}>
      <div className="now-card-title">{localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)}</div>
      <div className="now-card-reasons" aria-label={localize('推荐理由', 'Recommendation reasons')}>{reasons.map((reason) => <em key={reason}>{reason}</em>)}</div>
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
        {mode === 'suggestion' ? <>
          <button type="button" className="secondary-button icon-only now-add-today-action" title={localize('添加到今天', 'Add to today')} aria-label={localize('添加到今天', 'Add to today')} onClick={() => addToToday(card.id)}><PlusOutlined /></button>
          <button type="button" className="secondary-button icon-only now-skip-action" title={localize('跳过', 'Skip')} aria-label={localize('跳过', 'Skip')} onClick={() => skipToday(card.id)}><ForwardOutlined /></button>
        </> : <>
          <button type="button" className="secondary-button icon-only" disabled={index === 0} aria-label={localize('上移', 'Move up')} onClick={() => moveToday(card.id, -1)}><ArrowUpOutlined /></button>
          <button type="button" className="secondary-button icon-only" disabled={index === todayCards.length - 1} aria-label={localize('下移', 'Move down')} onClick={() => moveToday(card.id, 1)}><ArrowDownOutlined /></button>
        </>}
        {mode === 'today' && <button type="button" className="secondary-button icon-only" disabled={Boolean(executionCheck)} title={localize('开始任务推进', 'Start task focus')} aria-label={localize('开始任务推进', 'Start task focus')} onClick={() => onStartFocus(card.id)}><PlayCircleOutlined /></button>}
        <button type="button" className="secondary-button icon-only" title={localize('完成', 'Complete')} aria-label={localize('完成', 'Complete')} onClick={() => onUpdateCard(card.id, { status: 'done' }, card)}><CheckOutlined /></button>
        {mode === 'today' && <button type="button" className="secondary-button icon-only" title={localize('移出今天', 'Remove from today')} aria-label={localize('移出今天', 'Remove from today')} onClick={() => removeFromToday(card.id)}><MinusOutlined /></button>}
        <div className="delete-card-action now-cancel-action"><button type="button" className="card-action-button icon-only" data-tooltip={localize('删除', 'Delete')} aria-label={localize('删除', 'Delete')} onClick={() => { void cancelCard(card) }}><CardActionIcon name="cancel" /></button></div>
        {mode === 'today' && canLocateInProject && <button type="button" className="secondary-button icon-only now-locate-action"
          title={localize('在项目中定位', 'Locate in project')} aria-label={localize('在项目中定位', 'Locate in project')}
          onClick={() => onLocateCard(card.id, card.boardId)}><AimOutlined /></button>}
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
          <header className="now-section-heading"><div><h2>{localize('今天要做', 'Today')}</h2></div></header>
          {todayCards.length ? <div className="now-today-list">{todayCards.map((card, index) => renderCard(card, 'today', index))}</div>
            : <div className="now-today-empty"><strong>{localize('今天还没有任务', 'No tasks for today yet')}</strong></div>}
          <section className="now-recent-notes">
            <header className="now-section-heading"><div><h2>{localize('最近编辑的笔记', 'Recently edited notes')}</h2></div></header>
            {recentNotes.length ? <div>{recentNotes.map(renderRecentNote)}</div> : <p className="now-compact-empty">{localize('还没有最近编辑的笔记', 'No recently edited notes')}</p>}
          </section>
        </section>
        <section className="now-suggestions-panel">
          <header className="now-section-heading"><div><h2>{localize('为你推荐', 'Suggested for you')}</h2></div></header>
          <nav className="now-suggestion-tabs" aria-label={localize('选择任务类型', 'Choose task type')}>
            {suggestionTypes.map((type) => <button type="button" key={type.key} className={suggestionType === type.key ? 'selected' : ''}
              aria-pressed={suggestionType === type.key} title={type.hint} onClick={() => setSuggestionType(type.key)}><span>{type.title}</span><b>{type.cards.length}</b></button>)}
          </nav>
          {lastSkippedId && <div className="now-undo"><span>{localize('已跳过，今天不再推荐', 'Skipped for today')}</span><button type="button" onClick={undoSkip}><UndoOutlined />{localize('撤销', 'Undo')}</button></div>}
          {loading && !cards.length ? <div className="now-empty">{localize('正在整理可执行任务…', 'Finding actionable tasks…')}</div>
            : <div className="now-suggestion-list">{visibleSuggestions.length ? visibleSuggestions.map((card) => renderCard(card, 'suggestion'))
              : <p className="now-quadrant-empty">{localize('这个类型暂无任务', 'No tasks in this category')}</p>}</div>}
        </section>
      </div>
    </div>
  </div>
}

export default NowView
