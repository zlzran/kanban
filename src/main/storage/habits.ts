import { randomUUID } from 'node:crypto'
import type { Habit, HabitCheckin, HabitInput, HabitKind, HabitPage, HabitStatisticsRange, HabitStatisticsSummary, HabitWithStats } from '../../shared/types'
import { currentDatabase, inImmediateTransaction } from './connection'
import { enqueueSyncChange } from './syncOutbox'

const dateKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const dateFromKey = (value: string): Date => { const [year, month, day] = value.split('-').map(Number); return new Date(year, month - 1, day) }
const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dateKey(dateFromKey(value)) === value

function parseInput(value: unknown): HabitInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid habit')
  const input = value as Partial<HabitInput>
  const kind: HabitKind = input.kind === 'count' || input.kind === 'duration' ? input.kind : 'boolean'
  if (kind === 'count' && (!Number.isInteger(input.targetValue) || Number(input.targetValue) < 1)) throw new TypeError('Invalid count target')
  const weekdays = Array.isArray(input.weekdays)
    ? [...new Set(input.weekdays.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6))].sort()
    : []
  const monthDays = Array.isArray(input.monthDays)
    ? [...new Set(input.monthDays.filter((day): day is number => Number.isInteger(day) && day >= 1 && day <= 31))].sort((a, b) => a - b)
    : []
  if (typeof input.title !== 'string' || !input.title.trim() || (weekdays.length > 0) === (monthDays.length > 0) || !validDate(input.startDate)) throw new TypeError('Invalid habit')
  if (input.endDate != null && !validDate(input.endDate)) throw new TypeError('Invalid habit end date')
  const endDate = input.endDate ?? null
  if (endDate && endDate < input.startDate) throw new TypeError('Invalid habit date range')
  const unit = kind === 'count' ? '次'
    : kind === 'duration' && typeof input.unit === 'string' ? input.unit.trim().slice(0, 20)
      : ''
  if (kind === 'duration' && !unit) throw new TypeError('Invalid habit measurement unit')
  return {
    title: Array.from(input.title.trim()).slice(0, 100).join(''), kind,
    targetValue: kind === 'boolean' ? 1 : Math.max(1, Number(input.targetValue) || 1),
    unit,
    color: typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '#4f9688',
    weekdays, monthDays, startDate: input.startDate,
    endDate,
    projectId: typeof input.projectId === 'string' && input.projectId ? input.projectId : null
  }
}

function habitFromRow(row: Record<string, unknown>): Habit {
  let weekdays: number[] = []
  let monthDays: number[] = []
  try { weekdays = JSON.parse(String(row.weekdays_json)) as number[] } catch { weekdays = [0, 1, 2, 3, 4, 5, 6] }
  try { monthDays = JSON.parse(String(row.month_days_json || '[]')) as number[] } catch { monthDays = [] }
  return {
    recordVersion: Number(row.record_version), id: String(row.id), title: String(row.title), kind: row.kind as HabitKind,
    targetValue: Number(row.target_value) || 1, unit: String(row.unit || ''), color: String(row.color || '#4f9688'),
    weekdays, monthDays, startDate: String(row.start_date), endDate: row.end_date ? String(row.end_date) : null,
    projectId: row.project_id ? String(row.project_id) : null, archivedAt: row.archived_at ? String(row.archived_at) : null,
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  }
}

function checkinFromRow(row: Record<string, unknown>): HabitCheckin {
  return { targetAtCheckin: row.target_at_checkin == null ? null : Number(row.target_at_checkin), habitId: String(row.habit_id), date: String(row.date), value: Number(row.value) || 0,
    completed: Boolean(row.completed), note: String(row.note || ''), completedAt: row.completed_at ? String(row.completed_at) : null }
}

function scheduled(habit: Habit, key: string): boolean {
  if (key < habit.startDate || habit.endDate && key > habit.endDate) return false
  const date = dateFromKey(key)
  return habit.monthDays.length ? habit.monthDays.includes(date.getDate()) : habit.weekdays.includes(date.getDay())
}

