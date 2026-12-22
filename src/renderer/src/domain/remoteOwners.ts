import type { Board, BoardCard } from '../../../shared/types'

// A refresh may span many IPC pages. Keep only requested owners for its
// lifetime, and revisit a kanban only when its immutable card array changes.
export function remoteOwners(ids: readonly string[]) {
  const requested = new Set(ids)
  const owners = new Map<string, string>()
  const indexed = new Map<string, { cards: BoardCard[]; matches: string[] }>()
  return (boards: readonly Board[]): ReadonlyMap<string, string> => {
    const current = new Map(boards.map(board => [board.id, board.cards]))
    for (const [id, entry] of indexed) {
      if (current.get(id) === entry.cards) continue
      for (const cardId of entry.matches) owners.delete(cardId)
      indexed.delete(id)
    }
    for (const board of boards) {
      if (indexed.has(board.id)) continue
      const matches: string[] = []
      for (const card of board.cards) {
        if (!requested.has(card.id)) continue
        matches.push(card.id)
        owners.set(card.id, board.id)
      }
      indexed.set(board.id, { cards: board.cards, matches })
    }
    return owners
  }
}
