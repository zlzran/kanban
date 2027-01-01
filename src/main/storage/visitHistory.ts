import type { VisitHistoryDestination } from '../../shared/types'

const VIEWS = new Set<VisitHistoryDestination['view']>(['boards', 'inbox', 'flagged', 'overdue', 'habits', 'tags', 'statistics', 'settings'])
const SCHEDULE_TABS = new Set(['calendar', 'schedule', 'overdue'])
const CALENDAR_VIEWS = new Set(['today', 'week', 'month'])
const SETTINGS_TABS = new Set(['data', 'sync', 'display', 'shortcuts', 'card', 'system', 'reminders'])

export const VISIT_HISTORY_LIMIT = 200

export function normalizeVisitHistory(value: unknown): VisitHistoryDestination[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: VisitHistoryDestination[] = []
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const item = candidate as Record<string, unknown>
    if (typeof item.key !== 'string' || !item.key || item.key.length > 1000
      || typeof item.label !== 'string' || !item.label || item.label.length > 1000
      || typeof item.visitedAt !== 'number' || !Number.isFinite(item.visitedAt)
      || !VIEWS.has(item.view as VisitHistoryDestination['view']) || seen.has(item.key)) continue
    const entry: VisitHistoryDestination = {
      key: item.key, label: item.label, visitedAt: item.visitedAt,
      view: item.view as VisitHistoryDestination['view']
    }
    if (typeof item.detail === 'string') entry.detail = item.detail.slice(0, 1000)
    if (typeof item.projectId === 'string') entry.projectId = item.projectId
    if (typeof item.projectViewId === 'string' || item.projectViewId === null) entry.projectViewId = item.projectViewId
    if (typeof item.noteId === 'string') entry.noteId = item.noteId
    if (SCHEDULE_TABS.has(String(item.scheduleTab))) entry.scheduleTab = item.scheduleTab as NonNullable<VisitHistoryDestination['scheduleTab']>
    if (CALENDAR_VIEWS.has(String(item.calendarView))) entry.calendarView = item.calendarView as NonNullable<VisitHistoryDestination['calendarView']>
    if (typeof item.calendarDate === 'string') entry.calendarDate = item.calendarDate
    if (typeof item.selectedTagId === 'string' || item.selectedTagId === null) entry.selectedTagId = item.selectedTagId
    if (item.settingsLocation && typeof item.settingsLocation === 'object' && !Array.isArray(item.settingsLocation)) {
      const location = item.settingsLocation as Record<string, unknown>
      if (SETTINGS_TABS.has(String(location.tab))) entry.settingsLocation = {
        tab: location.tab as NonNullable<VisitHistoryDestination['settingsLocation']>['tab'],
        ...(location.dataTab === 'workspace' || location.dataTab === 'cloud' || location.dataTab === 'archived' || location.dataTab === 'deleted' ? { dataTab: location.dataTab } : {})
      }
    }
    seen.add(entry.key)
    result.push(entry)
    if (result.length === VISIT_HISTORY_LIMIT) break
  }
  return result
}
