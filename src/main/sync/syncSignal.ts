import { randomUUID } from 'node:crypto'
import type { SyncObjectStore } from './objectStore'

// A hint only. Never use a notification as a cursor or acknowledge a token
// sampled after the pull: another writer may have raced the last listing.
export class SyncSignal {
  private readonly key: string
  private checkedAt = -Infinity
  private consumed?: string
  private sampled?: string

  constructor(private readonly store: SyncObjectStore, workspaceId: string,
    private readonly pending: () => Promise<boolean>) {
    this.key = `yishankanban-sync/workspaces/${workspaceId}/signal.json`
  }

  async publish(): Promise<void> {
    try {
      await this.store.put(this.key, new TextEncoder().encode(JSON.stringify({ token: randomUUID() })))
    } catch { /* The data is durable. The five-minute sweep covers lost hints. */ }
  }

  async needsSync(periodic: boolean): Promise<boolean> {
    this.sampled = undefined
    try {
      const bytes = await this.store.get(this.key)
      this.sampled = bytes === null ? '' : new TextDecoder().decode(bytes)
    } catch { return true }
    return !periodic || this.sampled !== this.consumed ||
      Date.now() - this.checkedAt >= 300_000 || Date.now() < this.checkedAt || await this.pending()
  }

  completed(): void {
    this.consumed = this.sampled
    this.checkedAt = Date.now()
  }
}
