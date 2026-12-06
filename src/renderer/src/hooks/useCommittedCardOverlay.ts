import { useEffect } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { BoardCard } from '../../../shared/types'
import { overlayCommittedCards } from '../domain/committedCardOverlay'

export function useCommittedCardOverlay(setCards: Dispatch<SetStateAction<BoardCard[]>>): void {
  useEffect(() => {
    const apply = (event: Event): void => {
      const cards = (event as CustomEvent<BoardCard[]>).detail || []
      if (cards.length) setCards((current) => overlayCommittedCards(current, cards))
    }
    window.addEventListener('yishankanban:card-entities-refreshed', apply)
    return () => window.removeEventListener('yishankanban:card-entities-refreshed', apply)
  }, [setCards])
}
