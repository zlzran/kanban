import { localize } from '../../contexts/LanguageContext'
import { useLayoutEffect, useState, type RefObject } from 'react'
import { BoardColumn } from './BoardComponents'
import { OverflowIcon } from '../../components/icons/AppIcons'
import type { Tag } from '../../../../shared/types'

export interface BoardsViewProps {
  visibleBoards: Board[]
  activeProjects: Project[]
  activeTags: Tag[]
  state: BoardState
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
  hasMoreBoardsRight: boolean
  hasMoreBoardsBelow: boolean
  fixedBoardWidthPixels: number | null
  fixedBoardColumns: number | null
  boardsViewportRef: RefObject<HTMLDivElement | null>
  dragBoardIdRef: RefObject<string | null>
  dragBoardTargetIdRef: RefObject<string | null>
  onAutoEditTitleComplete: () => void
  onAutoEditCardComplete: () => void
  onBoardFilterChange: (boardId: string, filter: BoardFilter) => void
  tagViewMergeRepeats: boolean
  statusViewWaitingMergeRepeats: boolean
  onStatusViewWaitingMergeRepeatsChange: (value: boolean) => void
  onSetChildDisplay: (cardId: string, value: ChildDisplay) => void
  onManageBoard: (boardId: string) => void
  onBoardDragStart: (boardId: string) => void
  onAddCard: (boardId: string, parentId?: string | null) => void
  onEditCard: (card: BoardCard, anchor: DOMRect) => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>) => void
  onLocateCard?: (cardId: string) => void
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
  onDragStart?: (cardId: string | null) => void
  onCardDragEnter?: (boardId: string, beforeId?: string | null) => void
  onDropCard: (cardId: string, boardId: string, beforeId?: string | null) => void
  onTagViewDropCard: (cardId: string, targetBoardId: string) => void
  onStartFocus: (cardId: string) => void
  onStartBoardFocus: (boardId: string) => void
  onAddBoard: () => void
  // App 风格命名的同处理器别名，用于与 App.tsx 中透传的 ops 名称对齐，行为不变。
  onStartCardDrag?: (cardId: string | null) => void
  onPreviewCardPosition?: (boardId: string, beforeId?: string | null) => void
}

