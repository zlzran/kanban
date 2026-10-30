import { localize } from '../../contexts/LanguageContext'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CardList, TagProjectFilter } from '../boards/BoardComponents'
import BoardStatusFilterAction from '../boards/BoardStatusFilterAction'
import type { BoardShell, GlobalCardPageCursor, ImportantCardQuery, Tag } from '../../../../shared/types'
import MergeRepeatsButton from '../filters/MergeRepeatsButton'
import { AutoLoadMore } from '../../components/AutoLoadMore'
import { OverflowIcon } from '../../components/icons/AppIcons'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { dateTimeInputValue } from '../../../../shared/utils'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'

export interface ImportantViewProps {
  hideHeader?: boolean
  state: BoardState
  now: number
  activeProjects: Project[]
  activeTags: Tag[]
  collapsed: Set<string>
  dragCardId: string | null
  dragCardTargetId: string | null
  dragCardTargetBoardId: string | null
  inlineEditingCardId: string | null
  inlineEditingCardField: 'title' | 'content'
  childDisplaySelections: Record<string, ChildDisplay>
  importantProjectIds: Set<string>
  importantFilter: BoardFilter
  onImportantFilterChange: (value: BoardFilter) => void
  onImportantProjectIdsChange: (value: Set<string>) => void
  mergeRepeats: boolean
  onMergeRepeatsChange: (value: boolean) => void
  onAutoEditCardComplete: () => void
  onSetChildDisplay: (cardId: string, value: ChildDisplay) => void
  onAddCard: (boardId: string, parentId?: string | null) => void
  onEditCard: (card: BoardCard, anchor: DOMRect) => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void
  onCycleStatus: (card: BoardCard) => void
  onToggleCollapse: (cardId: string) => void
  onDragStart?: (cardId: string | null) => void
  onCardDragEnter?: (boardId: string, beforeId?: string | null) => void
  onDropCard: (cardId: string, boardId: string, beforeId?: string | null) => void
  onStartFocus: (cardId: string) => void
  // App 风格命名兼容别名
  onStartCardDrag?: (cardId: string | null) => void
  onPreviewCardPosition?: (boardId: string, beforeId?: string | null) => void
}

