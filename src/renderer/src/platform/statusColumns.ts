import { STATUS_VIEW_STATUSES } from '../../../shared/constants/filterOptions'

export type StatusColumn = typeof STATUS_VIEW_STATUSES[number]

export async function statusColumnScope(): Promise<string> {
  const { workspaceId, workspaceDirectory } = await window.api.getDatabaseInfo()
  return 'status-columns:' + JSON.stringify([workspaceDirectory, workspaceId])
}

export function readStatusColumns(key: string | null): StatusColumn[] {
  if (key) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (Array.isArray(saved)) {
        const columns = STATUS_VIEW_STATUSES.filter(status => saved.includes(status))
        if (columns.length) return columns
      }
    } catch { /* Use all columns if device storage is unavailable. */ }
  }
  return [...STATUS_VIEW_STATUSES]
}

export function saveStatusColumns(key: string, columns: StatusColumn[]): void {
  if (columns.length === STATUS_VIEW_STATUSES.length) localStorage.removeItem(key)
  else localStorage.setItem(key, JSON.stringify(columns))
}
