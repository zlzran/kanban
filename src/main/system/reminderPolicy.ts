import type { NotificationPreferences } from '../../shared/types/reminder'

export function quietEnd(date: Date, prefs: NotificationPreferences): Date | null {
  if (!prefs.quiet || prefs.start === prefs.end) return null
  const minute = date.getHours() * 60 + date.getMinutes()
  const [h, m] = prefs.end.split(':').map(Number)
  const [sh, sm] = prefs.start.split(':').map(Number)
  const start = sh * 60 + sm
  const end = h * 60 + m
  if (start < end ? minute < start || minute >= end : minute < start && minute >= end) return null
  const result = new Date(date)
  if (minute >= end) result.setDate(result.getDate() + 1)
  result.setHours(h, m, 0, 0)
  if (result <= date) result.setTime(result.getTime() + (date.getTimezoneOffset() - result.getTimezoneOffset()) * 60_000)
  return result
}

interface RequestItem { id: string; triggerAt: string; cardId: string; title: string; body: string }

export function planNotifications(items: RequestItem[], prefs: NotificationPreferences, now: Date,
  genericTitle: string, summary: (count: number) => string): Array<RequestItem & {
    members: Array<{ id: string; triggerAt: string }>
  }> {
  const buckets = new Map<string, { triggerAt: string; rows: RequestItem[] }>()
  for (const item of items) {
    const original = new Date(item.triggerAt)
    const delay = quietEnd(original, prefs)
    const fire = original < now ? quietEnd(now, prefs) ?? delay ?? original : delay ?? original
    const key = prefs.group || fire !== original ? 'time:' + Math.floor(fire.getTime() / 1000) : 'id:' + item.id
    const bucket = buckets.get(key) ?? { triggerAt: fire.toISOString(), rows: [] }
    bucket.rows.push(item)
    buckets.set(key, bucket)
  }
  return Array.from(buckets.values(), ({ triggerAt, rows }) => {
    const first = rows[0]
    const grouped = rows.length > 1
    return {
      id: grouped ? 'summary.' + first.id : first.id,
      cardId: grouped ? '' : first.cardId,
      title: grouped || prefs.hideTitle ? genericTitle : first.title,
      body: grouped ? summary(rows.length) : first.body,
      triggerAt,
      members: rows.map(({ id, triggerAt }) => ({ id, triggerAt }))
    }
  })
}

export interface ReminderRegistration {
  id: string
  triggerAt?: string
  fireAt?: string
}

// Snoozing keeps the reminder ID but creates a different occurrence.
export function registeredTime(row: ReminderRegistration | undefined, triggerAt: string): string | null {
  if (!row || (row.triggerAt !== undefined && row.triggerAt !== triggerAt)) return null
  return row.fireAt ?? triggerAt
}