function statisticsStart(end: string, range: HabitStatisticsRange): string {
  if (range === 'all') return '0001-01-01'
  const value = dateFromKey(end)
  value.setDate(value.getDate() - ({ '7d': 6, '30d': 29, '90d': 89, '1y': 364 }[range] || 0))
  return dateKey(value)
}

function withStats(habit: Habit, checkins: Map<string, HabitCheckin>, completedDates: Set<string>, today: string, range: HabitStatisticsRange, requestedEnd: string): HabitWithStats {
  let currentStreak = 0
  const cursor = dateFromKey(today)
  const first = dateFromKey(habit.startDate)
  let firstScheduledDay = true
  while (cursor >= first) {
    const key = dateKey(cursor)
    if (scheduled(habit, key)) {
      if (completedDates.has(key)) currentStreak += 1
      else if (!(firstScheduledDay && key === today)) break
      firstScheduledDay = false
    }
    cursor.setDate(cursor.getDate() - 1)
  }
  let longestStreak = 0
  let running = 0
  const start = first
  const end = dateFromKey(today)
  for (let day = start; day <= end; day.setDate(day.getDate() + 1)) {
    const key = dateKey(day)
    if (!scheduled(habit, key)) continue
    if (completedDates.has(key)) { running += 1; longestStreak = Math.max(longestStreak, running) } else running = 0
  }
  let planned30 = 0
  let completed30 = 0
  for (let offset = 0; offset < 30; offset += 1) {
    const day = dateFromKey(today)
    day.setDate(day.getDate() - offset)
    const key = dateKey(day)
    if (!scheduled(habit, key)) continue
    planned30 += 1
    if (completedDates.has(key)) completed30 += 1
  }
  const effectiveEnd = habit.endDate && habit.endDate < requestedEnd ? habit.endDate : requestedEnd
  const requestedStart = statisticsStart(requestedEnd, range)
  const effectiveStart = requestedStart < habit.startDate ? habit.startDate : requestedStart
  let statisticsPlannedDays = 0
  let statisticsCompletedDays = 0
  let statisticsTotalValue = 0
  if (effectiveStart <= effectiveEnd) {
    const last = dateFromKey(effectiveEnd)
    for (const cursor = dateFromKey(effectiveStart); cursor <= last; cursor.setDate(cursor.getDate() + 1)) {
      const key = dateKey(cursor)
      if (!scheduled(habit, key)) continue
      statisticsPlannedDays += 1
      const checkin = checkins.get(key)
      if (checkin?.completed) statisticsCompletedDays += 1
      statisticsTotalValue += Math.max(0, checkin?.value || 0)
    }
  }
  return {
    ...habit, currentStreak, longestStreak, completionRate30: planned30 ? completed30 / planned30 : 0,
    statisticsPlannedDays, statisticsCompletedDays,
    statisticsCompletionRate: statisticsPlannedDays ? statisticsCompletedDays / statisticsPlannedDays : 0,
    statisticsTotalValue,
    statisticsAverageValue: statisticsPlannedDays ? statisticsTotalValue / statisticsPlannedDays : 0
  }
}

