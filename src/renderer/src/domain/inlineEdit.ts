export type InlineField = 'title' | 'content'
export type InlineRequest = Readonly<{ id: string; field: InlineField }>

// A page owns its requests. A request can precede the first render of a
// newly persisted card. Never discard it just because no row is mounted yet.
export function createInlineEditStore() {
  let current: InlineRequest | null = null
  const listeners = new Map<string | null, Set<() => void>>()
  function subscribe(id: string | null, listener: () => void): () => void {
    const group = listeners.get(id) ?? new Set<() => void>()
    listeners.set(id, group)
    group.add(listener)
    return () => {
      group.delete(listener)
      if (!group.size) listeners.delete(id)
    }
  }
  function publish(next: InlineRequest | null): void {
    const previous = current
    current = next
    const targets = new Set([previous?.id, next?.id, null])
    for (const id of targets) {
      if (id !== undefined) listeners.get(id)?.forEach(notify => notify())
    }
  }
  return {
    subscribe,
    snapshot: (id: string | null) => id === null || current?.id === id ? current : null,
    request: (id: string, field: InlineField) => publish({ id, field }),
    finish: (request: InlineRequest | null) => {
      if (request && current === request) publish(null)
    },
    clear: () => { if (current) publish(null) }
  }
}
