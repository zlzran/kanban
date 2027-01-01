interface OutlineItem {
  id: string
  sort: number
  parentId: string | null
}

export function orderedNoteRows<T extends OutlineItem>(items: T[], collapsed: ReadonlySet<string>, rootId?: string) {
  const ids = new Set(items.map(item => item.id))
  const children = new Map<string | null, T[]>()
  for (const item of items) {
    const key = item.parentId && ids.has(item.parentId) ? item.parentId : null
    const group = children.get(key) ?? []
    group.push(item)
    children.set(key, group)
  }
  for (const group of children.values()) group.sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id))
  const rows: Array<{ note: T; depth: number }> = []
  const seen = new Set(rootId ? [rootId] : [])
  function walk(note: T, depth: number, hidden = false): void {
    if (seen.has(note.id)) return
    seen.add(note.id)
    if (!hidden) rows.push({ note, depth })
    for (const child of children.get(note.id) ?? []) walk(child, depth + 1, hidden || collapsed.has(note.id))
  }
  for (const item of children.get(rootId ?? null) ?? []) walk(item, 0)
  // Keep disconnected cycles discoverable without resurfacing folded descendants.
  if (!rootId) for (const item of items) if (!seen.has(item.id)) walk(item, 0)
  return rows
}
