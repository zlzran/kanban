import { localize } from '../../contexts/LanguageContext'
import { memo, useEffect, useMemo, useRef, type RefObject } from 'react'
import BoardColumn from './ScopedBoardColumn'
import { OverflowIcon } from '../../components/icons/AppIcons'
import type { BoardStatistics, Tag } from '../../../../shared/types'
import { isProjectInboxBoardId } from '../../../../shared/constants'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'
import { boardPageLoadResetKey } from '../../../../shared/utils/cardPageQuery'
import { boardLayoutStyle, useBoardViewportHeight } from './boardLayout'

export interface BoardsViewProps {
  boardStatistics: Record<string, BoardStatistics> | null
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
  childDisplaySelections: Record<string, ChildDisplay>
  filterBoardId: string | null
  isTagViewActive: boolean
  isStatusViewActive: boolean
  isNotesViewActive: boolean
  ensureBoardId?: string | null
  ensureCardId?: string | null
  fixedBoardWidthPixels: number | null
  fixedBoardColumns: number | null
  tunedBoardWidthPixels?: number | null
  tunedBoardGapPixels?: number | null
  boardsViewportRef: RefObject<HTMLDivElement | null>
  dragBoardIdRef: RefObject<string | null>
  dragBoardTargetIdRef: RefObject<string | null>
  onAutoEditTitleComplete: () => void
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
  onRenameBoard: (boardId: string, title: string) => void | Partial<Board> | Promise<boolean>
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
    dragBoardId, dragBoardTargetId, inlineEditingBoardId,
    childDisplaySelections,
    filterBoardId, isTagViewActive, isStatusViewActive, isNotesViewActive, ensureCardId,
    fixedBoardWidthPixels, fixedBoardColumns, tunedBoardWidthPixels, tunedBoardGapPixels, boardsViewportRef,
    dragBoardIdRef, dragBoardTargetIdRef,
    onAutoEditTitleComplete, onBoardFilterChange,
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
  const taskBlockers = useMemo(() => {
    // App resolves each child page before publishing its rows. Use those
    // facts for the first render while the local execution cache catches up.
    // Revalidation must keep the local cache's previous classification.
    const result = { ...localExecution.blockers }
    for (const card of localExecutionCards) {
      const check = localExecution.checks[card.id]
      if (!card.parentId || !check || check.classified) continue
      const blockers = startBlockersById[card.id]
      if (blockers?.length) result[card.id] = blockers
    }
    return result
  }, [localExecution, localExecutionCards, startBlockersById])
  const materializeTarget = (event: React.SyntheticEvent<HTMLElement>): void => {
    if (!props.onMaterializeCard) return
    const cardId = (event.target as Element).closest<HTMLElement>('[data-page-focus-type="card"][data-page-focus-id]')?.dataset.pageFocusId
    if (cardId) props.onMaterializeCard(cardId)
  }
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
  // Share destination arrays across renders. A new array on each render
  // invalidates every inbox row, even when only the editor changed.
  const inboxDestinations = useMemo(() => {
    const result = new Map<string, { projects: typeof activeProjects; boards: Board[] }>()
    for (const board of visibleBoards) {
      if (!isProjectInboxBoardId(board.id)) continue
      result.set(board.id, {
        projects: activeProjects.filter(project => project.id === board.projectId),
        boards: state.boards.filter(candidate => candidate.projectId === board.projectId
          && candidate.status === 'active' && !isProjectInboxBoardId(candidate.id))
      })
    }
    return result
  }, [visibleBoards, activeProjects, state.boards])
  const virtualPaginationBoardId = (isStatusViewActive || isTagViewActive) && renderedBoards.length
    ? renderedBoards.reduce((selected, board) => board.cards.length > selected.cards.length ? board : selected).id
    : null
  const virtualHasMoreCards = Boolean(virtualPaginationBoardId
    && props.hasMoreCardsByBoardId.has(virtualPaginationBoardId))

