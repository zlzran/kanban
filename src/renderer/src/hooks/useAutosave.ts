// Debounced persistence — 250 ms after the last BoardState change, flush to
// the main-process database. Switching storage skips the pending flush entirely.
// Accepts an optional `timerRef` so callers (switch-database, starting focus)
// can also cancel a pending flush before mutating the backing store.
import { useEffect } from 'react'
import type { BoardState } from '../../../shared/types'

const DEBOUNCE_MS = 250

export function useAutosave(
  state: BoardState | null,
  storageSwitching: boolean,
  timerRef?: React.MutableRefObject<number | null>
): void {
  useEffect(() => {
    if (!state || storageSwitching) return
    if (timerRef?.current !== null) window.clearTimeout(timerRef?.current ?? 0)
    const handle = window.setTimeout(() => {
      if (timerRef) timerRef.current = null
      void window.api.saveBoards(state).catch((error) => console.error('保存数据失败', error))
    }, DEBOUNCE_MS)
    if (timerRef) timerRef.current = handle
    return () => {
      if (timerRef?.current === handle || !timerRef) {
        if (timerRef) timerRef.current = null
      }
      window.clearTimeout(handle)
    }
  }, [state, storageSwitching, timerRef])
}
