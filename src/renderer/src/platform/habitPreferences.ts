// Display preferences are local to this device and workspace.
export type HabitFilter = 'open' | 'active' | 'upcoming' | 'ended' | 'all'
export interface HabitPreferences { key: string; order: string[]; filter: HabitFilter }
export async function readHabitPreferences(): Promise<HabitPreferences> {
  const { workspaceId } = await window.api.getDatabaseInfo()
  const key = 'habit-display:' + workspaceId
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}')
    return { key, order: Array.isArray(saved.order) ? saved.order.filter((id: unknown) => typeof id === 'string') : [],
      filter: ['active', 'upcoming', 'ended', 'all'].includes(saved.filter) ? saved.filter : 'open' }
  } catch { return { key, order: [], filter: 'open' } }
}
export function writeHabitPreferences({ key, order, filter }: HabitPreferences) {
  if (key) localStorage.setItem(key, JSON.stringify({ order, filter }))
}
