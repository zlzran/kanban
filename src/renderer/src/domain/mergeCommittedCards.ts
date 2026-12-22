import type { Board, BoardCard } from '../../../shared/types'

/** Apply one committed batch to the latest resident pages. The caller supplies
 * the pre-move owners so a single edit doesn't inspect unrelated kanbans. */
export function mergeCommittedCards(
  boards: Board[], incoming: BoardCard[], deletedIds: string[],
  owner: (id: string) => string | undefined, remote = false
): Board[] {
  const affected = new Set<string>()
  const deleted = new Set(deletedIds)
  for (const id of deleted) {
    const source = owner(id)
    if (source) affected.add(source)
  }
  const changes = new Map<string, BoardCard>()
  for (const card of incoming) {
    if (deleted.has(card.id)) continue
    const source = owner(card.id)
    if (source) affected.add(source)
    affected.add(card.boardId)
    changes.set(card.id, card)
  }
  if (!affected.size) return boards
  const resident = new Map<string, BoardCard>()
  for (const board of boards) {
    if (!affected.has(board.id)) continue
    for (const card of board.cards) resident.set(card.id, card)
  }
  const additions = new Map<string, BoardCard[]>()
  for (const [id, card] of changes) {
    const previous = resident.get(id)
    if (previous && (previous.recordVersion ?? 0) > (card.recordVersion ?? 0)) {
      changes.delete(id)
      continue
    }
    if (previous?.boardId === card.boardId) continue
    if (remote && !previous && (!card.generatedByRuleId ||
      resident.get(card.generatedByRuleId)?.boardId !== card.boardId)) continue
    const list = additions.get(card.boardId) ?? []
    list.push(card)
    additions.set(card.boardId, list)
  }
  let changed = false
  const result = boards.map(board => {
    if (!affected.has(board.id)) return board
    const append = additions.get(board.id)
    if (!append && !board.cards.some(card => changes.has(card.id) || deleted.has(card.id))) return board
    const cards: BoardCard[] = []
    for (const card of board.cards) {
      if (deleted.has(card.id)) continue
      const next = changes.get(card.id)
      if (!next) cards.push(card)
      else if (next.boardId === board.id) cards.push({ ...card, ...next })
    }
    if (append) for (const card of append) cards.push(card)
    changed = true
    return { ...board, cards }
  })
  return changed ? result : boards
}
