import { checkCloudFormat, cloudProtocol } from './workspaceCompatibility'
import { assertV1Open } from './objectStore'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { publishableSQL } from '../storage/sharedPreferences'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../../application/sync/types'
import type { loadSyncEntityRows, SyncEntityCursor } from '../storage/syncBaseline'
import type { SyncObjectStore } from './objectStore'

interface BuildState {
  version: 1
  checkpointId: string
  createdAt: string
  cursor: SyncEntityCursor | null
  chunkCount: number
  entityCount: number
  through: Record<string, number>
}
interface DeviceManifest { version: 1; workspaceId: string; deviceId: string; latestSequence: number }
export interface CheckpointPublication extends Omit<BuildState, 'cursor' | 'version'> { deviceId: string }
export type CheckpointPage = ReturnType<typeof loadSyncEntityRows> & {
  deferred?: boolean
  objects?: { chunk?: string; manifest?: string; latest?: string }
}
interface BootstrapManifest {
  version: 1
  workspaceId: string
  checkpointId: string
  createdAt: string
  byteLength: number
  sha256: string
  chunkCount: number
  chunkBytes: number
  through: Record<string, number>
}
interface BootstrapPointer { version: 1; workspaceId: string; checkpointId: string; manifestKey: string; createdAt: string }

export interface DownloadedWorkspaceBootstrap {
  assertCurrent: () => Promise<void>
  directoryPath: string
  databasePath: string
  createdAt: string
  through: Record<string, number>
}

const BUILD_KEY = 'sync_checkpoint_build'
const LAST_KEY = 'sync_checkpoint_published_at'
const PERIOD_MS = 7 * 24 * 60 * 60_000
const BOOTSTRAP_CHUNK_BYTES = 4 * 1024 * 1024
const MAX_BOOTSTRAP_CHUNKS = 2_048
const MAX_BOOTSTRAP_BYTES = MAX_BOOTSTRAP_CHUNKS * BOOTSTRAP_CHUNK_BYTES
const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/
const encoder = new TextEncoder(), decoder = new TextDecoder()

/** Adds a resumable logical checkpoint publisher to an ordinary transport.
 * Each maintenance call uploads at most one bounded entity page. */
export class LogicalCheckpointTransport implements SyncTransport {
  private nextEligibilityCheck = 0

  constructor(private readonly entities: SyncTransport, private readonly objects: SyncObjectStore,
    private readonly target: DatabaseSync, private readonly deviceId: string,
    private readonly kernel: Pick<import('../kernel/kernelWriteRuntime').KernelWriteRuntime, 'checkpointPage' | 'exportBootstrap'>) {}

  push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult> {
    return this.entities.push(identity, operations)
  }
  pull(identity: SyncIdentity, cursor: string | null, limit: number): Promise<SyncPullResult> {
    return this.entities.pull(identity, cursor, limit)
  }
  acknowledgePull(identity: SyncIdentity, cursor: string): Promise<void> {
    return this.entities.acknowledgePull?.(identity, cursor) ?? Promise.resolve()
  }

  async maintenance(identity: SyncIdentity): Promise<boolean> {
    const state = this.readState()
    if (!state && Date.now() < this.nextEligibilityCheck) return false
    const active = state || await this.begin(identity)
    if (!active) return false
    const load = (cursor: SyncEntityCursor) => this.kernel.checkpointPage(identity.workspaceId, cursor, {
      deviceId: this.deviceId, checkpointId: active.checkpointId, createdAt: active.createdAt,
      through: active.through, chunkCount: active.chunkCount, entityCount: active.entityCount
    })
    let page = await load(active.cursor || { phase: 'project', lastId: '' })
    // Empty phases are advanced in the same bounded turn; one bounded query per phase.
    while (!page.rows.length && page.nextCursor) {
      active.cursor = page.nextCursor
      page = await load(active.cursor)
    }
    if (page.deferred) return false
    if (page.rows.length) {
      if (!page.objects?.chunk) throw new Error('Missing checkpoint chunk')
      await putImmutableVerified(this.objects, checkpointChunkKey(identity.workspaceId,
        active.checkpointId, active.chunkCount), encoder.encode(page.objects.chunk))
      active.chunkCount += 1
      active.entityCount += page.rows.length
    }
    active.cursor = page.nextCursor
    if (active.cursor) { this.writeState(active); return true }
    await this.finish(identity, active, page.objects)
    return false
  }

