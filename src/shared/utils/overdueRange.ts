export function isOverdueRange(value: unknown): value is { from: string; through: string } {
  if (!value || typeof value !== 'object') return false
  const { from, through } = value as Record<string, unknown>
  const valid = (day: unknown): day is string => {
    if (day === '') return true
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
    const date = new Date(day)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
  }
  return valid(from) && valid(through) && (!from || !through || from <= through)
}

export function normalizeOverdueRange(value: unknown): { from: string; through: string } {
  return isOverdueRange(value) ? value : { from: '', through: '' }
}
