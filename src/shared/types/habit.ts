export type HabitKind = 'boolean' | 'count' | 'duration'
export type HabitStatisticsRange = 'all' | '7d' | '30d' | '90d' | '1y'

export interface Habit {
  recordVersion: number
  id: string
  title: string
  kind: HabitKind
  targetValue: number
  unit: string
  color: string
  weekdays: number[]
  monthDays: number[]
  startDate: string
  endDate: string | null
  projectId: string | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

/** Transient precondition for an edit. Never persisted or synchronized. */
export interface HabitCheckinExpectation {
  value: number
  note: string
  target: number
}

export interface HabitCheckin {
  targetAtCheckin: number | null
  habitId: string
  date: string
  value: number
  completed: boolean
  note: string
  completedAt: string | null
}

export interface HabitWithStats extends Habit {
  currentStreak: number
  longestStreak: number
  completionRate30: number
  statisticsPlannedDays: number
  statisticsCompletedDays: number
  statisticsCompletionRate: number
  statisticsTotalValue: number
  statisticsAverageValue: number
}

export interface HabitPage {
  habits: HabitWithStats[]
  checkins: HabitCheckin[]
}

export interface HabitInput {
  title: string
  kind: HabitKind
  targetValue: number
  unit: string
  color: string
  weekdays: number[]
  monthDays: number[]
  startDate: string
  endDate?: string | null
  projectId?: string | null
}
