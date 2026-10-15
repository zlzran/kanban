import { ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, FileTextOutlined, ForwardOutlined, MinusOutlined, PlayCircleOutlined, PlusOutlined, UndoOutlined } from '@ant-design/icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardShell, BoardState, CardTag, GlobalCardPage, NowCandidate, NowCardPage, Project } from '../../../../shared/types'
import { dateTimeInputValue } from '../../../../shared/utils'
import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'
import { CardActionIcon, MoreIcon } from '../../components/icons/AppIcons'
import { showAppConfirm } from '../../components/feedback/AppDialogPopover'

interface NowViewProps {
  hideHeader?: boolean
  now: number
  state: BoardState
  activeProjects: Project[]
  activeTags: CardTag[]
  projectIds: Set<string>
  onCardsLoaded: (page: GlobalCardPage) => void
  skippedUntil: Record<string, string>
  onSkippedUntilChange: (value: Record<string, string>) => Promise<void>
  today: { date: string | null; cardIds: string[] }
  onTodayChange: (value: { date: string; cardIds: string[] }) => Promise<void>
  onEditCard: (card: BoardCard, anchor: DOMRect, intent?: 'manage' | 'content') => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void
  onCycleStatus: (card: BoardCard) => void | Promise<unknown>
  onAddCard: (boardId: string, parentId: string | null) => unknown
  onStartFocus: (cardId: string) => void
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
    reasons.push(focusedAt
      ? formatLocalized('上次专注 · {time}', 'Last focused · {time}', { time: focusedAt })
      : localize('曾经专注过', 'Focused before'))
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

export function NowView({ hideHeader = false, now, state, activeProjects, projectIds, onCardsLoaded, skippedUntil, onSkippedUntilChange, today, onTodayChange, onEditCard, onUpdateCard, onStartFocus }: NowViewProps): React.JSX.Element {
  const [cards, setCards] = useState<BoardCard[]>([])
  const [boards, setBoards] = useState<BoardShell[]>([])
  const [candidates, setCandidates] = useState<NowCandidate[]>([])
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [localSkippedUntil, setLocalSkippedUntil] = useState<Record<string, string>>(() => skippedUntil || {})
  const [todayIds, setTodayIds] = useState<string[]>(() => today.date === localDateKey(now) ? today.cardIds : [])
  const [lastSkippedId, setLastSkippedId] = useState<string | null>(null)
  const [suggestionType, setSuggestionType] = useState<NowCandidate['queue']>('quadrant_1')
  const generationRef = useRef(0)
  const todayKey = localDateKey(now)
  const queryNow = dateTimeInputValue(new Date(Math.floor(now / 60_000) * 60_000))
  const activeSkippedCardIds = useMemo(() => Object.entries(localSkippedUntil)
    .flatMap(([cardId, until]) => new Date(until).getTime() > new Date(queryNow).getTime() ? [cardId] : [])
    .sort(), [localSkippedUntil, queryNow])

  useEffect(() => { setLocalSkippedUntil(skippedUntil || {}) }, [skippedUntil])
  useEffect(() => { setTodayIds(today.date === todayKey && Array.isArray(today.cardIds) ? today.cardIds : []) }, [today.cardIds, today.date, todayKey])

  const load = useCallback((): void => {
    const generation = ++generationRef.current
    setLoading(true)
    void workspaceRepository.flushPendingWrites()
      .then(() => workspaceRepository.loadNowCards({
        projectIds: [...projectIds].sort(), now: queryNow,
        focusCardId: state.focus?.targetType === 'card' ? state.focus.cardId : null,
        todayCardIds: today.date === todayKey ? today.cardIds : [],
        skippedCardIds: activeSkippedCardIds
      }, 48))
      .then((page: NowCardPage) => {
        if (generation !== generationRef.current) return
        const normalizedPage: NowCardPage = {
          ...page,
          cards: Array.isArray(page?.cards) ? page.cards : [],
          boards: Array.isArray(page?.boards) ? page.boards : [],
          candidates: Array.isArray(page?.candidates) ? page.candidates : [],
          recentNoteIds: Array.isArray(page?.recentNoteIds) ? page.recentNoteIds : [],
          total: Number.isFinite(page?.total) ? page.total : 0,
          nextCursor: page?.nextCursor || null
        }
        setCards(normalizedPage.cards)
        setBoards(normalizedPage.boards)
        setCandidates(normalizedPage.candidates)
        setRecentNoteIds(normalizedPage.recentNoteIds)
        setTotal(normalizedPage.total)
        onCardsLoaded(normalizedPage)
      })
      .catch((error) => console.error('加载现在推荐失败', error))
      .finally(() => { if (generation === generationRef.current) setLoading(false) })
  }, [activeSkippedCardIds, onCardsLoaded, projectIds, queryNow, state.focus?.cardId, state.focus?.targetType, today.cardIds, today.date, todayKey])

  useEffect(load, [load, state.incrementalPersistenceVersion])
  useEffect(() => {
    const refresh = (): void => load()
    window.addEventListener('cardex:card-mutated', refresh)
    window.addEventListener('cardex:entities-changed', refresh)
    return () => {
      window.removeEventListener('cardex:card-mutated', refresh)
      window.removeEventListener('cardex:entities-changed', refresh)
    }
  }, [load])

  const projectsById = useMemo(() => new Map(activeProjects.map((project) => [project.id, project])), [activeProjects])
  const boardsById = useMemo(() => new Map(boards.map((board) => [board.id, board])), [boards])
  const cardsById = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards])
  const candidatesById = useMemo(() => new Map(candidates.map((candidate) => [candidate.cardId, candidate])), [candidates])
  const executionBlockers = usePagedCardExecutionFacts(cards, state, now)
  const todayCards = todayIds.flatMap((id) => { const card = cardsById.get(id); return card && !executionBlockers[id] ? [card] : [] })
  const todayIdSet = new Set(todayIds)
  const suggestedCards = cards.filter((card) => candidatesById.has(card.id) && !todayIdSet.has(card.id) && !executionBlockers[card.id]
    && !(localSkippedUntil[card.id] && new Date(localSkippedUntil[card.id]).getTime() > now))

  const suggestionsByQueue = useMemo(() => {
    const queues = new Map<NowCandidate['queue'], BoardCard[]>()
    for (const card of suggestedCards) {
      const queue = candidatesById.get(card.id)?.queue
      if (queue) queues.set(queue, [...(queues.get(queue) || []), card])
    }
    return queues
  }, [candidatesById, suggestedCards])
  const focusedCards = suggestionsByQueue.get('focused_unfinished') || []
  const backlogCards = suggestionsByQueue.get('backlog') || []
  const recentNotes = recentNoteIds.flatMap((id) => {
    const card = cardsById.get(id)
    return card ? [card] : []
  })

  const groupedSuggestions = useMemo(() => {
    const groups = [
      { key: 'do', title: localize('紧急重要', 'Urgent & important'), hint: localize('合并展示临近到期和长期逾期任务，每组最多 3 条', 'Combines tasks due soon and long overdue, showing up to 3 from each group'), cards: suggestionsByQueue.get('quadrant_1') || [] },
      { key: 'plan', title: localize('长期规划', 'Long-term planning'), hint: localize('已标记重要，但当前并不紧急', 'Marked important, but not currently urgent'), cards: suggestionsByQueue.get('quadrant_2') || [] },
      { key: 'quick', title: localize('临时急事', 'Urgent requests'), hint: localize('已过期或将在 3 天内到期，但未标记重要', 'Overdue or due within 3 days, but not marked important'), cards: suggestionsByQueue.get('quadrant_3') || [] }
    ]
    return groups
  }, [suggestionsByQueue])
  const suggestionTypes = useMemo(() => [
    { ...groupedSuggestions[0], key: 'quadrant_1' as const },
    { key: 'focused_unfinished' as const, title: localize('最近进行', 'Recently active'), hint: null, cards: focusedCards },
    { ...groupedSuggestions[1], key: 'quadrant_2' as const },
    { ...groupedSuggestions[2], key: 'quadrant_3' as const },
    { key: 'backlog' as const, title: localize('积压', 'Backlog'), hint: localize('未归入其他推荐类型，且超过 7 天没有更新；最多显示 6 条', 'Not in another suggestion category and not updated for more than 7 days; shows up to 6'), cards: backlogCards }
  ], [backlogCards, focusedCards, groupedSuggestions])
  const visibleSuggestions = suggestionTypes.find((type) => type.key === suggestionType)?.cards || []

  const contextLabel = (card: BoardCard): string => {
    const board = boardsById.get(card.boardId)
    const project = board ? projectsById.get(board.projectId) : undefined
    return [project && localizeGeneratedName(project.title, project.titleAutoGenerated), board && localizeGeneratedName(board.title, board.titleAutoGenerated)]
      .filter(Boolean).join(' › ') || localize('收件箱', 'Inbox')
  }

  const persistToday = (cardIds: string[]): void => {
    setTodayIds(cardIds)
    void onTodayChange({ date: todayKey, cardIds })
  }
  const addToToday = (cardId: string): void => persistToday([...todayIds.filter((id) => id !== cardId), cardId])
  const removeFromToday = (cardId: string): void => persistToday(todayIds.filter((id) => id !== cardId))
  const moveToday = (cardId: string, offset: -1 | 1): void => {
    const index = todayIds.indexOf(cardId)
    const target = index + offset
    if (index < 0 || target < 0 || target >= todayIds.length) return
    const next = [...todayIds]
    ;[next[index], next[target]] = [next[target], next[index]]
    persistToday(next)
  }
  const skipToday = (cardId: string): void => {
    const tomorrow = new Date(now)
    tomorrow.setHours(24, 0, 0, 0)
    const next = { ...localSkippedUntil, [cardId]: tomorrow.toISOString() }
    setLocalSkippedUntil(next)
    setLastSkippedId(cardId)
    void onSkippedUntilChange(next)
  }
  const undoSkip = (): void => {
    if (!lastSkippedId) return
    const next = { ...localSkippedUntil }
    delete next[lastSkippedId]
    setLocalSkippedUntil(next)
    setLastSkippedId(null)
    void onSkippedUntilChange(next)
  }
  const cancelCard = async (card: BoardCard): Promise<void> => {
    const title = localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)
    const confirmed = await showAppConfirm({
      title: localize('确认取消卡片', 'Confirm canceling card'),
      message: formatLocalized('“{title}”将移到已取消，可在设置中恢复。', '“{title}” will be moved to Canceled and can be restored in Settings.', { title }),
      confirmLabel: localize('确认', 'Confirm'),
      danger: true
    })
    if (confirmed) onUpdateCard(card.id, { status: 'deleted' }, card)
  }

  const renderCard = (card: BoardCard, mode: 'today' | 'suggestion', index = 0): React.JSX.Element => {
    const reasons = recommendationReasons(card, candidatesById.get(card.id), now)
    return <div className={`now-card ${mode}`} key={card.id}>
      <div className="now-card-title">
        {localizeGeneratedName(card.title || '未命名卡片', card.titleAutoGenerated || !card.title)}
      </div>
      <div className="now-card-reasons" aria-label={localize('推荐理由', 'Recommendation reasons')}>{reasons.map((reason) => <em key={reason}>{reason}</em>)}</div>
      <div className="now-card-actions">
        {mode === 'suggestion'
          ? <>
            <button type="button" className="secondary-button icon-only now-add-today-action" title={localize('加入今天', 'Add to today')} aria-label={localize('加入今天', 'Add to today')} onClick={() => addToToday(card.id)}><PlusOutlined /></button>
            <button type="button" className="secondary-button icon-only now-skip-action" title={localize('跳过', 'Skip')} aria-label={localize('跳过', 'Skip')} onClick={() => skipToday(card.id)}><ForwardOutlined /></button>
          </>
          : <>
            <button type="button" className="secondary-button icon-only" disabled={index === 0} aria-label={localize('上移', 'Move up')} onClick={() => moveToday(card.id, -1)}><ArrowUpOutlined /></button>
            <button type="button" className="secondary-button icon-only" disabled={index === todayCards.length - 1} aria-label={localize('下移', 'Move down')} onClick={() => moveToday(card.id, 1)}><ArrowDownOutlined /></button>
          </>}
        <button type="button" className="secondary-button icon-only" title={localize('开始任务推进', 'Start task focus')} aria-label={localize('开始任务推进', 'Start task focus')} onClick={() => onStartFocus(card.id)}><PlayCircleOutlined /></button>
        <button type="button" className="secondary-button icon-only" title={localize('完成', 'Complete')} aria-label={localize('完成', 'Complete')} onClick={() => onUpdateCard(card.id, { status: 'done' }, card)}><CheckOutlined /></button>
        {mode === 'today' && <button type="button" className="secondary-button icon-only" title={localize('移出今天', 'Remove from today')} aria-label={localize('移出今天', 'Remove from today')} onClick={() => removeFromToday(card.id)}><MinusOutlined /></button>}
        <div className="delete-card-action now-cancel-action">
          <button type="button" className="card-action-button icon-only" data-tooltip={localize('取消', 'Cancel')} aria-label={localize('取消', 'Cancel')}
            onClick={() => { void cancelCard(card) }}><CardActionIcon name="cancel" /></button>
        </div>
        <button type="button" className="secondary-button icon-only now-more-action" title={localize('更多', 'More')} aria-label={localize('更多', 'More')}
          onClick={(event) => onEditCard(card, event.currentTarget.getBoundingClientRect(), 'manage')}><MoreIcon /></button>
      </div>
    </div>
  }

  const renderRecentNote = (card: BoardCard): React.JSX.Element => <button type="button" className="now-recent-note" key={card.id}
    onClick={(event) => onEditCard(card, event.currentTarget.getBoundingClientRect(), 'content')}>
    <FileTextOutlined aria-hidden="true" />
    <span><strong>{localizeGeneratedName(card.title || '未命名笔记', card.titleAutoGenerated || !card.title)}</strong>
      <small>{contextLabel(card)}{formatTime(card.updatedAt) ? ` · ${formatTime(card.updatedAt)}` : ''}</small></span>
  </button>

  return <>
    {!hideHeader && <header className="topbar page-top-region">
      <div className="topbar-title"><h1>{localize('现在', 'Now')}</h1>{total > 0 && <span>{total}</span>}</div>
    </header>}
    <div className="page-content-shell page-content-region page-content-padded now-page-content">
      <div className="now-layout">
        <section className="now-today-panel">
          <header className="now-section-heading"><div><h2>{localize('今天要做', 'Today')}</h2></div></header>
          {todayCards.length ? <div className="now-today-list">{todayCards.map((card, index) => renderCard(card, 'today', index))}</div>
            : <div className="now-today-empty"><strong>{localize('今天还没有承诺任务', 'No commitments for today yet')}</strong></div>}
          <section className="now-recent-notes">
            <header className="now-section-heading"><div><h2>{localize('最近编辑的笔记', 'Recently edited notes')}</h2></div></header>
            {recentNotes.length ? <div>{recentNotes.map(renderRecentNote)}</div>
              : <p className="now-compact-empty">{localize('还没有最近编辑的笔记', 'No recently edited notes')}</p>}
          </section>
        </section>

        <section className="now-suggestions-panel">
          <header className="now-section-heading"><div><h2>{localize('为你推荐', 'Suggested for you')}</h2></div></header>
          <nav className="now-suggestion-tabs" aria-label={localize('选择任务类型', 'Choose task type')}>
            {suggestionTypes.map((type) => <button type="button" key={type.key}
              className={suggestionType === type.key ? 'selected' : ''}
              aria-pressed={suggestionType === type.key} title={type.hint || undefined} onClick={() => setSuggestionType(type.key)}>
              <span>{type.title}</span><b>{type.cards.length}</b>
            </button>)}
          </nav>
          {lastSkippedId && <div className="now-undo"><span>{localize('已跳过，今天不再推荐', 'Skipped for today')}</span><button type="button" onClick={undoSkip}><UndoOutlined />{localize('撤销', 'Undo')}</button></div>}
          {loading && !cards.length ? <div className="now-empty">{localize('正在整理可执行任务…', 'Finding actionable tasks…')}</div>
            : <div className="now-suggestion-list">{visibleSuggestions.length
              ? visibleSuggestions.map((card) => renderCard(card, 'suggestion'))
              : <p className="now-quadrant-empty">{localize('这个类型暂无任务', 'No tasks in this category')}</p>}</div>}
        </section>
      </div>
    </div>
  </>
}

export default NowView
