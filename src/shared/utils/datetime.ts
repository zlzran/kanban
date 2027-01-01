import type { BoardCard, RepeatUnit } from '../types'

export function dateTimeInputValue(value: Date): string {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  const hours = String(value.getHours()).padStart(2, '0')
  const minutes = String(value.getMinutes()).padStart(2, '0')
  const seconds = String(value.getSeconds()).padStart(2, '0')
  return `${year}-${month}-${day}T${hours}:${minutes}${value.getSeconds() ? `:${seconds}` : ''}`
}

export function formatScheduleDateTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const locale = typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN'
  return date.toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

export function repeatOccurrence(
  start: Date,
  index: number,
  interval: number,
  unit: RepeatUnit | 'second'
): Date {
  const result = new Date(start)
  const amount = Math.max(1, interval) * index
  if (unit === 'second') result.setTime(start.getTime() + amount * 1000)
  if (unit === 'minute') result.setTime(start.getTime() + amount * 60_000)
  if (unit === 'hour') result.setTime(start.getTime() + amount * 3_600_000)
  if (unit === 'day') result.setDate(result.getDate() + amount)
  if (unit === 'week') result.setDate(result.getDate() + amount * 7)
  if (unit === 'month') {
    const month = result.getMonth() + amount
    const lastDay = new Date(Date.UTC(result.getFullYear(), month + 1, 0)).getUTCDate()
    result.setMonth(month, Math.min(result.getDate(), lastDay))
  }
  return result
}

export function repeatOccurrences(card: BoardCard, start: Date, at: Date): Date[] {
  return repeatOccurrencesInRange(card, start, start, at, 500)
}

export function nextRepeatOccurrence(card: BoardCard, start: Date, after: Date): Date {
  const interval = Math.max(1, card.repeatInterval)
  if (!Number.isSafeInteger(interval) || !Number.isFinite(start.getTime()) || !Number.isFinite(after.getTime())) return new Date(NaN)
  if (card.repeatUnit === 'minute' || card.repeatUnit === 'hour') {
    const unitMs = card.repeatUnit === 'minute' ? 60_000 : 3_600_000
    const index = Math.max(0, Math.floor((after.getTime() - start.getTime()) / (interval * unitMs)) + 1)
    return repeatOccurrence(start, index, interval, card.repeatUnit)
  }
  if (card.repeatUnit === 'day') {
    let index = Math.max(0, Math.floor((after.getTime() - start.getTime()) / (interval * 86_400_000)) - 1)
    let occurrence = repeatOccurrence(start, index, interval, 'day')
    for (let i = 0; i < 8 && occurrence <= after; i++) occurrence = repeatOccurrence(start, ++index, interval, 'day')
    return occurrence > after ? occurrence : new Date(NaN)
  }
  if (card.repeatUnit === 'week') {
    const weekdays = [...new Set(card.repeatWeekdays.length ? card.repeatWeekdays : [start.getDay()])].sort((a, b) => a - b)
    const anchorWeekStart = new Date(start)
    anchorWeekStart.setHours(0, 0, 0, 0)
    anchorWeekStart.setDate(anchorWeekStart.getDate() - anchorWeekStart.getDay())
    const week = new Date(Math.max(start.getTime(), after.getTime()))
    week.setHours(0, 0, 0, 0)
    week.setDate(week.getDate() - week.getDay())
    const elapsed = Math.round((week.getTime() - anchorWeekStart.getTime()) / 604_800_000)
    const first = Math.ceil(elapsed / interval) * interval
    for (let cycle = first; cycle <= first + interval && Number.isSafeInteger(cycle); cycle += interval) {
      for (const weekday of weekdays) {
        if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) continue
        const occurrence = new Date(anchorWeekStart)
        occurrence.setDate(occurrence.getDate() + cycle * 7 + weekday)
        occurrence.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds())
        if (occurrence > after && occurrence >= start) return occurrence
      }
    }
    return new Date(NaN)
  }
  // Gregorian month lengths repeat every 400 years. Jump directly to eligible months.
  const monthDays = [...new Set(card.repeatMonthDays.length ? card.repeatMonthDays : [start.getDate()])]
    .filter(day => Number.isInteger(day) && day >= 1 && day <= 31).sort((a, b) => a - b)
  const elapsed = (after.getFullYear() - start.getFullYear()) * 12 + after.getMonth() - start.getMonth()
  const first = Math.max(0, Math.ceil(elapsed / interval))
  for (let cycle = first; cycle <= first + 4800; cycle++) {
    // The first day may have a clock gap that does not affect the selected day.
    const month = start.getMonth() + cycle * interval
    const end = new Date(Date.UTC(start.getFullYear(), month + 1, 0))
    if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999) break
    const lastDay = end.getUTCDate()
    for (const day of monthDays) {
      if (day > lastDay) continue
      const occurrence = new Date(start)
      occurrence.setMonth(month, day)
      if (occurrence.getTime() > after.getTime() && occurrence.getTime() >= start.getTime()) return occurrence
    }
  }
  return new Date(NaN)
}

