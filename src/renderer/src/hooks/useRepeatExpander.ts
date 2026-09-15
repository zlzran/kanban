// Periodic repeat-card expansion: every 30 seconds and whenever the window
// regains focus, check if any repeat rule has fired and materialize the next
// occurrence. Runs `expandRepeatCards` through the caller's setState so the
// same state pipeline is used. Flags the snapshot as ignored so the history
// stack isn't spammed with timer-initiated mutations.
import { useEffect } from 'react'
import type { BoardState } from '../../../shared/types'
import { expandRepeatCards } from '../../../shared/utils'

const EXPAND_INTERVAL_MS = 30_000

export function useRepeatExpander(
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>,
  markSnapshotIgnoredNext: () => void,
  setNow: (value: number) => void
): void {
  useEffect(() => {
    const expandDueRepeats = (): void => {
      setNow(Date.now())
      setState((current) => {
        if (!current) return current
        const next = expandRepeatCards(current, new Date())
        if (next !== current) markSnapshotIgnoredNext()
        return next
      })
    }
    const timer = window.setInterval(expandDueRepeats, EXPAND_INTERVAL_MS)
    window.addEventListener('focus', expandDueRepeats)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', expandDueRepeats)
    }
  }, [markSnapshotIgnoredNext, setNow, setState])
}
