import { localize } from '../../contexts/LanguageContext'
import { CardList } from '../boards/BoardComponents'
import { InboxHeader } from '../filters/CardStatusFilters'
import { INBOX_BOARD_ID } from '../../../../shared/constants'
import type { Tag } from '../../../../shared/types'
import { usePagedCardExecutionFacts } from '../../hooks/usePagedCardExecutionFacts'

export interface InboxViewProps {
  state: BoardState
  now: number
  displayedInboxBoard: Board | null
  inboxVisibleCount: number
  activeProjects: Project[]
  activeProjectIds: Set<string>
  activeTags: Tag[]
  collapsed: Set<string>
  allCards: BoardCard[]
  startBlockersById: Record<string, string[]>
  dragCardId: string | null
  dragCardTargetId: string | null
  dragCardTargetBoardId: string | null
  inlineEditingCardId: string | null
  inlineEditingCardField: 'title' | 'content'
  childDisplaySelections: Record<string, ChildDisplay>
  onInboxSettingsChange: (inboxSettings: BoardState['inboxSettings']) => void
  onAutoEditCardComplete: () => void
  onSetChildDisplay: (cardId: string, value: ChildDisplay) => void
  onAssignCard: (card: BoardCard, targetBoardId: string) => void
  onAddCard: (boardId: string, parentId?: string | null) => void
  onEditCard: (card: BoardCard, anchor: DOMRect) => void
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => void
  onCycleStatus: (card: BoardCard) => void
  onToggleCollapse: (cardId: string) => void
  onDragStart?: (cardId: string | null) => void
  onCardDragEnter?: (boardId: string, beforeId?: string | null) => void
  onDropCard: (cardId: string, boardId: string, beforeId?: string | null) => void
  onStartFocus: (cardId: string) => void
  addInboxCard: () => void
  hasMoreCards: boolean
  onLoadMoreCards: (boardId: string) => void
  // App 风格命名兼容别名
  onStartCardDrag?: (cardId: string | null) => void
  onPreviewCardPosition?: (boardId: string, beforeId?: string | null) => void
}

export function InboxView(props: InboxViewProps): React.JSX.Element {
  const {
    state, displayedInboxBoard, inboxVisibleCount, activeProjects, activeProjectIds,
    activeTags, collapsed, allCards, dragCardId, dragCardTargetId,
    dragCardTargetBoardId, inlineEditingCardId, inlineEditingCardField,
    childDisplaySelections, onInboxSettingsChange, onAutoEditCardComplete,
    onSetChildDisplay, onAssignCard, onAddCard, onEditCard, onUpdateCard,
    onCycleStatus, onToggleCollapse, onDropCard, onStartFocus, addInboxCard, hasMoreCards, onLoadMoreCards
  } = props
  const execution = usePagedCardExecutionFacts(displayedInboxBoard?.cards || [], state, props.now)
  const onDragStart = props.onDragStart ?? props.onStartCardDrag ?? ((): void => { })
  const onCardDragEnter = props.onCardDragEnter ?? props.onPreviewCardPosition ?? ((): void => { })

  return <>
    <InboxHeader count={inboxVisibleCount} settings={state.inboxSettings} onChange={onInboxSettingsChange} />
    <div className="inbox-content-shell page-content-region page-content-padded">
      <section className="inbox-view themed-board-surface bottom-docked-surface">
        <button className="add-card inbox-add-card" onClick={addInboxCard}>{localize("＋ 添加卡片", "+ Add card")}</button>
        {displayedInboxBoard ? <CardList board={displayedInboxBoard} tags={activeTags} showTypeBadges collapsed={collapsed} focus={state.focus} dragCardId={dragCardId} startBlockers={execution.blockers} executionChecks={execution.checks}
          dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
          autoEditCardId={inlineEditingCardId} autoEditCardField={inlineEditingCardField} onAutoEditComplete={onAutoEditCardComplete}
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          assignmentProjects={activeProjects} assignmentBoards={state.boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && activeProjectIds.has(board.projectId))}
          assignmentMode="project"
          onAssignCard={onAssignCard}
          onAddCard={onAddCard} onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onCycleStatus={onCycleStatus} onToggleCollapse={onToggleCollapse}
          onDragStart={onDragStart} onCardDragEnter={onCardDragEnter} onDropCard={onDropCard} onStartFocus={onStartFocus}
          contextCards={allCards} contextBoards={state.boards} contextProjects={state.projects}
          hasMoreCards={hasMoreCards} onLoadMoreCards={onLoadMoreCards} />
          : <div className="board-empty">{localize("暂无卡片", "No cards")}</div>}
      </section>
    </div>
  </>
}

export default InboxView
