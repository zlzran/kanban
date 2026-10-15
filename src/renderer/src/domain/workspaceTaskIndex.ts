import type { Board, BoardCard } from '../../../shared/types'
import { INBOX_BOARD_ID } from '../../../shared/constants'
import { cardTypeOf, effectiveLifecycleOf, isRuleInstanceSuppressed } from '../../../shared/utils/cardModel'

export interface WorkspaceTaskIndexOptions {
  activeProjectIds: ReadonlySet<string>
  cardsById: ReadonlyMap<string, BoardCard>
  cardIdScope?: ReadonlySet<string>
  includeSystemInbox: boolean
}

function boardIsInTaskScope(board: Board, options: WorkspaceTaskIndexOptions): boolean {
  return board.id === INBOX_BOARD_ID
    ? options.includeSystemInbox
    : board.status === 'active' && options.activeProjectIds.has(board.projectId)
}

function cardIsInTaskScope(card: BoardCard, options: WorkspaceTaskIndexOptions): boolean {
  if (options.cardIdScope && !options.cardIdScope.has(card.id)) return false
  return cardTypeOf(card) === 'task'
    && effectiveLifecycleOf(card, options.cardsById) === 'normal'
    && !isRuleInstanceSuppressed(card, options.cardsById)
}

function addBoardTasks(index: Map<string, BoardCard>, board: Board, options: WorkspaceTaskIndexOptions): void {
  if (!boardIsInTaskScope(board, options)) return
  for (const card of board.cards) {
    if (!cardIsInTaskScope(card, options)) continue
    index.set(card.id, card)
  }
}

/** Build the canonical resident active-task index from current kanban snapshots. */
export function buildWorkspaceTaskIndex(boards: readonly Board[], options: WorkspaceTaskIndexOptions): Map<string, BoardCard> {
  const index = new Map<string, BoardCard>()
  for (const board of boards) addBoardTasks(index, board, options)
  return index
}

/**
 * Replace the partitions owned by changed kanbans. Removal is completed for
 * every partition before insertion starts, making cross-kanban moves
 * independent of source/target iteration order.
 */
export function updateWorkspaceTaskIndex(
  previous: ReadonlyMap<string, BoardCard>,
  boardsById: ReadonlyMap<string, Board>,
  changedBoardIds: ReadonlySet<string>,
  options: WorkspaceTaskIndexOptions
): Map<string, BoardCard> {
  const next = new Map(previous)
  for (const [cardId, card] of next) {
    if (changedBoardIds.has(card.boardId)) next.delete(cardId)
  }
  for (const boardId of changedBoardIds) {
    const board = boardsById.get(boardId)
    if (board) addBoardTasks(next, board, options)
  }
  return next
}

