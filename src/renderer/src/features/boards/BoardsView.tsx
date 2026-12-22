import { localize } from '../../contexts/LanguageContext'
import { memo, useEffect, useMemo, useState, type RefObject } from 'react'
import { BoardColumn } from './BoardComponents'
import { OverflowIcon } from '../../components/icons/AppIcons'
import type { Tag } from '../../../../shared/types'
import { isProjectInboxBoardId } from '../../../../shared/constants'
import { affectsAggregates } from '../../domain/aggregateInvalidation'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'
import { boardPageLoadResetKey } from '../../../../shared/utils/cardPageQuery'
import { boardLayoutStyle, useBoardViewportHeight } from './boardLayout'

export interface BoardsViewProps {
  onHideProjectInbox: (projectId: string) => void
  visibleBoards: Board[]
  activeProjects: Project[]
  activeTags: Tag[]
  state: BoardState
  now: number
  workspaceCardsById: Map<string, BoardCard>
  workspaceBoardsById: Map<string, Board>
  workspaceProjectsById: Map<string, Project>
  startBlockersById: Record<string, string[]>
  collapsed: Set<string>
  dragCardId: string | null
  dragCardTargetId: string | null
  dragCardTargetBoardId: string | null
  dragBoardId: string | null
  dragBoardTargetId: string | null
  inlineEditingBoardId: string | null
  inlineEditingCardId: string | null
  inlineEditingCardField: 'title' | 'content'
  childDisplaySelections: Record<string, ChildDisplay>
  filterBoardId: string | null
  isTagViewActive: boolean
  isStatusViewActive: boolean
  isNotesViewActive: boolean
  ensureBoardId?: string | null
  ensureCardId?: string | null
  hasMoreBoardsRight: boolean
  hasMoreBoardsBelow: boolean
  fixedBoardWidthPixels: number | null
  fixedBoardColumns: number | null
  tunedBoardWidthPixels?: number | null
  tunedBoardGapPixels?: number | null
  boardsViewportRef: RefObject<HTMLDivElement | null>
  dragBoardIdRef: RefObject<string | null>
  dragBoardTargetIdRef: RefObject<string | null>
  onAutoEditTitleComplete: () => void
  onAutoEditCardComplete: () => void
  onBoardFilterChange: (boardId: string, filter: BoardFilter) => void
  statusViewWaitingMergeRepeats: boolean
  onStatusViewWaitingMergeRepeatsChange: (value: boolean) => void
  onSetChildDisplay: (cardId: string, value: ChildDisplay) => void
  onManageBoard: (boardId: string) => void
  onCloseBoardManagement: () => void
  onBoardDragStart: (boardId: string) => void
  onAddCard: (boardId: string, parentId?: string | null) => void
  onAddDirectory: (boardId: string, parentId?: string | null) => void
  onAddVirtualCard?: (board: Board) => void
  onBatchAddCards: (boardId: string) => void
  onEditCard: (card: BoardCard, anchor: DOMRect) => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void
  onCycleStatus: (card: BoardCard) => void
  onRenameBoard: (boardId: string, title: string) => void | Partial<Board>
  onSetBoardStatus: (boardId: string, status: Board['status']) => void
  onSetBoardExecutionMode: (boardId: string, mode: Board['executionMode']) => void
  onSetBoardProject: (boardId: string, projectId: string) => void | Partial<Board>
  onSetBoardHeight: (boardId: string, height: number | null) => void
  onBoardDragEnter: (targetId: string) => void
  onBoardDrop: (draggedId: string, targetId: string) => void
  onBoardDragEnd: () => void
  onToggleCollapse: (cardId: string) => void
  onLoadMoreChildren: (cardId: string, onFirstPage?: () => void, onSettled?: (hasMore?: boolean) => void) => void
  onDragStart?: (cardId: string | null) => void
  onCardDragEnter?: (boardId: string, beforeId?: string | null) => void
  onDropCard: (cardId: string, boardId: string, beforeId?: string | null) => void
  onTagViewDropCard: (cardId: string, targetBoardId: string) => void
  onStartFocus: (cardId: string) => void
  onAddBoard: () => void
  hasMoreCardsByBoardId: Set<string>
  statusPageResetKey?: string
  tagPageResetKey?: string
  onLoadMoreCards: (boardId: string, onSettled?: () => void) => void
  onMaterializeCard?: (cardId: string) => void
  cardCountsByBoardId: Record<string, number>
  // App 风格命名的同处理器别名，用于与 App.tsx 中透传的 ops 名称对齐，行为不变。
  onStartCardDrag?: (cardId: string | null) => void
  onPreviewCardPosition?: (boardId: string, beforeId?: string | null) => void
}