  private async begin(identity: SyncIdentity): Promise<BuildState | null> {
    const last = this.target.prepare('SELECT value FROM metadata WHERE key=?').get(LAST_KEY) as { value?: string } | undefined
    const bootstrap = await this.objects.get(`${workspacePrefix(identity.workspaceId)}/bootstrap/latest.json`)
    if (bootstrap && last?.value && Date.now() - Date.parse(last.value) < PERIOD_MS) {
      this.nextEligibilityCheck = Date.now() + 60 * 60_000
      return null
    }
    if (this.target.prepare(`SELECT 1 FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL} LIMIT 1`).get()
      || this.target.prepare('SELECT 1 FROM sync_inbox WHERE applied_at IS NULL LIMIT 1').get()
      || !this.target.prepare("SELECT 1 FROM metadata WHERE key='sync_baseline_complete'").get()) return null
    const through = await this.readSequenceVector(identity.workspaceId)
    if (!cursorCovers(this.readPullCursor(), through, this.deviceId)) return null
    const createdAt = new Date().toISOString()
    const state: BuildState = { version: 1,
      checkpointId: `${Date.now()}_${this.deviceId}_${randomBytes(5).toString('hex')}`,
      createdAt, cursor: { phase: 'project', lastId: '' }, chunkCount: 0, entityCount: 0, through }
    this.writeState(state)
    return state
  }

