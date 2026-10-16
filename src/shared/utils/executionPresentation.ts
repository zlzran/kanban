import type { BoardCard, BoardFilter } from '../types'

export interface CardExecutionPresentation {
  displayStatus: keyof BoardFilter
  blockers: string[]
}

export interface CardStatusPlacement {
  executionStatus: BoardCard['status']
  displayStatus: keyof BoardFilter
  /** Minute-rounded time used to evaluate time-sensitive waiting blockers. */
  evaluatedAt: number
}

export function isCardStatusPlacementReusable(
  placement: CardStatusPlacement | undefined,
  card: BoardCard,
  evaluatedAt: number
): placement is CardStatusPlacement {
  return placement?.executionStatus === card.status && placement.evaluatedAt === evaluatedAt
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