function BoardsViewComponent(props: BoardsViewProps): React.JSX.Element {
  const {
    visibleBoards, activeProjects, activeTags, state, workspaceCardsById, workspaceBoardsById, workspaceProjectsById, startBlockersById,
    collapsed, dragCardId, dragCardTargetId, dragCardTargetBoardId,
    dragBoardId, dragBoardTargetId, inlineEditingBoardId, inlineEditingCardId,
    inlineEditingCardField, childDisplaySelections,
    filterBoardId, isTagViewActive, isStatusViewActive, isNotesViewActive, ensureCardId, hasMoreBoardsRight, hasMoreBoardsBelow,
    fixedBoardWidthPixels, fixedBoardColumns, tunedBoardWidthPixels, tunedBoardGapPixels, boardsViewportRef,
    dragBoardIdRef, dragBoardTargetIdRef,
    onAutoEditTitleComplete, onAutoEditCardComplete, onBoardFilterChange,
    statusViewWaitingMergeRepeats, onStatusViewWaitingMergeRepeatsChange,
    onSetChildDisplay, onManageBoard, onCloseBoardManagement, onBoardDragStart, onAddCard, onAddDirectory, onBatchAddCards, onEditCard,
    onUpdateCard, onCycleStatus, onRenameBoard, onSetBoardStatus,
    onSetBoardExecutionMode, onSetBoardProject, onSetBoardHeight,
    onBoardDragEnter, onBoardDrop, onBoardDragEnd, onToggleCollapse,
    onStartFocus, onAddBoard
  } = props
  const localExecutionCards = useMemo(() => isTagViewActive || isStatusViewActive || isNotesViewActive
    ? [] : visibleBoards.flatMap((board) => board.cards), [visibleBoards, isTagViewActive, isStatusViewActive, isNotesViewActive])
  const localExecution = usePagedCardExecutionFacts(localExecutionCards, state, props.now)
  const [boardStatistics, setBoardStatistics] = useState<Record<string, import('../../../../shared/types').BoardStatistics>>({})
  const [boardStatisticsVersion, setBoardStatisticsVersion] = useState(0)
  const materializeTarget = (event: React.SyntheticEvent<HTMLElement>): void => {
    if (!props.onMaterializeCard) return
    const cardId = (event.target as Element).closest<HTMLElement>('[data-page-focus-type="card"][data-page-focus-id]')?.dataset.pageFocusId
    if (cardId) props.onMaterializeCard(cardId)
  }
  const persistedBoardIds = useMemo(() => new Set(state.boards.map((board) => board.id)), [state.boards])
  const boardStatisticsKey = visibleBoards.filter((board) => persistedBoardIds.has(board.id)).map((board) => board.id).join('|')
  useEffect(() => {
    const refreshStatistics = (event: Event): void => {
      const visibleIds = new Set(boardStatisticsKey ? boardStatisticsKey.split('|') : [])
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      if (changes.some((change) => change.entityType === 'board' && visibleIds.has(change.entityId)
        || change.entityType === 'card' && affectsAggregates(change) && (!change.boardId || visibleIds.has(change.boardId))
        || change.entityType === 'focus_record')) setBoardStatisticsVersion((version) => version + 1)
    }
    window.addEventListener('yishankanban:entities-changed', refreshStatistics)
    return () => window.removeEventListener('yishankanban:entities-changed', refreshStatistics)
  }, [boardStatisticsKey])
  useEffect(() => {
    const boardIds = boardStatisticsKey ? boardStatisticsKey.split('|') : []
    if (!boardIds.length) { setBoardStatistics({}); return }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void workspaceRepository.loadBoardStatistics(boardIds)
        .then((statistics) => { if (!cancelled) setBoardStatistics(statistics) })
        .catch((error) => console.error('加载看板统计失败', error))
    }, 60)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [boardStatisticsKey, boardStatisticsVersion])
  // 与 App 命名保持一致的别名处理器：若调用方以 App 风格命名传入，直接作为内部实现使用；
  // 否则沿用 onDragStart/onCardDragEnter。逻辑不变，仅透传。
  const onDragStart = props.onDragStart ?? props.onStartCardDrag ?? ((): void => { })
  const onCardDragEnter = props.onCardDragEnter ?? props.onPreviewCardPosition ?? ((): void => { })
  const onDropCard = props.onDropCard
  const onTagViewDropCard = props.onTagViewDropCard ?? ((): void => { })
  const containerHeight = useBoardViewportHeight(boardsViewportRef)
  // Kanban shells are lightweight and are loaded together when entering a
  // project. Mount all of them immediately; card rows inside each kanban keep
  // their independent bounded pagination.
  const renderedBoards = visibleBoards
  const virtualPaginationBoardId = (isStatusViewActive || isTagViewActive) && renderedBoards.length
    ? renderedBoards.reduce((selected, board) => board.cards.length > selected.cards.length ? board : selected).id
    : null
  const statusPaginationBoardId = isStatusViewActive ? virtualPaginationBoardId : null
  const statusHasMoreCards = Boolean(statusPaginationBoardId
    && props.hasMoreCardsByBoardId.has(statusPaginationBoardId))

  useEffect(() => {
    // Virtual kanbans share one database cursor. Letting every empty status/tag
    // column request that cursor made the page advance repeatedly in the
    // background and caused periodic re-layouts. Their bounded page is extended
    // only by the single list sentinel configured below.
    if (isTagViewActive || isStatusViewActive) return
    const board = renderedBoards.find((candidate) => !candidate.cards.length
      && props.hasMoreCardsByBoardId.has(candidate.id))
    if (!board) return
    let cancelled = false
    let idleHandle: number | null = null
    const loadWhenIdle = (): void => {
      if (cancelled) return
      const scheduling = navigator as Navigator & { scheduling?: { isInputPending?: () => boolean } }
      if (scheduling.scheduling?.isInputPending?.()) {
        idleHandle = window.requestIdleCallback(loadWhenIdle, { timeout: 180 })
        return
      }
      // Load one visible kanban at a time. Four simultaneous hierarchy pages
      // previously caused a burst of SQLite work, IPC cloning and React merges.
      props.onLoadMoreCards(board.id)
    }
    idleHandle = window.requestIdleCallback(loadWhenIdle, { timeout: 180 })
    return () => {
      cancelled = true
      if (idleHandle !== null) window.cancelIdleCallback(idleHandle)
    }
  }, [isStatusViewActive, isTagViewActive, props.hasMoreCardsByBoardId, props.onLoadMoreCards, renderedBoards])

  return <div className={`boards-stage page-content-region page-content-padded board-width-${state.displaySettings.boardWidth}${isStatusViewActive ? ' status-view-stage' : ''}`}
    style={boardLayoutStyle({ displaySettings: state.displaySettings, fixedBoardWidthPixels, fixedBoardColumns, tunedBoardWidthPixels, tunedBoardGapPixels })}>
    <div className="boards-viewport" ref={boardsViewportRef}>
      <section className={`boards-row${isStatusViewActive ? ' status-view-row' : ''}`} onPointerDownCapture={materializeTarget} onFocusCapture={materializeTarget}
        onScrollCapture={(event) => {
          if (!statusHasMoreCards || !statusPaginationBoardId) return
          const list = event.target as HTMLElement
          if (!list.classList?.contains('cards-list')
            || list.scrollHeight - list.scrollTop - list.clientHeight > 160) return
          // Status columns share one stable SQLite cursor. Reaching the end of
          // any column must advance that cursor; tying it only to the currently
          // largest column made other columns appear permanently incomplete.
          props.onLoadMoreCards(statusPaginationBoardId)
        }}>
        {renderedBoards.map((board) => <BoardColumn
          onHideProjectInbox={isProjectInboxBoardId(board.id) && state.tagViewSettings[board.projectId]?.projectInboxVisible !== false
            ? () => props.onHideProjectInbox(board.projectId) : undefined}
          key={board.id} board={board} tags={activeTags} collapsed={collapsed} focus={state.focus} dragCardId={dragCardId}
          statistics={boardStatistics[board.id]}
          ensureCardId={ensureCardId}
          contextBoards={state.boards} contextProjects={state.projects}
          contextCardsById={workspaceCardsById} contextBoardsById={workspaceBoardsById} contextProjectsById={workspaceProjectsById}
          startBlockers={isTagViewActive || isStatusViewActive || isNotesViewActive ? startBlockersById : localExecution.blockers}
          executionChecks={localExecution.checks}
          virtual={isTagViewActive || isStatusViewActive}
          showTypeBadges={isTagViewActive || isStatusViewActive || isNotesViewActive}
          dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
          dragBoardId={dragBoardId} dragBoardTargetId={dragBoardTargetId}
          heightMode={state.displaySettings.boardHeight}
          containerHeight={containerHeight}
          autoEditTitle={inlineEditingBoardId === board.id} onAutoEditTitleComplete={onAutoEditTitleComplete}
          onFilterChange={(filter) => onBoardFilterChange(board.id, filter)}
          mergeRepeats={false}
          waitingMergeRepeats={statusViewWaitingMergeRepeats}
          onWaitingMergeRepeatsChange={isStatusViewActive && board.id.endsWith(':waiting')
            ? onStatusViewWaitingMergeRepeatsChange
            : undefined}
          autoEditCardId={inlineEditingCardId} autoEditCardField={inlineEditingCardField} onAutoEditComplete={onAutoEditCardComplete}
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          showNoteTaskGroups={!isTagViewActive && !isStatusViewActive && !isNotesViewActive}
          noteTaskGroupsVersion={state.incrementalPersistenceVersion}
          onAddCard={onAddCard}
          onAddDirectory={onAddDirectory}
          onAddVirtualCard={props.onAddVirtualCard}
          onBatchAddCards={onBatchAddCards}
          onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onCycleStatus={onCycleStatus}
          assignmentProjects={isProjectInboxBoardId(board.id)
            ? activeProjects.filter((project) => project.id === board.projectId) : undefined}
          assignmentBoards={isProjectInboxBoardId(board.id)
            ? state.boards.filter((candidate) => candidate.projectId === board.projectId
              && candidate.status === 'active' && !isProjectInboxBoardId(candidate.id)) : undefined}
          assignmentMode={isProjectInboxBoardId(board.id) ? 'board' : undefined}
          onAssignCard={isProjectInboxBoardId(board.id)
            ? (card, targetBoardId) => onDropCard(card.id, targetBoardId) : undefined}
          onRename={(title) => onRenameBoard(board.id, title)} onSetStatus={(status) => onSetBoardStatus(board.id, status)}
          onSetExecutionMode={(executionMode) => onSetBoardExecutionMode(board.id, executionMode)}
          manageOpen={filterBoardId === board.id} projects={activeProjects}
          onManage={() => onManageBoard(board.id)}
          onCloseManage={onCloseBoardManagement}
          onSetProject={(projectId) => onSetBoardProject(board.id, projectId)}
          onSetHeight={(height) => onSetBoardHeight(board.id, height)}
          onBoardDragStart={(boardId) => {
            dragBoardIdRef.current = boardId
            dragBoardTargetIdRef.current = null
            onBoardDragStart(boardId as string)
          }}
          onBoardDragEnter={onBoardDragEnter} onBoardDrop={onBoardDrop} onBoardDragEnd={onBoardDragEnd}
          onToggleCollapse={onToggleCollapse} onDragStart={onDragStart} onCardDragEnter={onCardDragEnter}
          onLoadMoreChildren={props.onLoadMoreChildren}
          onDropCard={isTagViewActive ? (cardId, boardId) => onTagViewDropCard(cardId, boardId) : onDropCard} onStartFocus={onStartFocus}
          hasMoreCards={props.hasMoreCardsByBoardId.has(board.id)
            && (!(isStatusViewActive || isTagViewActive) || board.id === virtualPaginationBoardId)}
          pageLoadResetKey={isStatusViewActive
            ? props.statusPageResetKey
            : isTagViewActive
              ? props.tagPageResetKey
            : boardPageLoadResetKey(board.filter, board.executionMode)}
          onLoadMoreCards={props.onLoadMoreCards}
          totalCardCount={props.cardCountsByBoardId[board.id]}
        />)}
        {!isTagViewActive && !isStatusViewActive && !isNotesViewActive
          && <button className="add-board" onClick={onAddBoard}>{localize("＋ 添加看板", "+ Add kanban")}</button>}
      </section>
    </div>
    {hasMoreBoardsRight && <button className="boards-overflow-button right" title={localize("显示右侧更多看板", "Show more boards to the right")} aria-label={localize("显示右侧更多看板", "Show more boards to the right")}
      onClick={() => {
        const viewport = boardsViewportRef.current
        if (!viewport) return
        const boardStep = fixedBoardWidthPixels ?? (fixedBoardColumns ? viewport.clientWidth / fixedBoardColumns : 276)
        viewport.scrollBy({ left: Math.max(boardStep, viewport.clientWidth * .72), behavior: 'smooth' })
      }}><OverflowIcon direction="right" /></button>}
    {hasMoreBoardsBelow && <button className="boards-overflow-button down" title={localize("显示下方更多看板", "Show more boards below")} aria-label={localize("显示下方更多看板", "Show more boards below")}
      onClick={() => boardsViewportRef.current?.scrollBy({ top: Math.max(180, boardsViewportRef.current.clientHeight * .72), behavior: 'smooth' })}><OverflowIcon direction="down" /></button>}
  </div>
}

export const BoardsView = memo(BoardsViewComponent)
export default BoardsView
