import type { BoardCard } from '../types/card'

/**
 * A note edit may delete only the ordinary task that was generated for the
 * exact task-list block being removed.  A descriptive/manual binding, stale
 * block metadata, or a corrupt self-reference must never become authority to
 * delete another card (especially the owning note itself).
 */
export function isNoteGeneratedTaskOwnedByBlock(
  card: Pick<BoardCard, 'id' | 'kind' | 'cardType' | 'sourceNoteId' | 'sourceNoteBlockId' | 'sourceNoteMissing'>,
  noteId: string,
  blockId: string,
  taskId: string
): boolean {
  return card.id === taskId
    && card.id !== noteId
    && card.kind === 'task'
    && card.cardType !== 'note'
    && card.sourceNoteId === noteId
    && card.sourceNoteBlockId === blockId
    && card.sourceNoteMissing !== true
}
