import type { BoardCard, BoardFilter } from '../types'

export interface CardExecutionPresentation {
  displayStatus: keyof BoardFilter
  blockers: string[]
}

export function cardExecutionPresentationFromBlockers(
  card: BoardCard,
  blockers: string[]
): CardExecutionPresentation {
  return {
    displayStatus: card.status === 'in_progress' && blockers.length ? 'waiting' : card.status,
    blockers: card.status === 'in_progress' ? blockers : []
  }
}