export function ImportantView(props: ImportantViewProps): React.JSX.Element {
  const {
    hideHeader = false, now,
    activeProjects, activeTags, state, collapsed, dragCardId, dragCardTargetId,
    dragCardTargetBoardId, inlineEditingCardId, inlineEditingCardField,
    childDisplaySelections, importantProjectIds, importantFilter,
    onImportantFilterChange, onImportantProjectIdsChange, mergeRepeats, onMergeRepeatsChange,
    onAutoEditCardComplete, onSetChildDisplay,
    onAddCard, onEditCard, onUpdateCard, onCycleStatus, onToggleCollapse,
    onDropCard, onStartFocus
  } = props
  const onDragStart = props.onDragStart ?? props.onStartCardDrag ?? ((): void => { })
  const onCardDragEnter = props.onCardDragEnter ?? props.onPreviewCardPosition ?? ((): void => { })
  const [queryCards, setQueryCards] = useState<BoardCard[]>([])
  const [queryBoards, setQueryBoards] = useState<BoardShell[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [cursor, setCursor] = useState<GlobalCardPageCursor | null>(null)
  const [loading, setLoading] = useState(false)
  const [entityVersion, setEntityVersion] = useState(0)
  const queryNow = dateTimeInputValue(new Date(Math.floor(now / 60_000) * 60_000))
  const query = useMemo<ImportantCardQuery>(() => ({
    projectIds: [...importantProjectIds].sort(),
    statuses: (['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const).filter((status) => importantFilter[status]),
    mergeRepeats,
    now: queryNow
  }), [importantFilter, importantProjectIds, mergeRepeats, queryNow])
  const queryRef = useRef(query)
  queryRef.current = query
  const generationRef = useRef(0)
  const loadingRef = useRef(false)
  const loadPage = useCallback((pageCursor: GlobalCardPageCursor | null, replace: boolean): void => {
    if (!replace && loadingRef.current) return
    const generation = replace ? generationRef.current + 1 : generationRef.current
    if (replace) generationRef.current = generation
    loadingRef.current = true
    setLoading(true)
    void workspaceRepository.loadImportantCards(queryRef.current, pageCursor, 60).then((page) => {
      if (generation !== generationRef.current) return
      setQueryCards((current) => {
        const byId = new Map((replace ? [] : current).map((card) => [card.id, card]))
        page.cards.forEach((card) => byId.set(card.id, card))
        return [...byId.values()]
      })
      setQueryBoards((current) => {
        const byId = new Map((replace ? [] : current).map((board) => [board.id, board]))
        page.boards.forEach((board) => byId.set(board.id, board))
        return [...byId.values()]
      })
      if (replace) setTotalCount(page.total)
      setCursor(page.nextCursor)
    }).catch((error) => console.error('加载重要卡片失败', error)).finally(() => {
      if (generation !== generationRef.current) return
      loadingRef.current = false
      setLoading(false)
    })
  }, [])
  useEffect(() => {
    // This is a read-only, database-backed page. Waiting for every unrelated
    // editor/sync write makes navigation latency depend on background work.
    // Committed entity changes already trigger the narrow refresh below.
    loadPage(null, true)
  }, [loadPage, query])
  useEffect(() => {
    const applyMutation = (event: Event): void => {
      const card = (event as CustomEvent<BoardCard>).detail
      if (!card?.id) return
      setQueryCards((current) => {
        const index = current.findIndex((candidate) => candidate.id === card.id)
        if (index < 0 || (current[index].recordVersion || 0) > (card.recordVersion || 0)) return current
        const next = [...current]
        next[index] = card
        return next
      })
      setEntityVersion((version) => version + 1)
      // The committed mutation may change membership, the authoritative
      // total, or the stable cursor (flag/status/hierarchy included). Replace
      // the bounded query instead of trying to repair those independently.
      loadPage(null, true)
    }
    const refreshEntity = (): void => setEntityVersion((version) => version + 1)
    window.addEventListener('yishankanban:card-mutated', applyMutation)
    window.addEventListener('yishankanban:entities-changed', refreshEntity)
    return () => {
      window.removeEventListener('yishankanban:card-mutated', applyMutation)
      window.removeEventListener('yishankanban:entities-changed', refreshEntity)
    }
  }, [loadPage])
  useEffect(() => {
    const refreshQuery = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      const queryFields = new Set(['*', 'flagged', 'status', 'executionStatus', 'lifecycleStatus', 'boardId', 'parentId'])
      if (changes.some((change) => change.entityType === 'board' || change.entityType === 'project'
        || change.entityType === 'card' && (change.operation === 'delete'
          || !change.fields?.length || change.fields.some((field) => queryFields.has(field))))) loadPage(null, true)
    }
    window.addEventListener('yishankanban:entities-changed', refreshQuery)
    return () => window.removeEventListener('yishankanban:entities-changed', refreshQuery)
  }, [loadPage])
  const displayedFlaggedCards = useMemo(() => queryCards
    .filter((card) => card.flagged && card.status !== 'deleted'), [entityVersion, queryCards])
  const { blockers: pageExecutionFacts, checks: executionChecks } = usePagedCardExecutionFacts(displayedFlaggedCards, state, now)
  const queryContextBoards = useMemo<Board[]>(() => queryBoards.map((board) => ({
    ...board,
    cards: displayedFlaggedCards.filter((card) => card.boardId === board.id)
  })), [displayedFlaggedCards, queryBoards])
  const importantBoard = useMemo<Board>(() => ({
    id: '__yishankanban_important__', projectId: '', status: 'active', statusChangedAt: null,
    title: localize('重要', 'Important'), titleAutoGenerated: true, color: '#e6a02d', sort: 0, height: null,
    executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0,
    filter: { ...importantFilter, deleted: false }, cards: displayedFlaggedCards
  }), [displayedFlaggedCards, importantFilter, state.displaySettings.language])
  return <>
    {!hideHeader && <header className="topbar page-top-region">
      <div className="topbar-title"><h1>{localize("重要", "Important")}</h1><span>{totalCount}</span></div>
    </header>}
    <section className="page-filter-region">
      <section className="overdue-display-bar compact">
        <div className="page-display-leading" />
        <div className="overdue-display-action">
          <TagProjectFilter projects={activeProjects} selectedIds={importantProjectIds} onChange={onImportantProjectIdsChange} />
          <MergeRepeatsButton value={mergeRepeats} onChange={onMergeRepeatsChange} />
          <BoardStatusFilterAction value={importantFilter} managementOpen={false} onOpen={() => undefined} onChange={onImportantFilterChange} />
        </div>
      </section>
    </section>
    <div className="page-content-shell page-content-region page-content-padded">
      <section className="important-view themed-board-surface bottom-docked-surface">
        <CardList board={importantBoard} tags={activeTags} aggregate flat showTypeBadges mergeRepeats={mergeRepeats} contextCards={displayedFlaggedCards} contextBoards={queryContextBoards} contextProjects={state.projects} startBlockers={pageExecutionFacts} executionChecks={executionChecks}
          collapsed={collapsed} focus={state.focus} dragCardId={dragCardId}
          dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
          autoEditCardId={inlineEditingCardId} autoEditCardField={inlineEditingCardField} onAutoEditComplete={onAutoEditCardComplete}
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          onAddCard={onAddCard} onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onCycleStatus={onCycleStatus} onToggleCollapse={onToggleCollapse}
          onDragStart={onDragStart} onCardDragEnter={onCardDragEnter} onDropCard={onDropCard} onStartFocus={onStartFocus}
          footer={loading ? <span className="cards-load-more project-level loading" role="status"
            aria-label={localize('正在加载重要卡片', 'Loading important cards')}><OverflowIcon direction="down" /></span>
            : cursor ? <AutoLoadMore className="cards-load-more project-level" onLoad={() => loadPage(cursor, false)}
              resetKey={displayedFlaggedCards.length} label={localize('正在加载更多', 'Loading more')} /> : null} />
      </section>
    </div>
  </>
}

export default ImportantView