  private async finish(identity: SyncIdentity, state: BuildState, objects: CheckpointPage['objects']): Promise<void> {
    if (!objects?.manifest || !objects.latest) throw new Error('Missing checkpoint manifest')
    const completedAt = new Date().toISOString()
    const manifestKey = `${checkpointPrefix(identity.workspaceId, state.checkpointId)}/manifest.json`
    // A failed final publication restarts under a new ID. Never rewrite a manifest.
    this.target.prepare('DELETE FROM metadata WHERE key=?').run(BUILD_KEY)
    await putImmutableVerified(this.objects, manifestKey, encoder.encode(objects.manifest))
    await assertV1Open(this.objects, identity.workspaceId)
    await this.objects.put(`${workspacePrefix(identity.workspaceId)}/checkpoints/latest.json`, encoder.encode(objects.latest))
    await this.publishBootstrap(identity, state, completedAt)
    this.target.prepare(`INSERT INTO metadata(key,value) VALUES (?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(LAST_KEY, completedAt)
    this.nextEligibilityCheck = Date.now() + PERIOD_MS
  }

  /** Publish an internally consistent SQLite copy only as a new-device
   * bootstrap. Ordinary synchronization continues to use entity change packs. */
  private async publishBootstrap(identity: SyncIdentity, state: BuildState, createdAt: string): Promise<void> {
    const path = join(tmpdir(), `yishankanban-bootstrap-${process.pid}-${randomBytes(8).toString('hex')}.sqlite`)
    let allocated = false
    try {
      await this.kernel.exportBootstrap(identity.workspaceId, path)
      allocated = true
      const bytes = await readFile(path)
      const chunkCount = Math.ceil(bytes.byteLength / BOOTSTRAP_CHUNK_BYTES)
      for (let index = 0; index < chunkCount; index += 1) {
        const chunk = bytes.subarray(index * BOOTSTRAP_CHUNK_BYTES,
          Math.min(bytes.byteLength, (index + 1) * BOOTSTRAP_CHUNK_BYTES))
        await putImmutableVerified(this.objects,
          `${checkpointPrefix(identity.workspaceId, state.checkpointId)}/bootstrap/${String(index).padStart(8, '0')}.bin`, chunk)
      }
      const manifest: BootstrapManifest = {
        version: 1, workspaceId: identity.workspaceId, checkpointId: state.checkpointId, createdAt,
        byteLength: bytes.byteLength, sha256: digest(bytes), chunkCount,
        chunkBytes: BOOTSTRAP_CHUNK_BYTES, through: state.through
      }
      const manifestKey = `${checkpointPrefix(identity.workspaceId, state.checkpointId)}/bootstrap.json`
      await putImmutableVerified(this.objects, manifestKey, encodeJson(manifest))
      await assertV1Open(this.objects, identity.workspaceId)
      await this.objects.put(`${workspacePrefix(identity.workspaceId)}/bootstrap/latest.json`, encodeJson({
        version: 1, workspaceId: identity.workspaceId, checkpointId: state.checkpointId,
        manifestKey, createdAt
      }))
    } finally {
      if (allocated) await rm(path, { force: true }).catch(() => undefined)
    }
  }

  private readState(): BuildState | null {
    const row = this.target.prepare('SELECT value FROM metadata WHERE key=?').get(BUILD_KEY) as { value?: string } | undefined
    if (!row?.value) return null
    try { return parseState(JSON.parse(row.value)) } catch { this.target.prepare('DELETE FROM metadata WHERE key=?').run(BUILD_KEY); return null }
  }
  private writeState(state: BuildState): void {
    this.target.prepare(`INSERT INTO metadata(key,value) VALUES (?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(BUILD_KEY, JSON.stringify(state))
  }
  private readPullCursor(): Record<string, { sequence: number; offset: number }> {
    const row = this.target.prepare("SELECT value FROM metadata WHERE key='sync_pull_cursor'").get() as { value?: string } | undefined
    try { return row?.value ? JSON.parse(row.value) : {} } catch { return {} }
  }
  private async readSequenceVector(workspaceId: string): Promise<Record<string, number>> {
    const result: Record<string, number> = {}
    for (const key of await listAll(this.objects, `${workspacePrefix(workspaceId)}/manifests`)) {
      const bytes = await this.objects.get(key)
      if (!bytes) continue
      try {
        const row = JSON.parse(decoder.decode(bytes)) as DeviceManifest
        if (row.version === 1 && row.workspaceId === workspaceId && SAFE_ID.test(row.deviceId)
          && Number.isSafeInteger(row.latestSequence) && row.latestSequence >= 0) result[row.deviceId] = row.latestSequence
      } catch { /* invalid manifests are handled by ordinary pull */ }
    }
    return result
  }
}

/** Download and verify a complete workspace snapshot for first-device import.
 * The caller owns the returned temporary directory and must remove it after
 * the database and referenced assets have been installed. */
export async function bootstrapRoot(store: SyncObjectStore, id: string): Promise<string> {
  if (!SAFE_ID.test(id)) throw new Error('SYNC_V2_INVALID')
  const raw = await store.get(`yishankanban-sync/protocols/${id}.json`)
  if (!raw) {
    await checkCloudFormat(store, id, null)
    return workspacePrefix(id)
  }
  const marker = JSON.parse(decoder.decode(raw))
  if (marker?.version !== cloudProtocol(typeof marker?.generation === 'string' ? marker.generation : '') || marker.workspaceId !== id || typeof marker.generation !== 'string'
    || !SAFE_ID.test(marker.generation)) throw new Error('SYNC_V2_INVALID')
  await checkCloudFormat(store, id, marker.generation)
  return `yishankanban-sync/v2/${id}/${marker.generation}`
}

function verifyV2File(path: string, id: string, root: string): void {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const get = db.prepare('SELECT value FROM metadata WHERE key=?')
    if (get.get('sync_protocol')?.value !== (root.split('/').at(-1)?.startsWith('slots2-') ? '2.1' : '2') || get.get('workspace_sync_id')?.value !== id
      || get.get('sync_v2_generation')?.value !== root.split('/').at(-1)) throw new Error('SYNC_V2_INVALID')
  } finally { db.close() }
}

// Each generation has one immutable seed. Later edits travel in streams only.
export async function publishV2Bootstrap(store: SyncObjectStore, workspaceId: string, generation: string,
  prepare: (path: string) => Promise<void>): Promise<void> {
  const root = await bootstrapRoot(store, workspaceId)
  if (root !== `yishankanban-sync/v2/${workspaceId}/${generation}`) throw new Error('SYNC_V2_INVALID')
  const pointer = root + '/bootstrap/latest.json'
  if (await store.get(pointer)) return
  const dir = await mkdtemp(join(tmpdir(), 'ys-v2-seed-'))
  const path = join(dir, 'data.sqlite')
  const checkpointId = randomBytes(16).toString('hex')
  const prefix = root + '/checkpoints/' + checkpointId
  const keys: string[] = []
  let committing = false
  try {
    await prepare(path)
    verifyV2File(path, workspaceId, root)
    const file = await open(path, 'r')
    const hash = createHash('sha256')
    let byteLength = 0, chunkCount = 0
    try {
      const size = (await file.stat()).size
      if (!size || size > MAX_BOOTSTRAP_BYTES) throw new Error('SYNC_V2_INVALID')
      while (byteLength < size) {
        const chunk = Buffer.allocUnsafe(Math.min(BOOTSTRAP_CHUNK_BYTES, size - byteLength))
        const { bytesRead } = await file.read(chunk, 0, chunk.length, byteLength)
        if (bytesRead !== chunk.length) throw new Error('SYNC_V2_INVALID')
        const key = prefix + '/bootstrap/' + String(chunkCount).padStart(8, '0') + '.bin'
        keys.push(key)
        await putImmutableVerified(store, key, chunk)
        const check = await store.get(key)
        if (!check || !chunk.equals(check)) throw new Error('SYNC_V2_INVALID')
        hash.update(chunk)
        byteLength += chunk.length
        chunkCount++
      }
    } finally { await file.close() }
    const createdAt = new Date().toISOString()
    const manifestKey = prefix + '/bootstrap.json'
    const manifest = encodeJson({version: 1, workspaceId, checkpointId, createdAt, byteLength,
      chunkCount, chunkBytes: BOOTSTRAP_CHUNK_BYTES, through: {}, sha256: hash.digest('hex')})
    keys.push(manifestKey)
    await putImmutableVerified(store, manifestKey, manifest)
    const check = await store.get(manifestKey)
    if (!check || digest(check) !== digest(manifest) || await bootstrapRoot(store, workspaceId) !== root
      || await store.get(`yishankanban-sync/deleted-workspaces/${workspaceId}.json`)) throw new Error('SYNC_V2_INVALID')
    if (await store.get(pointer)) return
    committing = true
    try {
      await store.put(pointer, encodeJson({version: 1, workspaceId, checkpointId, createdAt, manifestKey}), {ifNoneMatch: '*'})
    } finally {
      // A timeout may follow a successful write. Never remove a possibly referenced seed.
      const saved = await store.get(pointer)
      if (saved && parseBootstrapPointer(saved, workspaceId).checkpointId !== checkpointId) committing = false
      if (!saved) throw new Error('SYNC_V2_INVALID')
    }
  } finally {
    if (!committing) for (const key of keys) await store.delete(key).catch(() => undefined)
    await rm(dir, {recursive: true, force: true})
  }
}

// Only a legacy workspace with no published seed can start from entity packs.
export async function assertEmptyBootstrapCurrent(objects: SyncObjectStore, workspaceId: string): Promise<void> {
  const legacy = workspacePrefix(workspaceId)
  if (await bootstrapRoot(objects, workspaceId) !== legacy
    || await objects.get(legacy + '/bootstrap/latest.json')
    || await bootstrapRoot(objects, workspaceId) !== legacy) throw new Error('SYNC_WORKSPACE_CHANGED')
}

export async function downloadLatestWorkspaceBootstrap(objects: SyncObjectStore,
  workspaceId: string, progress?: (value: import('../../shared/types').CloudImportProgress) => void): Promise<DownloadedWorkspaceBootstrap | null> {
  if (!SAFE_ID.test(workspaceId)) throw new TypeError('Invalid workspace id')
  const root = await bootstrapRoot(objects, workspaceId)
  const v2 = root !== workspacePrefix(workspaceId)
  const pointerBytes = await objects.get(`${root}/bootstrap/latest.json`)
  if (!pointerBytes && v2) throw new Error('SYNC_V2_SEED_PENDING')
  if (!pointerBytes) {
    if (await bootstrapRoot(objects, workspaceId) !== root) throw new Error('SYNC_V2_INVALID')
    return null
  }
  const pointer = parseBootstrapPointer(pointerBytes, workspaceId)
  const expectedPrefix = `${root}/checkpoints/${pointer.checkpointId}/`
  if (pointer.manifestKey !== expectedPrefix + 'bootstrap.json' || !pointer.manifestKey.endsWith('/bootstrap.json')) {
    throw new Error('Invalid bootstrap manifest location')
  }
  const manifestBytes = await objects.get(pointer.manifestKey)
  if (!manifestBytes) throw new Error('The remote workspace snapshot is incomplete')
  const manifest = parseBootstrapManifest(manifestBytes, workspaceId, pointer.checkpointId)
  const directoryPath = await mkdtemp(join(tmpdir(), 'yishankanban-remote-workspace-'))
  const databasePath = join(directoryPath, 'data.sqlite')
  const assertCurrent = async () => {
    if (await bootstrapRoot(objects, workspaceId) !== root) throw new Error('SYNC_V2_INVALID')
  }
  let handle: Awaited<ReturnType<typeof open>> | undefined
  const hash = createHash('sha256')
  let written = 0
  try {
    handle = await open(databasePath, 'wx', 0o600)
    progress?.({ stage: 'downloading', received: 0, total: manifest.byteLength })
    for (let index = 0; index < manifest.chunkCount; index += 1) {
      const key = `${root}/checkpoints/${manifest.checkpointId}/bootstrap/${String(index).padStart(8, '0')}.bin`
      const chunk = await objects.get(key)
      if (!chunk) throw new Error('The remote workspace snapshot is incomplete')
      const remaining = manifest.byteLength - written
      const expected = Math.min(manifest.chunkBytes, remaining)
      if (chunk.byteLength !== expected) throw new Error('The remote workspace snapshot has an invalid chunk')
      await handle.writeFile(chunk)
      hash.update(chunk)
      written += chunk.byteLength
      if (written < manifest.byteLength) progress?.({ stage: 'downloading', received: written, total: manifest.byteLength })
    }
    progress?.({ stage: 'verifying' })
    await handle.sync()
    await handle.close()
    handle = undefined
    if (written !== manifest.byteLength || hash.digest('hex') !== manifest.sha256) {
      throw new Error('The remote workspace snapshot did not pass integrity verification')
    }
    await assertCurrent()
    if (v2) {
      if (Object.keys(manifest.through).length) throw new Error('SYNC_V2_INVALID')
      verifyV2File(databasePath, workspaceId, root)
    }
    return { assertCurrent, directoryPath, databasePath, createdAt: manifest.createdAt, through: manifest.through }
  } catch (error) {
    // Windows may refuse to remove an incomplete database while it is open.
    await handle?.close().catch(() => undefined)
    await rm(directoryPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

function parseBootstrapPointer(bytes: Uint8Array, workspaceId: string): BootstrapPointer {
  const value = JSON.parse(decoder.decode(bytes)) as unknown
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid bootstrap pointer')
  const row = value as Record<string, unknown>
  if (row.version !== 1 || row.workspaceId !== workspaceId || typeof row.checkpointId !== 'string'
    || !SAFE_ID.test(row.checkpointId) || typeof row.manifestKey !== 'string'
    || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))) {
    throw new Error('Invalid bootstrap pointer')
  }
  return row as unknown as BootstrapPointer
}

function parseBootstrapManifest(bytes: Uint8Array, workspaceId: string, checkpointId: string): BootstrapManifest {
  const value = JSON.parse(decoder.decode(bytes)) as unknown
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid bootstrap manifest')
  const row = value as Record<string, unknown>
  if (row.version !== 1 || row.workspaceId !== workspaceId || row.checkpointId !== checkpointId
    || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))
    || !Number.isSafeInteger(row.byteLength) || Number(row.byteLength) <= 0 || Number(row.byteLength) > MAX_BOOTSTRAP_BYTES
    || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)
    || !Number.isSafeInteger(row.chunkCount) || Number(row.chunkCount) < 1 || Number(row.chunkCount) > MAX_BOOTSTRAP_CHUNKS
    || !Number.isSafeInteger(row.chunkBytes) || Number(row.chunkBytes) < 1 || Number(row.chunkBytes) > BOOTSTRAP_CHUNK_BYTES
    || Math.ceil(Number(row.byteLength) / Number(row.chunkBytes)) !== Number(row.chunkCount)) {
    throw new Error('Invalid bootstrap manifest')
  }
  const through = parseSequenceVector(row.through)
  return { version: 1, workspaceId, checkpointId, createdAt: row.createdAt, byteLength: Number(row.byteLength),
    sha256: row.sha256, chunkCount: Number(row.chunkCount), chunkBytes: Number(row.chunkBytes), through }
}

