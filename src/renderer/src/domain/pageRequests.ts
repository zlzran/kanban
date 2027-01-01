/** A cursor belongs to a specific query lifetime, including A → B → A. */
export class PageRequests {
  private readonly scopes = new Map<string, { key: string; loading: boolean }>()

  matches(id: string, key: string): boolean {
    return this.scopes.get(id)?.key === key
  }

  start(id: string, key: string) {
    const previous = this.scopes.get(id)
    if (previous?.key === key && previous.loading) return null
    const scope = previous?.key === key ? previous : { key, loading: false }
    scope.loading = true
    this.scopes.set(id, scope)
    return {
      valid: () => this.scopes.get(id) === scope,
      finish: () => { scope.loading = false }
    }
  }

  invalidate(id: string): void {
    this.scopes.delete(id)
  }

  clear(): void {
    this.scopes.clear()
  }
}
