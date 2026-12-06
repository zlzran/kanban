import type { BoardCard } from '../../../shared/types'

/** Replaces only rows already owned by a bounded query. The query remains the
 * authority for membership, totals, ordering, and cursors. */
export function overlayCommittedCards(current: BoardCard[], committed: BoardCard[]): BoardCard[] {
  if (!current.length || !committed.length) return current
  const incoming = new Map(committed.map((card) => [card.id, card]))
  let changed = false
  const next = current.map((card) => {
    const latest = incoming.get(card.id)
    if (!latest || (latest.recordVersion || 0) < (card.recordVersion || 0)) return card
    if (latest === card) return card
    changed = true
    return latest
  })
  return changed ? next : current
}
