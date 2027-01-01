import type { BoardCard } from '../../../shared/types'
import { repeatOccurrence, repeatOccurrencesInRange } from '../../../shared/utils/datetime'

// A high frequency rule must not consume the preview budget of every later
// day. Day view enumerates all actual slots, including both passes of a fold.
export function calendarPreviews(root: BoardCard, from: Date, through: Date, existing: Set<number>, view: 'today' | 'week' | 'month') {
  const start = new Date(root.repeatStart!)
  const occurrences: Date[] = []
  let limited = false
  if (!Number.isFinite(start.getTime()) || start > through) return { occurrences, limited }
  const first = root.repeatDueEnabled
    ? repeatOccurrence(from, -1, root.repeatDueInterval, root.repeatDueUnit)
    : from
  const frequent = root.repeatUnit === 'minute' || root.repeatUnit === 'hour'
  const quota = view === 'today' || !frequent ? Infinity : view === 'week' ? 96 : 24
  const add = (left: Date, right: Date) => {
    let count = 0
    for (const date of repeatOccurrencesInRange(root, start, left, right, quota + existing.size + 1)) {
      if (existing.has(date.getTime())) continue
      if (++count > quota) { limited = true; break }
      occurrences.push(date)
    }
  }
  if (!frequent) add(first, through)
  else {
    // Only triggers from which either endpoint can enter the range matter.
    const priorEnd = root.repeatDueEnabled
      ? repeatOccurrence(through, -1, root.repeatDueInterval, root.repeatDueUnit) : through
    if (root.repeatDueEnabled && root.repeatDueUnit === 'month'
      && through.getDate() === new Date(through.getFullYear(), through.getMonth() + 1, 0).getDate()) {
      // Multiple late-month triggers can share one clamped deadline.
      priorEnd.setMonth(priorEnd.getMonth() + 1, 0)
    }
    const scan = (left: Date, right: Date) => {
      let cursor = new Date(Math.max(left.getTime(), start.getTime()))
      while (cursor <= right) {
        const next = new Date(cursor)
        next.setHours(24, 0, 0, 0)
        if (!(next > cursor)) break
        add(cursor, new Date(Math.min(right.getTime(), next.getTime() - 1)))
        cursor = next
      }
    }
    if (priorEnd < from) {
      scan(first, priorEnd)
      scan(from, through)
    } else scan(first, through)
  }
  return { occurrences, limited }
}