// Limits apply to scheduled slots, including skipped and completed tasks.
// The caller resolves the end of the selected calendar day in the rule's zone.
export interface RecurrencePolicy {
  through?: Date
  count?: number
}

export function storedRecurrencePolicy(value?: string | null): RecurrencePolicy {
  if (value == null) return {}
  const data = JSON.parse(value)
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).some(key => !['date', 'count', 'missed'].includes(key))) throw new RangeError('Invalid recurrence policy')
  const { date, count, missed } = data
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 10000)) throw new RangeError('Invalid recurrence count')
  if (missed !== undefined && !['all', 'latest', 'skip'].includes(missed)) throw new RangeError('Invalid catch-up mode')
  const through = date === undefined ? undefined : recurrenceDayEnd(date)
  // Accept legacy missed settings on read, but always backfill every eligible slot.
  return { through, count }
}

function recurrenceDayEnd(date: string): Date {
  const start = new Date(date + 'T00:00:00')
  const sameDay = (value: Date): boolean => dateTimeInputValue(value).slice(0, 10) === date
  if (!Number.isFinite(start.getTime()) || !sameDay(start)) throw new RangeError('Invalid end date')
  // The final wall hour can be missing or repeated. Use the next day boundary.
  const next = new Date(start)
  next.setHours(24, 0, 0, 0)
  const end = new Date(next.getTime() - 1)
  if (sameDay(end)) return end
  // Midnight can lie inside a gap that begins on the previous day.
  let low = start.getTime()
  let high = next.getTime()
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (sameDay(new Date(mid))) low = mid
    else high = mid
  }
  return new Date(low)
}

export function recurrenceDeadline(card: BoardCard, start: Date, policy?: RecurrencePolicy): number {
  const end = policy?.through?.getTime() ?? Infinity
  const count = policy?.count
  if (count === undefined) return end
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000) throw new RangeError('Invalid recurrence count')
  if (card.repeatUnit !== 'week' && card.repeatUnit !== 'month') {
    return Math.min(end, repeatOccurrence(start, count - 1, card.repeatInterval, card.repeatUnit).getTime())
  }
  let cursor = new Date(start.getTime() - 1)
  for (let i = 0; i < count; i++) {
    const slot = nextRepeatOccurrence(card, start, cursor)
    if (!(slot > cursor) || slot.getTime() > end) return end
    cursor = slot
  }
  return cursor.getTime()
}

export function repeatOccurrencesInRange(
  card: BoardCard,
  start: Date,
  rangeStart: Date,
  rangeEnd: Date,
  maximum = 5000,
  policy?: RecurrencePolicy
): Date[] {
  if (Number.isNaN(start.getTime()) || Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())
    || rangeEnd.getTime() < rangeStart.getTime() || rangeEnd.getTime() < start.getTime()) return []
  const end = Math.min(rangeEnd.getTime(), recurrenceDeadline(card, start, policy ?? storedRecurrencePolicy(card.repeatPolicy)))
  const occurrences: Date[] = []
  let cursor = new Date(Math.max(start.getTime(), rangeStart.getTime()) - 1)
  while (occurrences.length < maximum) {
    const occurrence = nextRepeatOccurrence(card, start, cursor)
    if (!(occurrence > cursor) || !(occurrence.getTime() <= end)) break
    occurrences.push(occurrence)
    cursor = occurrence
  }
  return occurrences
}
