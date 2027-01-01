import type { BoardCard } from '../../../shared/types'
import { dateTimeInputValue } from '../../../shared/utils'

export type TaskTimes = Pick<BoardCard, 'availableAt' | 'dueAt'>

export function canPlan(card?: BoardCard): card is BoardCard {
  return !!card && card.cardType === 'task' && !card.repeatEnabled && !card.repeatInstance && !card.generatedByRuleId
    && card.lifecycleStatus === 'normal'
}

function stamp(date: Date): string {
  const local = dateTimeInputValue(date)
  return Date.parse(local) === date.getTime() ? local : date.toISOString()
}

export function planTimes(card: TaskTimes, target: Date, resize = false, byDeadline = false): TaskTimes | null {
  if (!Number.isFinite(target.getTime())) return null
  const { availableAt, dueAt } = card
  if (resize) return availableAt && target.getTime() > Date.parse(availableAt)
    ? { availableAt, dueAt: stamp(target) } : null
  if (!availableAt && dueAt) return { availableAt: null, dueAt: stamp(target) }
  if (availableAt && !dueAt) return { availableAt: stamp(target), dueAt: null }
  const duration = availableAt && dueAt ? Date.parse(dueAt) - Date.parse(availableAt) : 1800000
  if (!Number.isFinite(duration) || duration < 0) return null
  const start = target.getTime() - (byDeadline ? duration : 0)
  return { availableAt: stamp(new Date(start)), dueAt: stamp(new Date(start + duration)) }
}

export function overlapsPlan(plan: TaskTimes, anchor: string, end?: string): boolean {
  const left = Date.parse(plan.availableAt || plan.dueAt || '')
  const right = plan.dueAt ? Date.parse(plan.dueAt) : left
  const other = Date.parse(anchor)
  // Points occupy their instant only. Adjacent ranges do not conflict.
  return left < (end ? Math.max(other + 1, Date.parse(end)) : other + 1) && other < Math.max(left + 1, right)
}

// A complete floating local day uses existing schedule fields. A midnight
// deadline alone or a range ending on the next day is never an all-day task.
export function fullDay(date: string) {
  return { availableAt: date + 'T00:00', dueAt: date + 'T23:59:59.999' }
}

export function isFullDay(start?: string | null, end?: string | null): boolean {
  return !!start && /^\d{4}-\d{2}-\d{2}T00:00(:00(\.000)?)?$/.test(start) && end === start.slice(0, 10) + 'T23:59:59.999'
}