export function loadHabitPage(startValue: unknown, endValue: unknown, projectIdsValue: unknown = [], statisticsRangeValue: unknown = 'all', statisticsEndValue: unknown = endValue, includeUnassignedValue: unknown = false): HabitPage {
  if (!validDate(startValue) || !validDate(endValue) || startValue > endValue) throw new TypeError('Invalid habit range')
  const statisticsRange: HabitStatisticsRange = statisticsRangeValue === '7d' || statisticsRangeValue === '30d' || statisticsRangeValue === '90d' || statisticsRangeValue === '1y' ? statisticsRangeValue : 'all'
  if (!validDate(statisticsEndValue)) throw new TypeError('Invalid habit statistics range')
  const projectIds = Array.isArray(projectIdsValue)
    ? [...new Set(projectIdsValue.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  const includeUnassigned = includeUnassignedValue === true
  const projectPredicate = projectIds.length
    ? `AND (${includeUnassigned ? 'project_id IS NULL OR ' : ''}project_id IN (${projectIds.map(() => '?').join(', ')}))`
    : ''
  const target = currentDatabase()
  const habits = (target.prepare(`SELECT * FROM habits WHERE archived_at IS NULL AND deleted_at IS NULL ${projectPredicate} ORDER BY created_at, id`).all(...projectIds) as Array<Record<string, unknown>>).map(habitFromRow)
  const checkins = (target.prepare(`SELECT hc.* FROM habit_checkins hc JOIN habits h ON h.id=hc.habit_id
    WHERE h.archived_at IS NULL AND h.deleted_at IS NULL AND hc.date BETWEEN ? AND ? ${projectIds.length ? `AND (${includeUnassigned ? 'h.project_id IS NULL OR ' : ''}h.project_id IN (${projectIds.map(() => '?').join(', ')}))` : ''} ORDER BY hc.date, hc.habit_id`).all(startValue, endValue, ...projectIds) as Array<Record<string, unknown>>).map(checkinFromRow)
  const today = dateKey(new Date())
  const cutoff = statisticsEndValue > today ? today : statisticsEndValue
  const rangeStart = statisticsStart(cutoff, statisticsRange)
  const statisticRows = target.prepare(`SELECT hc.* FROM habit_checkins hc WHERE hc.date BETWEEN ? AND ?
    AND hc.habit_id IN (SELECT id FROM habits WHERE archived_at IS NULL AND deleted_at IS NULL ${projectPredicate})`).all(rangeStart, cutoff, ...projectIds) as Array<Record<string, unknown>>
  const checkinsByHabit = new Map<string, Map<string, HabitCheckin>>()
  for (const row of statisticRows) {
    const checkin = checkinFromRow(row)
    const values = checkinsByHabit.get(checkin.habitId) || new Map<string, HabitCheckin>()
    values.set(checkin.date, checkin)
    checkinsByHabit.set(checkin.habitId, values)
  }
  const completedRows = target.prepare(`SELECT habit_id, date FROM habit_checkins WHERE completed=1
    AND habit_id IN (SELECT id FROM habits WHERE archived_at IS NULL AND deleted_at IS NULL ${projectPredicate})`).all(...projectIds) as Array<{ habit_id: string; date: string }>
  const completedByHabit = new Map<string, Set<string>>()
  for (const row of completedRows) {
    const dates = completedByHabit.get(row.habit_id) || new Set<string>()
    dates.add(row.date)
    completedByHabit.set(row.habit_id, dates)
  }
  return { habits: habits.map((habit) => withStats(habit, checkinsByHabit.get(habit.id) || new Map(), completedByHabit.get(habit.id) || new Set(), today, statisticsRange, cutoff)), checkins }
}

export function loadHabitStatistics(
  projectIdsValue: unknown,
  todayStartValue: unknown,
  weekStartValue: unknown,
  monthStartValue: unknown,
  yearStartValue: unknown
): HabitStatisticsSummary {
  if (!Array.isArray(projectIdsValue) || !projectIdsValue.every((id) => typeof id === 'string')) throw new TypeError('Invalid statistics project ids')
  const periodValues = [todayStartValue, weekStartValue, monthStartValue, yearStartValue]
  if (periodValues.some((value) => typeof value !== 'string' || !Number.isFinite(new Date(value).getTime()))) throw new TypeError('Invalid statistics period')
  const projectIds = [...new Set(projectIdsValue)].slice(0, 1_000)
  const projectPredicate = projectIds.length ? `AND h.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const keys = periodValues.map((value) => dateKey(new Date(value as string)))
  const [todayStart, weekStart, monthStart, yearStart] = keys
  const today = dateKey(new Date())
  const row = currentDatabase().prepare(`
    WITH RECURSIVE dates(day) AS (
      SELECT date(?)
      UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < date(?)
    ), active_habits AS (
      SELECT h.id, h.weekdays_json, h.month_days_json, h.start_date, h.end_date
      FROM habits h
      WHERE h.archived_at IS NULL AND h.deleted_at IS NULL ${projectPredicate}
    ), scheduled AS (
      SELECT h.id AS habit_id, dates.day
      FROM active_habits h CROSS JOIN dates
      WHERE dates.day >= h.start_date AND (h.end_date IS NULL OR dates.day <= h.end_date)
        AND (
          (json_array_length(COALESCE(h.month_days_json, '[]')) > 0 AND EXISTS (
            SELECT 1 FROM json_each(COALESCE(h.month_days_json, '[]'))
            WHERE CAST(value AS INTEGER) = CAST(strftime('%d', dates.day) AS INTEGER)
          ))
          OR
          (json_array_length(COALESCE(h.month_days_json, '[]')) = 0 AND EXISTS (
            SELECT 1 FROM json_each(COALESCE(h.weekdays_json, '[]'))
            WHERE CAST(value AS INTEGER) = CAST(strftime('%w', dates.day) AS INTEGER)
          ))
        )
    ), facts AS (
      SELECT scheduled.day, CASE WHEN checkin.completed = 1 THEN 1 ELSE 0 END AS completed
      FROM scheduled LEFT JOIN habit_checkins checkin
        ON checkin.habit_id = scheduled.habit_id AND checkin.date = scheduled.day
    )
    SELECT
      (SELECT COUNT(*) FROM active_habits) AS habit_count,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS today_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS today_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS week_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS week_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS month_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS month_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS year_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS year_completed
    FROM facts
  `).get(yearStart, today, ...projectIds, todayStart, todayStart, weekStart, weekStart, monthStart, monthStart, yearStart, yearStart) as Record<string, number>
  const period = (name: 'today' | 'week' | 'month' | 'year') => {
    const planned = Math.max(0, Number(row[`${name}_planned`]) || 0)
    const completed = Math.max(0, Number(row[`${name}_completed`]) || 0)
    return { completed, planned, rate: planned > 0 ? completed / planned : null }
  }
  return { habitCount: Math.max(0, Number(row.habit_count) || 0), today: period('today'), week: period('week'), month: period('month'), year: period('year') }
}

export function loadHabitRecordVersion(idValue: unknown): number | null {
  if (typeof idValue !== 'string' || !idValue) return null
  const row = currentDatabase().prepare('SELECT record_version FROM habits WHERE id=?').get(idValue) as { record_version: number } | undefined
  return row ? Number(row.record_version) : null
}

export function createHabit(value: unknown): Habit {
  return inImmediateTransaction(currentDatabase(), () => {
    const input = parseInput(value)
    const target = currentDatabase()
    const id = randomUUID()
    const now = new Date().toISOString()
    target.prepare(`INSERT INTO habits
      (id,title,kind,target_value,unit,color,weekdays_json,month_days_json,start_date,end_date,project_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.title, input.kind, input.targetValue, input.unit, input.color,
        JSON.stringify(input.weekdays), JSON.stringify(input.monthDays), input.startDate, input.endDate || null, input.projectId || null, now, now)
    const saved = habitFromRow(target.prepare('SELECT * FROM habits WHERE id=?').get(id) as Record<string, unknown>)
    enqueueSyncChange(target, 'habit', id, 'upsert', { ...saved })
    return saved
  })
}

