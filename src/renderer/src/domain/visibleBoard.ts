import type { Board, BoardCard } from '../../../shared/types'
import { homeOwner } from '../../../shared/noteHome'
import { isCardVisible } from '../../../shared/utils/cardModel'

// An immutable kanban is sufficient as a cache key only when every hierarchy
// and generation dependency is resident in that same partition.
const visible = new WeakMap<Board, Board>()
const tasks = new WeakMap<Board, Board>()

export function visibleBoard(board: Board, cards: ReadonlyMap<string, BoardCard>): Board {
  const cached = visible.get(board)
  if (cached) return cached
  const ids = new Set(board.cards.map(card => card.id))
  const closed = board.cards.every(card =>
    (!card.parentId || ids.has(card.parentId)) &&
    (!card.generatedByRuleId || ids.has(card.generatedByRuleId)) && cards.get(card.id) === card)
  const rows = board.cards.filter(card => !homeOwner(card.id) && isCardVisible(card, cards))
  const result = rows.length === board.cards.length ? board : { ...board, cards: rows }
  if (closed) visible.set(board, result)
  return result
}

export function taskBoard(board: Board): Board {
  const cached = tasks.get(board)
  if (cached) return cached
  const rows = board.cards.filter(card => card.kind !== 'note' && card.cardType !== 'note')
  const result = rows.length === board.cards.length ? board : { ...board, cards: rows }
  tasks.set(board, result)
  return result
}
