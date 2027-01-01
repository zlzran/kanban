import { createHash } from 'node:crypto'
export interface SyncObjectPage {
  keys: string[]
  nextCursor: string | null
}

/** Minimal capability set shared by local folders, S3 and future WebDAV. */
export interface SyncObjectStore {
  list(prefix: string, cursor?: string | null, limit?: number, startAfter?: string): Promise<SyncObjectPage>
  get(key: string): Promise<Uint8Array | null>
  put(key: string, data: Uint8Array, options?: { ifNoneMatch?: '*' }): Promise<void>
  delete(key: string): Promise<void>
}

// Outside the v1 prefix so legacy cleanup cannot remove the cutover marker.
// Even a malformed marker must stop legacy publication.
export async function assertV1Open(store: SyncObjectStore, workspaceId: string): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(workspaceId)) throw new TypeError('Invalid workspace id')
  if (await store.get(`yishankanban-sync/protocols/${workspaceId}.json`) !== null) {
    throw new Error('SYNC_PROTOCOL_UPGRADE_REQUIRED')
  }
}

export interface V2ObjectResult {
  kind: 'list' | 'page' | 'end' | 'put' | 'get' | 'delete'
  key: string
  uploadCount?: number
  keys?: string[]
  body?: string
}
export type V2Step = { action: V2ObjectResult } | { reply: string } | { completion: string }

// Scoped to a single bounded pull. Never reuse a listing for a write or
// acknowledge completion against a cached listing.
export class V2PullWindow {
  prefix = ''
  keys: string[] = []
  ticket?: string
  reused = false
  private readonly pending = new Map<string, Promise<Uint8Array | null>>()

  async read(store: SyncObjectStore, key: string): Promise<Uint8Array | null> {
    const hit = this.pending.get(key)
    this.pending.delete(key)
    const index = this.keys.indexOf(key)
    const dir = key.slice(0, key.lastIndexOf('/') + 1)
    const current = hit ?? store.get(key)
    if (index >= 0) {
      for (const next of this.keys.slice(index + 1, index + 5)) {
        if (!next.startsWith(dir) || this.pending.size >= 6) break
        if (!this.pending.has(next) && /^\d{20}(?:~\d{20})?-[a-f0-9]{64}\.json$/.test(next.slice(dir.length))) {
          this.pending.set(next, store.get(next).catch(() => null))
        }
      }
    }
    return (await current) ?? (hit ? store.get(key) : null)
  }
}

// Log only a size threshold, at most once per process. Never log keys,
// workspace identity or contents. This warning must not block an exchange.
let warnedLargeListing = false

// Keep operation JSON opaque so numeric fields survive the JavaScript boundary.
export async function exchangeV2Objects(store: SyncObjectStore,
  kernel: Pick<import('../kernel/kernelHttpClient').KernelHttpClient, 'exchangeSyncV2'>,
  generation: string, request: string, workspaceId?: string,
  transfer?: (bytes: Uint8Array, upload: boolean) => Promise<void>, published?: () => Promise<void>, pull?: V2PullWindow): Promise<string> {
  const results: V2ObjectResult[] = []
  for (let i = 0; i < 8; i++) {
    const step = await kernel.exchangeSyncV2(generation, request, results, workspaceId)
    if (!step.ok) throw new Error('SYNC_V2_INVALID')
    if ('completion' in step.data && workspaceId) return step.data.completion
    if ('reply' in step.data && !workspaceId) return step.data.reply
    if (request === 'drain' || !('action' in step.data)) throw new Error('SYNC_V2_INVALID')
    const { kind, key, body } = step.data.action
    const result: V2ObjectResult = { kind, key }
    if (kind === 'list') {
      if (step.data.action.uploadCount !== undefined) result.uploadCount = step.data.action.uploadCount
      if (result.uploadCount !== 0) pull = undefined
      if (pull?.prefix === key) {
        pull.reused = true
        results.push({ ...result, keys: pull.keys, body: pull.ticket })
        continue
      }
      let keys: string[] = []
      const seen = new Set<string>()
      let cursor: string | null = null
      let startAfter: string | undefined
      let canSeek = true
      let scanned = 0
      do {
        let page: SyncObjectPage
        if (startAfter) {
          // A provider that ignores StartAfter must fall back to the
          // original continuation, never treat a partial page as EOF.
          const jump = await store.list(key, null, 500, startAfter).catch(() => null)
          if (jump?.keys[0]?.startsWith(startAfter)) page = jump
          else {
            canSeek = false
            page = await store.list(key, cursor, 500)
          }
          startAfter = undefined
        } else page = await store.list(key, cursor, 500)
        scanned += page.keys.length
        if (scanned >= 40000 && !warnedLargeListing) {
          warnedLargeListing = true
          console.warn('V2 stream listing reached 40000 keys')
        }
        keys.push(...page.keys)
        cursor = page.nextCursor
        if (cursor !== null && seen.has(cursor)) throw new Error('SYNC_V2_LIST')
        if (cursor !== null) seen.add(cursor)
        // Reduce ordered S3 pages in the shared Kernel. Keep the stateless
        // exchange API for old, small export/compatibility callers.
        if (workspaceId && ((keys.length >= 500 && cursor !== null) || (cursor === null && result.body))) {
          const pageStep = await kernel.exchangeSyncV2(generation, request,
            [{ ...result, kind: cursor === null ? 'end' : 'page', keys }], workspaceId)
          if (!pageStep.ok || !('action' in pageStep.data) || pageStep.data.action.key !== key ||
              pageStep.data.action.kind !== (cursor === null ? 'list' : 'page') || !pageStep.data.action.body) {
            throw new Error('SYNC_V2_LIST')
          }
          result.body = pageStep.data.action.body
          if (canSeek && cursor !== null) startAfter = pageStep.data.action.keys?.[0]
          keys = cursor === null ? pageStep.data.action.keys ?? [] : []
        }
      } while (cursor !== null)
      if (pull) {
        pull.prefix = key
        pull.ticket = result.body
        pull.keys = keys.sort()
      }
      result.keys = keys
    } else if (kind === 'get') {
      const bytes = await (pull ? pull.read(store, key) : store.get(key))
      if (!bytes || bytes.length > 8 * 1024 * 1024) throw new Error('SYNC_V2_OBJECT')
      if (!key.endsWith('-' + createHash('sha256').update(bytes).digest('hex') + '.json')) throw new Error('SYNC_V2_OBJECT')
      await transfer?.(bytes, false)
      result.body = Buffer.from(bytes).toString('base64')
    } else if (kind === 'delete') {
      const root = `yishankanban-sync/v2/${workspaceId}/${generation}/streams/`
      const dir = key.slice(0, key.lastIndexOf('/') + 1)
      if (!workspaceId || !key.startsWith(root) ||
          !/^[a-zA-Z0-9_-]{1,128}\/\d{20}(?:~\d{20})?-[a-f0-9]{64}\.json$/.test(key.slice(root.length)) ||
          !results[0]?.keys?.includes(key) ||
          !results.some(r => r.kind === 'get' && r.key !== key && r.key.startsWith(dir) && r.key.includes('~') && r.body)) {
        throw new Error('SYNC_V2_INVALID')
      }
      await store.delete(key)
    } else if (kind === 'put' && body) {
      const bytes = Buffer.from(body, 'base64')
      if (bytes.length > 8 * 1024 * 1024) throw new Error('SYNC_V2_OBJECT')
      await transfer?.(bytes, true)
      await store.put(key, bytes)
      await published?.()
    } else throw new Error('SYNC_V2_INVALID')
    results.push(result)
  }
  throw new Error('SYNC_V2_INVALID')
}
