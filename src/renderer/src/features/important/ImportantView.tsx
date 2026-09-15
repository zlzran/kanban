import { localize } from '../../contexts/LanguageContext'
import { CardList, TagProjectFilter } from '../boards/BoardComponents'
import BoardStatusFilterAction from '../boards/BoardStatusFilterAction'
import type { Tag } from '../../../../shared/types'
import MergeRepeatsButton from '../filters/MergeRepeatsButton'

export interface ImportantViewProps {
  state: BoardState
  displayedFlaggedCards: BoardCard[]
  importantBoard: Board
  allCards: BoardCard[]
  startBlockersById: Record<string, string[]>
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
  onUpdateCard: (cardId: string, patch: Partial<BoardCard>) => void
  onLocateCard: (cardId: string) => void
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
    displayedFlaggedCards, importantBoard, allCards, startBlockersById,
    activeProjects, activeTags, state, collapsed, dragCardId, dragCardTargetId,
    dragCardTargetBoardId, inlineEditingCardId, inlineEditingCardField,
    childDisplaySelections, importantProjectIds, importantFilter,
    onImportantFilterChange, onImportantProjectIdsChange, mergeRepeats, onMergeRepeatsChange,
    onAutoEditCardComplete, onSetChildDisplay,
    onAddCard, onEditCard, onUpdateCard, onLocateCard, onCycleStatus, onToggleCollapse,
    onDropCard, onStartFocus
  } = props
  const onDragStart = props.onDragStart ?? props.onStartCardDrag ?? ((): void => { })
  const onCardDragEnter = props.onCardDragEnter ?? props.onPreviewCardPosition ?? ((): void => { })

  return <>
    <header className="topbar page-top-region">
      <div className="topbar-title"><h1>{localize("重要", "Important")}</h1><span>{displayedFlaggedCards.length}</span></div>
    </header>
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
        <CardList board={importantBoard} tags={activeTags} aggregate flat showTypeBadges mergeRepeats={mergeRepeats} contextCards={allCards} contextBoards={state.boards} contextProjects={state.projects} startBlockers={startBlockersById}
          collapsed={collapsed} focus={state.focus} dragCardId={dragCardId}
          dragCardTargetId={dragCardTargetId} dragCardTargetBoardId={dragCardTargetBoardId}
          autoEditCardId={inlineEditingCardId} autoEditCardField={inlineEditingCardField} onAutoEditComplete={onAutoEditCardComplete}
          childDisplaySelections={childDisplaySelections} onSetChildDisplay={onSetChildDisplay}
          onAddCard={onAddCard} onEditCard={onEditCard}
          onUpdateCard={onUpdateCard} onLocateCard={onLocateCard} onCycleStatus={onCycleStatus} onToggleCollapse={onToggleCollapse}
          onDragStart={onDragStart} onCardDragEnter={onCardDragEnter} onDropCard={onDropCard} onStartFocus={onStartFocus} />
      </section>
    </div>
  </>
}

export default ImportantView
