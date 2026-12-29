import type { RemoteEntityChange } from '../../../shared/types'

type Kind = RemoteEntityChange['entityType']
type Listener = (changes: RemoteEntityChange[], local: boolean) => void

// Index by entity type, but preserve each transaction's full ordered batch.
export function createEntitySubscriptions() {
  const index = new Map<Kind, Map<string | null, Set<Listener>>>()
  function subscribe(kinds: readonly Kind[], listener: Listener, ids?: readonly string[]) {
    const entry: Listener = (changes, local) => listener(changes, local)
    const keys = new Set<string | null>(ids ?? [null])
    for (const kind of kinds) {
      const groups = index.get(kind) ?? new Map<string | null, Set<Listener>>()
      for (const key of keys) {
        const group = groups.get(key) ?? new Set<Listener>()
        group.add(entry)
        groups.set(key, group)
      }
      index.set(kind, groups)
    }
    return () => {
      for (const kind of kinds) {
        const groups = index.get(kind)
        for (const key of keys) {
          const group = groups?.get(key)
          group?.delete(entry)
          if (!group?.size) groups?.delete(key)
        }
        if (!groups?.size) index.delete(kind)
      }
    }
  }
  function publish(changes: RemoteEntityChange[], local: boolean) {
    const targets = new Set<Listener>()
    const collect = (listener: Listener) => targets.add(listener)
    const seen = new Set<Kind>()
    for (const { entityType, entityId } of changes) {
      const groups = index.get(entityType)
      if (!groups) continue
      if (!seen.has(entityType)) groups.get(null)?.forEach(collect)
      seen.add(entityType)
      groups.get(entityId)?.forEach(collect)
    }
    for (const notify of targets) {
      try { notify(changes, local) } catch (error) { console.error('Entity subscription failed', error) }
    }
  }
  return { publish, subscribe }
}

// A calendar hiding repeats excludes every generated task at the query
// boundary. A mixed batch can still move a visible task or change a rule.
export function onlyGeneratedOccurrences(changes: readonly RemoteEntityChange[]): boolean {
  return changes.length > 0 && changes.every(change => change.entityType === 'card'
    && change.operation === 'upsert' && change.generatedOccurrence === true)
}
