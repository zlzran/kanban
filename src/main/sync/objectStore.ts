import { createHash } from 'node:crypto'
export interface SyncObjectPage {
  keys: string[]
  nextCursor: string | null
}

/** Minimal capability set shared by local folders, S3 and future WebDAV. */
export interface SyncObjectStore {
  list(prefix: string, cursor?: string | null, limit?: number): Promise<SyncObjectPage>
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
  kind: 'list' | 'put' | 'get' | 'delete'
  key: string
  keys?: string[]
  body?: string
}
export type V2Step = { action: V2ObjectResult } | { reply: string } | { completion: string }

// Keep operation JSON opaque so numeric fields survive the JavaScript boundary.
export async function exchangeV2Objects(store: SyncObjectStore,
  kernel: Pick<import('../kernel/kernelHttpClient').KernelHttpClient, 'exchangeSyncV2'>,
  generation: string, request: string, workspaceId?: string,
  transfer?: (bytes: Uint8Array, upload: boolean) => Promise<void>, published?: () => Promise<void>): Promise<string> {
  const results: V2ObjectResult[] = []
  for (let i = 0; i < 8; i++) {
    const step = await kernel.exchangeSyncV2(generation, request, results, workspaceId)
    if (!step.ok) throw new Error('SYNC_V2_INVALID')
    if ('completion' in step.data && workspaceId) return step.data.completion
    if ('reply' in step.data && !workspaceId) return step.data.reply
    if (!('action' in step.data)) throw new Error('SYNC_V2_INVALID')
    const { kind, key, body } = step.data.action
    const result: V2ObjectResult = { kind, key }
    if (kind === 'list') {
      const keys: string[] = []
      const seen = new Set<string>()
      let cursor: string | null = null
      do {
        const page: SyncObjectPage = await store.list(key, cursor, 500)
        keys.push(...page.keys)
        cursor = page.nextCursor
        if (keys.length > 50000 || (cursor !== null && seen.has(cursor))) throw new Error('SYNC_V2_LIST')
        if (cursor !== null) seen.add(cursor)
      } while (cursor !== null)
      result.keys = keys
    } else if (kind === 'get') {
      const bytes = await store.get(key)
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
