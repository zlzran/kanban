import type { RemoteEntityChange } from '../../../shared/types'

// A null scope means we cannot prove that the previous owner is unaffected.
export function boardRefreshScope(changes: readonly RemoteEntityChange[], local: boolean): Set<string> | null {
  const ids = new Set<string>()
  for (const change of changes) {
    if (change.entityType === 'board') { ids.add(change.entityId); continue }
    if (!['card', 'card_relation', 'note_document', 'note_block'].includes(change.entityType)) continue
    if (!change.boardId) return null
    if (change.entityType === 'card') {
      const creation = local && change.operation === 'upsert'
      if (!creation && (change.operation !== 'patch' || !change.fields?.length ||
        change.fields.some(field => ['*', 'boardId', 'board_id', 'sourceNoteId', 'source_note_id'].includes(field)))) return null
    }
    ids.add(change.boardId)
  }
  return ids
}

// Only mounted columns retain a revision. A remount always loads current data.
export function createBoardRefreshStore() {
  const entries = new Map<string, { version: number; listeners: Set<() => void> }>()
  let revision = 0
  function subscribe(id: string, listener: () => void) {
    const entry = entries.get(id) ?? { version: 0, listeners: new Set<() => void>() }
    entries.set(id, entry)
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
      if (!entry.listeners.size && entries.get(id) === entry) entries.delete(id)
    }
  }
  function publish(scope: ReadonlySet<string> | null) {
    revision++
    const pending = new Set<() => void>()
    for (const id of scope ?? entries.keys()) {
      const entry = entries.get(id)
      if (!entry) continue
      entry.version = revision
      entry.listeners.forEach(listener => pending.add(listener))
    }
    pending.forEach(listener => listener())
  }
  return { subscribe, publish, snapshot: (id: string) => entries.get(id)?.version ?? 0 }
}