  // CardList observes each page boundary, including the first deferred page.
  // A second idle loader here would fetch every offscreen kanban.
  return <div className={`boards-stage page-content-region page-content-padded board-width-${state.displaySettings.boardWidth}${isStatusViewActive ? ' status-view-stage' : ''}`}
    style={boardLayoutStyle({ displaySettings: state.displaySettings, fixedBoardWidthPixels, fixedBoardColumns, tunedBoardWidthPixels, tunedBoardGapPixels })}>
    <div className="boards-viewport" ref={boardsViewportRef}>
      <section className={`boards-row${isStatusViewActive ? ' status-view-row' : ''}`} onPointerDownCapture={materializeTarget} onFocusCapture={materializeTarget}
        onScrollCapture={(event) => {
          if (!virtualHasMoreCards || !virtualPaginationBoardId) return
          const list = event.target as HTMLElement
          if (!list.classList?.contains('cards-list')
            || list.scrollHeight - list.scrollTop - list.clientHeight > 160) return
          // All columns in either virtual view share one project cursor.
          props.onLoadMoreCards(virtualPaginationBoardId)
        }}>
        {isTagViewActive && !renderedBoards.length && <p className="tag-view-unavailable" role="status">
          {localize('标签类别已失效，请在视图管理中编辑此视图，重新选择包含子标签的类别。', 'A tag category is unavailable. Edit this view in Manage views and choose a category with child tags.')}
        </p>}
        {renderedBoards.map((board) => <BoardColumn
          onHideProjectInbox={isProjectInboxBoardId(board.id) && state.tagViewSettings[board.projectId]?.projectInboxVisible !== false
            ? () => props.onHideProjectInbox(board.projectId) : undefined}
          key={board.id} board={board} tags={activeTags} collapsed={collapsed} focus={state.focus} dragCardId={dragCardId}
          statistics={props.boardStatistics?.[board.id]}
          ensureCardId={ensureCardId}
          contextCardsById={workspaceCardsById} contextBoardsById={workspaceBoardsById} contextProjectsById={workspaceProjectsById}
          startBlockers={isTagViewActive || isStatusViewActive || isNotesViewActive ? startBlockersById : taskBlockers}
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
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          showNoteTaskGroups={!isTagViewActive && !isStatusViewActive && !isNotesViewActive}
          onAddCard={onAddCard}
          onAddDirectory={onAddDirectory}
          onAddVirtualCard={props.onAddVirtualCard}
          onBatchAddCards={onBatchAddCards}
          onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onCycleStatus={onCycleStatus}
          assignmentProjects={inboxDestinations.get(board.id)?.projects}
          assignmentBoards={inboxDestinations.get(board.id)?.boards}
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
          manualPageAvailable={virtualHasMoreCards && board.id !== virtualPaginationBoardId
            && props.cardCountsByBoardId[board.id] > board.cards.length}
          totalCardCount={props.cardCountsByBoardId[board.id]}
        />)}
        {!isTagViewActive && !isStatusViewActive && !isNotesViewActive
          && <button className="add-board" onClick={onAddBoard}>{localize("＋ 添加看板", "+ Add kanban")}</button>}
      </section>
    </div>
    <BoardOverflowControls boardsViewportRef={boardsViewportRef} layoutKey={renderedBoards.map(board => board.id).join('|')}
      fixedBoardWidthPixels={fixedBoardWidthPixels} fixedBoardColumns={fixedBoardColumns} />
  </div>
}

// Keep scroll-edge updates local. Cache geometry until the layout changes so
// scrolling only reads the two offsets, even in projects with many kanbans.
function BoardOverflowControls({ boardsViewportRef, layoutKey, fixedBoardWidthPixels, fixedBoardColumns }:
  Pick<BoardsViewProps, 'boardsViewportRef' | 'fixedBoardWidthPixels' | 'fixedBoardColumns'> & { layoutKey: string }): React.JSX.Element {
  const rightButton = useRef<HTMLButtonElement>(null)
  const downButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const viewport = boardsViewportRef.current
    const row = viewport?.querySelector<HTMLElement>('.boards-row')
    if (!viewport || !row) return
    const columns = Array.from(row.querySelectorAll<HTMLElement>(':scope > .board-column'))
    let right = 0, bottom = 0, previous = -1
    const update = (): void => {
      const next = (viewport.scrollLeft < right - 2 ? 1 : 0) | (viewport.scrollTop < bottom - 2 ? 2 : 0)
      if (previous === next) return
      previous = next
      if (rightButton.current) rightButton.current.hidden = !(next & 1)
      if (downButton.current) downButton.current.hidden = !(next & 2)
    }
    const measure = (): void => {
      const bounds = viewport.getBoundingClientRect()
      const left = viewport.scrollLeft, top = viewport.scrollTop
      right = 0
      bottom = 0
      for (const column of columns) {
        const rect = column.getBoundingClientRect()
        right = Math.max(right, rect.right - bounds.right + left)
        bottom = Math.max(bottom, rect.bottom - bounds.bottom + top)
      }
      update()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(row)
    columns.forEach(column => observer.observe(column))
    viewport.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', update)
    }
  }, [boardsViewportRef, layoutKey, fixedBoardWidthPixels, fixedBoardColumns])
  return <>
    <button ref={rightButton} hidden className="boards-overflow-button right" title={localize("显示右侧更多看板", "Show more kanbans to the right")} aria-label={localize("显示右侧更多看板", "Show more kanbans to the right")}
      onClick={() => {
        const viewport = boardsViewportRef.current
        if (!viewport) return
        const boardStep = fixedBoardWidthPixels ?? (fixedBoardColumns ? viewport.clientWidth / fixedBoardColumns : 276)
        viewport.scrollBy({ left: Math.max(boardStep, viewport.clientWidth * .72), behavior: 'smooth' })
      }}><OverflowIcon direction="right" /></button>
    <button ref={downButton} hidden className="boards-overflow-button down" title={localize("显示下方更多看板", "Show more kanbans below")} aria-label={localize("显示下方更多看板", "Show more kanbans below")}
      onClick={() => boardsViewportRef.current?.scrollBy({ top: Math.max(180, boardsViewportRef.current.clientHeight * .72), behavior: 'smooth' })}><OverflowIcon direction="down" /></button>
  </>
}

export const BoardsView = memo(BoardsViewComponent)
export default BoardsView