function parseSequenceVector(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid bootstrap sequence vector')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 2_000 || entries.some(([device, sequence]) => !SAFE_ID.test(device)
    || !Number.isSafeInteger(sequence) || Number(sequence) < 0)) throw new Error('Invalid bootstrap sequence vector')
  return Object.fromEntries(entries.map(([device, sequence]) => [device, Number(sequence)]))
}

function cursorCovers(cursor: Record<string, { sequence: number; offset: number }>, through: Record<string, number>, own: string): boolean {
  return Object.entries(through).every(([device, sequence]) => device === own
    || Number(cursor[device]?.sequence || 1) > sequence)
}
function parseState(value: unknown): BuildState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid checkpoint state')
  const row = value as BuildState
  if (row.version !== 1 || !SAFE_ID.test(row.checkpointId) || !Number.isFinite(Date.parse(row.createdAt))
    || !Number.isSafeInteger(row.chunkCount) || row.chunkCount < 0 || !Number.isSafeInteger(row.entityCount)
    || !row.through || typeof row.through !== 'object') throw new TypeError('Invalid checkpoint state')
  return row
}
function workspacePrefix(workspaceId: string): string { return `yishankanban-sync/workspaces/${workspaceId}` }
function checkpointPrefix(workspaceId: string, checkpointId: string): string {
  return `${workspacePrefix(workspaceId)}/checkpoints/${checkpointId}`
}
function checkpointChunkKey(workspaceId: string, checkpointId: string, index: number): string {
  return `${checkpointPrefix(workspaceId, checkpointId)}/chunks/${String(index).padStart(8, '0')}.json`
}
function encodeJson(value: unknown): Uint8Array { return encoder.encode(JSON.stringify(value)) }
async function putImmutableVerified(store: SyncObjectStore, key: string, bytes: Uint8Array): Promise<void> {
  try { await store.put(key, bytes, { ifNoneMatch: '*' }); return } catch (error) {
    const existing = await store.get(key)
    if (!existing || digest(existing) !== digest(bytes)) throw error
  }
}
function digest(value: Uint8Array): string { return createHash('sha256').update(value).digest('hex') }
async function listAll(store: SyncObjectStore, prefix: string): Promise<string[]> {
  const keys: string[] = []
  let cursor: string | null = null
  do {
    const page = await store.list(prefix, cursor, 200)
    keys.push(...page.keys)
    cursor = page.nextCursor
    if (keys.length > 2_000) throw new Error('Too many sync devices')
  } while (cursor)
  return keys
}