export function BoardsView(props: BoardsViewProps): React.JSX.Element {
  const {
    visibleBoards, activeProjects, activeTags, state, startBlockersById,
    collapsed, dragCardId, dragCardTargetId, dragCardTargetBoardId,
    dragBoardId, dragBoardTargetId, inlineEditingBoardId, inlineEditingCardId,
    inlineEditingCardField, childDisplaySelections,
    filterBoardId, isTagViewActive, isStatusViewActive, hasMoreBoardsRight, hasMoreBoardsBelow,
    fixedBoardWidthPixels, fixedBoardColumns, boardsViewportRef,
    dragBoardIdRef, dragBoardTargetIdRef,
    onAutoEditTitleComplete, onAutoEditCardComplete, onBoardFilterChange,
    tagViewMergeRepeats, statusViewWaitingMergeRepeats, onStatusViewWaitingMergeRepeatsChange,
    onSetChildDisplay, onManageBoard, onBoardDragStart, onAddCard, onEditCard,
    onUpdateCard, onLocateCard, onCycleStatus, onRenameBoard, onSetBoardStatus,
    onSetBoardExecutionMode, onSetBoardProject, onSetBoardHeight,
    onBoardDragEnter, onBoardDrop, onBoardDragEnd, onToggleCollapse,
    onStartFocus, onStartBoardFocus, onAddBoard
  } = props
  // 与 App 命名保持一致的别名处理器：若调用方以 App 风格命名传入，直接作为内部实现使用；
  // 否则沿用 onDragStart/onCardDragEnter。逻辑不变，仅透传。
  const onDragStart = props.onDragStart ?? props.onStartCardDrag ?? ((): void => { })
  const onCardDragEnter = props.onCardDragEnter ?? props.onPreviewCardPosition ?? ((): void => { })
  const onDropCard = props.onDropCard
  const onTagViewDropCard = props.onTagViewDropCard ?? ((): void => { })
  const [containerHeight, setContainerHeight] = useState(0)

  useLayoutEffect(() => {
    const viewport = boardsViewportRef.current
    if (!viewport) return
    const updateHeight = (): void => setContainerHeight(viewport.clientHeight)
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [boardsViewportRef])

  const boardWidthValue = state.displaySettings.boardWidth === 'auto' && fixedBoardColumns
    ? `calc((100% - ${(fixedBoardColumns - 1) * 10}px) / ${fixedBoardColumns})`
    : `${fixedBoardWidthPixels ?? 276}px`
  const boardRowWidth = state.displaySettings.boardWidth === 'auto' || state.displaySettings.boardColumns === 'auto' ? '100%'
    : `${state.displaySettings.boardColumns * (fixedBoardWidthPixels ?? 276) + (state.displaySettings.boardColumns - 1) * 10}px`

  return <div className="boards-stage page-content-region page-content-padded" style={{
    '--board-width': boardWidthValue, '--board-row-width': boardRowWidth
  } as React.CSSProperties}>
    <div className="boards-viewport" ref={boardsViewportRef}>
      <section className="boards-row">
        {visibleBoards.map((board) => <BoardColumn
          key={board.id} board={board} tags={activeTags} collapsed={collapsed} focus={state.focus} dragCardId={dragCardId}
          startBlockers={startBlockersById}
          virtual={isTagViewActive || isStatusViewActive}
          showTypeBadges={isTagViewActive || isStatusViewActive}
          dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
          dragBoardId={dragBoardId} dragBoardTargetId={dragBoardTargetId}
          heightMode={state.displaySettings.boardHeight}
          containerHeight={containerHeight}
          autoEditTitle={inlineEditingBoardId === board.id} onAutoEditTitleComplete={onAutoEditTitleComplete}
          onFilterChange={(filter) => onBoardFilterChange(board.id, filter)}
          mergeRepeats={isTagViewActive && tagViewMergeRepeats}
          waitingMergeRepeats={statusViewWaitingMergeRepeats}
          onWaitingMergeRepeatsChange={isStatusViewActive && board.id.endsWith(':waiting')
            ? onStatusViewWaitingMergeRepeatsChange
            : undefined}
          autoEditCardId={inlineEditingCardId} autoEditCardField={inlineEditingCardField} onAutoEditComplete={onAutoEditCardComplete}
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          onAddCard={onAddCard}
          onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onLocateCard={onLocateCard} onCycleStatus={onCycleStatus}
          onRename={(title) => onRenameBoard(board.id, title)} onSetStatus={(status) => onSetBoardStatus(board.id, status)}
          onSetExecutionMode={(executionMode) => onSetBoardExecutionMode(board.id, executionMode)}
          manageOpen={filterBoardId === board.id} projects={activeProjects}
          onManage={() => onManageBoard(board.id)}
          onSetProject={(projectId) => onSetBoardProject(board.id, projectId)}
          onSetHeight={(height) => onSetBoardHeight(board.id, height)}
          onBoardDragStart={(boardId) => {
            dragBoardIdRef.current = boardId
            dragBoardTargetIdRef.current = null
            onBoardDragStart(boardId as string)
          }}
          onBoardDragEnter={onBoardDragEnter} onBoardDrop={onBoardDrop} onBoardDragEnd={onBoardDragEnd}
          onToggleCollapse={onToggleCollapse} onDragStart={onDragStart} onCardDragEnter={onCardDragEnter}
          onDropCard={isTagViewActive ? (cardId, boardId, beforeId) => onTagViewDropCard(cardId, beforeId ?? boardId) : onDropCard} onStartFocus={onStartFocus}
          onStartBoardFocus={onStartBoardFocus}
        />)}
        {!isTagViewActive && !isStatusViewActive && <button className="add-board" onClick={onAddBoard}>{localize("＋ 添加看板", "+ Add board")}</button>}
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

export default BoardsView
