import { createContext, useContext } from 'react'
import type { BoardFilter } from '../../../shared/types'

export const STATUS_FEEDBACK_MS = 320

export interface CardStatusFeedbackValue {
  cardIds: ReadonlySet<string>
  previousStatuses: ReadonlyMap<string, keyof BoardFilter>
}

const EMPTY_VALUE: CardStatusFeedbackValue = {
  cardIds: new Set<string>(),
  previousStatuses: new Map<string, keyof BoardFilter>()
}

const CardStatusFeedbackContext = createContext<CardStatusFeedbackValue>(EMPTY_VALUE)

export const CardStatusFeedbackProvider = CardStatusFeedbackContext.Provider

export function useCardStatusFeedback(): CardStatusFeedbackValue {
  return useContext(CardStatusFeedbackContext)
}