export function updateHabit(idValue: unknown, value: unknown): Habit {
  return inImmediateTransaction(currentDatabase(), () => {
    if (typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid habit id')
    const input = parseInput(value)
    const target = currentDatabase()
    const now = new Date().toISOString()
    const result = target.prepare(`UPDATE habits SET title=?,kind=?,target_value=?,unit=?,color=?,weekdays_json=?,month_days_json=?,
      start_date=?,end_date=?,project_id=?,updated_at=?,record_version=record_version+1 WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL`)
      .run(input.title, input.kind, input.targetValue, input.unit, input.color, JSON.stringify(input.weekdays),
        JSON.stringify(input.monthDays), input.startDate, input.endDate || null, input.projectId || null, now, idValue)
    if (result.changes !== 1) throw new TypeError('Habit not found')
    const saved = habitFromRow(target.prepare('SELECT * FROM habits WHERE id=?').get(idValue) as Record<string, unknown>)
    enqueueSyncChange(target, 'habit', idValue, 'patch', { ...input, updatedAt: now })
    return saved
  })
}

export function archiveHabit(idValue: unknown): boolean {
  return inImmediateTransaction(currentDatabase(), () => {
    if (typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid habit id')
    const now = new Date().toISOString()
    const saved = currentDatabase().prepare(`UPDATE habits SET archived_at=?,deleted_at=NULL,updated_at=?,record_version=record_version+1
      WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL`).run(now, now, idValue).changes === 1
    if (saved) enqueueSyncChange(currentDatabase(), 'habit', idValue, 'patch', {
      archivedAt: now, deletedAt: null, updatedAt: now
    })
    return saved
  })
}

export function deleteHabit(idValue: unknown): boolean {
  return inImmediateTransaction(currentDatabase(), () => {
    if (typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid habit id')
    const now = new Date().toISOString()
    const saved = currentDatabase().prepare(`UPDATE habits SET archived_at=NULL,deleted_at=?,updated_at=?,record_version=record_version+1
      WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL`).run(now, now, idValue).changes === 1
    if (saved) enqueueSyncChange(currentDatabase(), 'habit', idValue, 'patch', {
      archivedAt: null, deletedAt: now, updatedAt: now
    })
    return saved
  })
}

export function setHabitCheckin(habitIdValue: unknown, dateValue: unknown, valueValue: unknown, noteValue: unknown,
  expected?: import('../../shared/types').HabitCheckinExpectation): HabitCheckin {
  return inImmediateTransaction(currentDatabase(), () => {
    if (typeof habitIdValue !== 'string' || !habitIdValue || !validDate(dateValue)) throw new TypeError('Invalid habit check-in')
    const target = currentDatabase()
    const habitRow = target.prepare('SELECT * FROM habits WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL').get(habitIdValue) as Record<string, unknown> | undefined
    if (!habitRow) throw new TypeError('Habit not found')
    const habit = habitFromRow(habitRow)
    const futureBlocked = dateValue > dateKey(new Date()) && !target.prepare(
      "SELECT 1 FROM app_state WHERE key='schedule_settings' AND json_type(value_json,'$.allowFutureHabitCheckins')='true'"
    ).get()
    if (futureBlocked || !scheduled(habit, dateValue)) throw new TypeError('Habit is not scheduled for this date')
    if (habit.kind === 'count' && !Number.isInteger(valueValue)) throw new TypeError('Invalid count')
    const value = Math.max(0, Number(valueValue) || 0)
    const prior = target.prepare('SELECT target_at_checkin,value,note FROM habit_checkins WHERE habit_id=? AND date=?').get(habitIdValue, dateValue)
    const threshold = Number(prior?.target_at_checkin ?? habit.targetValue)
    if (expected && (threshold !== expected.target || Number(prior?.value ?? 0) !== expected.value ||
      String(prior?.note ?? '') !== expected.note)) throw new Error('HISTORY_CONFLICT')
    const completed = value >= threshold
    const note = typeof noteValue === 'string' ? Array.from(noteValue).slice(0, 500).join('') : ''
    const now = new Date().toISOString()
    target.prepare(`INSERT INTO habit_checkins(habit_id,date,value,completed,note,completed_at,updated_at,target_at_checkin)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(habit_id,date) DO UPDATE SET target_at_checkin=excluded.target_at_checkin,value=excluded.value,completed=excluded.completed,
      note=excluded.note,completed_at=CASE WHEN excluded.completed=1 THEN COALESCE(habit_checkins.completed_at,excluded.completed_at) ELSE NULL END,
      updated_at=excluded.updated_at,record_version=habit_checkins.record_version+1`)
      .run(habitIdValue, dateValue, value, Number(completed), note, completed ? now : null, now, threshold)
    const saved = checkinFromRow(target.prepare('SELECT * FROM habit_checkins WHERE habit_id=? AND date=?').get(habitIdValue, dateValue) as Record<string, unknown>)
    enqueueSyncChange(target, 'habit_checkin', `${habitIdValue}:${dateValue}`, 'upsert', { ...saved, updatedAt: now })
    return saved
  })
}
