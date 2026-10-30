/** Tracks submitted writes, including failures that settle before a drain starts. */
export class WriteBarrier {
  private pending = new Set<Promise<unknown>>()
  private failures = new Map<unknown, unknown>()
  private latest = new Map<unknown, Promise<unknown>>()

  track<T>(write: Promise<T>, key: unknown = write): Promise<T> {
    return this.trackKeys(write, [key])
  }

  trackFields<T>(write: Promise<T>, entity: string, fields: string[]): Promise<T> {
    // Track each persisted field, not the shape of a particular patch. A
    // successful superset or several successful subsets can resolve a failure.
    return this.trackKeys(write, [...new Set(fields)].map((field) => JSON.stringify([entity, field])))
  }

  private trackKeys<T>(write: Promise<T>, keys: unknown[]): Promise<T> {
    this.pending.add(write)
    for (const key of keys) this.latest.set(key, write)
    void write.then(() => {
      for (const key of keys) if (this.latest.get(key) === write) this.failures.delete(key)
    }, (error) => {
      for (const key of keys) if (this.latest.get(key) === write) this.failures.set(key, error)
    }).finally(() => {
      this.pending.delete(write)
      for (const key of keys) if (this.latest.get(key) === write) this.latest.delete(key)
    })
    return write
  }

  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending])
    if (this.failures.size) throw new Error('Workspace writes have not been saved')
  }
}
