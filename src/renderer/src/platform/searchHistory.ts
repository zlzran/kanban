import { captureWorkspaceGuard } from './electronWorkspaceRepository'

export async function searchHistory() {
  const active = captureWorkspaceGuard()
  const { workspaceId, workspaceDirectory } = await window.api.getDatabaseInfo()
  if (!active() || !workspaceId) return
  const key = 'search-history:' + JSON.stringify([workspaceDirectory,workspaceId])
  const stored: unknown = JSON.parse(localStorage.getItem(key) || '[]')
  const recent: string[] = Array.isArray(stored) ? stored.filter(s => typeof s === 'string').slice(0,20) : []
  return { recent, save(value: string) {
    if (!active()) return
    const next = value ? [value,...recent.filter(s => s !== value)].slice(0,20) : []
    try { localStorage.setItem(key,JSON.stringify(next)) } catch { return }
    recent.splice(0,recent.length,...next)
  } }
}
