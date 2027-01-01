export async function loadTagFolds(scope='tag-folds') {
  const { workspaceId, workspaceDirectory } = await window.api.getDatabaseInfo()
  const key = scope+':' + JSON.stringify([workspaceDirectory, workspaceId])
  const ids = new Set<string>()
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') ids.add(id)
  } catch { /* Use the expanded default if storage is unavailable. */ }
  return { key, ids }
}

export function saveTagFolds(key: string, ids: Set<string>) {
  try { localStorage.setItem(key, JSON.stringify([...ids])) } catch { /* Keep session state. */ }
}
