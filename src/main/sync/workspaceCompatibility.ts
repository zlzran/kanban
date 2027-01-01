import { workspaceSchemaVersion } from '../../application/kernel/generated/v1'
import type { SyncObjectStore } from './objectStore'

export function cloudProtocol(generation: string): number {
  if (generation.startsWith('slots2-log1-')) return 4
  return generation.startsWith('slots2-') ? 3 : 2
}

// Immutable per generation. A breaking schema change must cut over to a new
// generation via the existing protocol marker, never overwrite this object.
export async function checkCloudFormat(store: SyncObjectStore, workspaceId: string,
  generation: string | null, publish = false): Promise<void> {
  const safe = /^[a-zA-Z0-9_-]{1,128}$/
  if (!safe.test(workspaceId) || (generation !== null && !safe.test(generation))) throw new Error('SYNC_FORMAT_INVALID')
  const protocol = generation === null ? 1 : cloudProtocol(generation)
  const key = `yishankanban-sync/compatibility/${workspaceId}/${protocol}/${generation ?? 'legacy'}.json`
  const expected = { version: 1, workspaceId, generation: generation ?? 'legacy', protocol, schema: workspaceSchemaVersion }
  let bytes = await store.get(key)
  if (bytes === null) {
    if (!publish) return
    // Two devices may be the first publisher. Verify the winner after a race.
    try {
      await store.put(key, new TextEncoder().encode(JSON.stringify(expected)), { ifNoneMatch: '*' })
    } catch (error) {
      bytes = await store.get(key)
      if (bytes === null) throw error
    }
    bytes ??= await store.get(key)
  }
  if (!bytes || bytes.length > 4096) throw new Error('SYNC_FORMAT_INVALID')
  let actual
  try { actual = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw new Error('SYNC_FORMAT_INVALID') }
  if (actual?.workspaceId !== workspaceId || actual.generation !== expected.generation ||
      ![actual.version, actual.protocol, actual.schema].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('SYNC_FORMAT_INVALID')
  }
  if (actual.version > expected.version || actual.protocol > protocol || actual.schema > expected.schema) {
    throw new Error('SYNC_CLIENT_UPDATE_REQUIRED')
  }
  if (actual.protocol !== protocol || actual.schema !== expected.schema) throw new Error('SYNC_PEER_UPDATE_REQUIRED')
}
