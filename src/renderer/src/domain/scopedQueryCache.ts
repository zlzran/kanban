// A slot is a revision token. Invalidation replaces it even if a previous
// read is still running; completion can only populate its own live slot.
type Slot<T> = { ready: boolean; value?: T; flight?: Promise<void> }

export function createScopedQueryCache<T>(capacity: number, load: (ids: string[], idle: boolean) => Promise<Record<string, T>>) {
  const slots = new Map<string, Slot<T>>()
  let visible = new Set<string>()
  const trim = () => {
    if (slots.size <= capacity) return
    for (const id of slots.keys()) {
      if (!visible.has(id)) slots.delete(id)
      if (slots.size <= capacity) break
    }
  }
  function select(ids: readonly string[]) {
    visible = new Set(ids)
    for (const id of visible) {
      const slot = slots.get(id) ?? { ready: false }
      slots.delete(id)
      slots.set(id, slot)
    }
    trim()
  }
  function invalidate(ids: Iterable<string>) {
    for (const id of ids) if (slots.has(id)) slots.set(id, { ready: false })
  }
  function remember(id: string) {
    if (!slots.has(id)) slots.set(id, { ready: false })
    trim()
  }
  function snapshot(ids: readonly string[]): Record<string, T> | null {
    const result: Array<[string, T]> = []
    for (const id of ids) {
      const slot = slots.get(id)
      if (!slot?.ready) return null
      if (slot.value !== undefined) result.push([id, slot.value])
    }
    return Object.fromEntries(result)
  }
  async function read(ids: readonly string[], idle = false) {
    const missing = new Map<string, Slot<T>>()
    const waits = new Set<Promise<void>>()
    for (const id of ids) {
      const slot = slots.get(id)
      if (!slot || slot.ready) continue
      if (slot.flight) waits.add(slot.flight)
      else missing.set(id, slot)
    }
    if (missing.size) {
      const flight = Promise.resolve().then(async () => {
        const keys = [...missing.keys()].filter(id => slots.get(id) === missing.get(id))
        if (!keys.length) return
        const data = await load(keys, idle && keys.every(id => !visible.has(id)))
        for (const id of keys) {
          const slot = missing.get(id)!
          if (slots.get(id) !== slot) continue
          slot.value = Object.prototype.hasOwnProperty.call(data, id) ? data[id] : undefined
          slot.ready = true
        }
      }).finally(() => {
        for (const slot of missing.values()) delete slot.flight
      })
      for (const slot of missing.values()) slot.flight = flight
      waits.add(flight)
    }
    await Promise.all(waits)
  }
  function warmCandidates(limit: number) {
    return [...slots].reverse().filter(([id, slot]) =>
      !visible.has(id) && !slot.ready && !slot.flight).slice(0, limit).map(([id]) => id)
  }
  return {
    select, read, snapshot, invalidate, warmCandidates, remember,
    ids: () => new Set(slots.keys()),
    clear: () => { slots.clear(); visible.clear() }
  }
}
