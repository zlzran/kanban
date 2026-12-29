import type { FocusStatisticsSummary, TaskStatisticsSummary, HabitStatisticsSummary } from '../../../shared/types'
import { dateTimeInputValue } from '../../../shared/utils/datetime'

export function shiftDay(day: string, offset: number): string {
  const date = new Date(day + 'T12:00:00')
  date.setDate(date.getDate() + offset)
  return dateTimeInputValue(date).slice(0, 10)
}

export type ReportUnit = 'week' | 'month'

function monthStart(day: string) {
  return day.slice(0, 7) + '-01'
}

function previousStart(start: string, unit: ReportUnit) {
  return unit === 'week' ? shiftDay(start, -7) : monthStart(shiftDay(start, -1))
}

export function reportRange(today: string, period: string, monday: boolean) {
  const weekday = new Date(today + 'T12:00:00').getDay()
  const unit: ReportUnit | undefined = period === 'thisWeek' || period === 'lastWeek' ? 'week'
    : period === 'thisMonth' || period === 'lastMonth' ? 'month' : undefined
  if (!unit) return undefined
  const first = unit === 'week' ? shiftDay(today, -(weekday + 7 - Number(monday)) % 7) : monthStart(today)
  return period.startsWith('last')
    ? { start: previousStart(first, unit), end: shiftDay(first, -1), unit }
    : { start: first, end: today, unit }
}

// The four SQL buckets are inclusive cumulative totals. Subtract adjacent
// buckets to get three non-overlapping windows with local midnight boundaries.
export function statisticsWindows(start: string, end: string, unit?: ReportUnit) {
  const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  const previous = unit ? previousStart(start, unit) : shiftDay(start, -days)
  const dates = [shiftDay(end, 1), start, previous, unit ? previousStart(previous, unit) : shiftDay(previous, -days)]
  const bounds = dates.map(day => new Date(day + 'T00:00:00').toISOString()) as [string,string,string,string]
  const labels = dates.slice(1).map((day, i) => day === shiftDay(dates[i], -1) ? day : day + ' – ' + shiftDay(dates[i], -1))
  return { bounds, labels }
}

export function statisticsReport(tasks: TaskStatisticsSummary, focus: FocusStatisticsSummary, habits: HabitStatisticsSummary) {
  const buckets = (['today', 'week', 'month', 'year'] as const).map(key => ({
    completed: tasks[`${key}CompletedCards`],
    sessions: focus[`${key}Sessions`],
    minutes: focus[`${key}Minutes`]
  }))
  const periods = buckets.slice(1).map((bucket, i) => ({
    completed: bucket.completed - buckets[i].completed,
    sessions: bucket.sessions - buckets[i].sessions,
    minutes: Math.max(0, bucket.minutes - buckets[i].minutes)
  }))
  return {
    focusDays: focus.days,
    projectTotals: focus.projectTotals ?? [],
    current: { ...tasks, totalSessions: focus.totalSessions, totalMinutes: focus.totalMinutes },
    periods,
    habit: habits.habitCount ? {
      completed: habits.week.completed - habits.today.completed,
      planned: habits.week.planned - habits.today.planned
    } : null
  }
}

export function dailyBounds(start: string, end: string) {
  const count = (Date.parse(end) - Date.parse(start)) / 86400000 + 2
  return Array.from({ length: count }, (_, i) => new Date(shiftDay(start, i) + 'T00:00:00').toISOString())
}

export type TrendUnit = 'day' | 'week' | 'month'
export interface TrendBucket { start: string; end: string; created: number; completed: number; generated: number }

function startsBucket(date: string, unit: TrendUnit, monday: boolean) {
  return unit === 'month' ? date.endsWith('-01') : unit === 'day' || new Date(date + 'T12:00:00').getDay() === Number(monday)
}

export function focusSeries(start: string, end: string, days: import('../../../shared/types').FocusDay[], unit: TrendUnit, monday: boolean) {
  const values = new Map(days.map(day => [day.date, day]))
  const daily: { start: string; end: string; minutes: number; sessions: number }[] = []
  const buckets: { start: string; end: string; minutes: number; sessions: number }[] = []
  for (let date = start; date <= end; date = shiftDay(date, 1)) {
    const { minutes, sessions } = values.get(date) ?? { minutes: 0, sessions: 0 }
    daily.push({ start: date, end: date, minutes, sessions })
    if (!buckets.length || startsBucket(date, unit, monday)) buckets.push({ start: date, end: date, minutes: 0, sessions: 0 })
    const bucket = buckets[buckets.length - 1]
    bucket.end = date
    bucket.minutes += minutes
    bucket.sessions += sessions
  }
  return { daily, buckets }
}

export function trendBuckets(start: string, end: string, days: import('../../../shared/types').TaskTrendDay[], unit: TrendUnit, monday: boolean) {
  const counts = new Map(days.map(day => [day.index, day]))
  const buckets: TrendBucket[] = []
  for (let date = start, i = 0; date <= end; date = shiftDay(date, 1), i++) {
    const split = startsBucket(date, unit, monday)
    if (!i || split) buckets.push({ start: date, end: date, created: 0, completed: 0, generated: 0 })
    const bucket = buckets[buckets.length - 1]
    bucket.end = date
    const day = counts.get(i)
    if (day) {
      bucket.created += day.created
      bucket.completed += day.completed
      bucket.generated += day.generated
    }
  }
  return buckets
}

// Keep unassigned credits visible even when they fall below the top five.
export function focusDistribution(totals: readonly import('../../../shared/types').FocusProjectTotal[]) {
  const projects = totals.filter(row => row.projectId)
    .sort((a, b) => b.minutes - a.minutes || a.projectId.localeCompare(b.projectId))
  const rest = projects.slice(5)
  return {
    minutes: totals.reduce((sum, row) => sum + row.minutes, 0),
    leading: projects.slice(0, 5),
    rest,
    other: {
      minutes: rest.reduce((sum, row) => sum + row.minutes, 0),
      sessions: rest.reduce((sum, row) => sum + row.sessions, 0)
    },
    unassigned: totals.find(row => !row.projectId)
  }
}
