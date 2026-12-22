import type { Board, BoardCard } from '../../../shared/types'

// Membership is independent of the active project and card filters. Never
// mutate a published set: older arrays may still be used by undo or React.
const membership = new WeakMap<BoardCard[], ReadonlySet<string>>()

export function rememberMembers(cards: BoardCard[], ids: ReadonlySet<string>): void {
  membership.set(cards, ids)
}

export function reuseMembers(previous: BoardCard[], next: BoardCard[]): void {
  const known = membership.get(previous)
  if (known) membership.set(next, known)
}

export function remoteOwners(ids: readonly string[]) {
  return (boards: readonly Board[]): ReadonlyMap<string, string> => {
    const missing = new Set(ids)
    const owners = new Map<string, string>()
    for (const board of boards) {
      if (!missing.size) break
      if (!board.cards.length) continue
      let members = membership.get(board.cards)
      if (!members) {
        const collected = new Set<string>()
        for (const card of board.cards) collected.add(card.id)
        rememberMembers(board.cards, collected)
        members = collected
      }
      for (const id of members.size < missing.size ? members : missing) {
        if (members.has(id) && missing.delete(id)) owners.set(id, board.id)
      }
    }
    return owners
  }
}
