import { checkCloudFormat } from './workspaceCompatibility'
import { sourceDevice } from '../../shared/workspaceOrigin'
import { assertV1Open } from './objectStore'
import { isDeepStrictEqual } from 'node:util'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { RemoteSyncChange, SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../../application/sync/types'
import type { SyncObjectStore } from './objectStore'

interface DeviceManifest { version: 1; workspaceId: string; deviceId: string; latestSequence: number; updatedAt: string }
interface DeviceCatalog { version: 1; deviceId: string; workspaces: RemoteWorkspaceDescriptor[] }
interface WorkspaceMetadata extends RemoteWorkspaceDescriptor { version: 1 }
interface DeletedWorkspace { version: 1; workspaceId: string; name: string; deletedAt: string; deletedBy: string }
export interface RemoteWorkspaceDescriptor { originDevice?: string; defaultWorkspace?: boolean; workspaceId: string; name: string; updatedAt: string }
interface ChangePack { version: 1; workspaceId: string; deviceId: string; sequence: number; createdAt: string; operations: PackedOperation[] }
interface DeviceCursor { sequence: number; offset: number }
interface DeviceAcknowledgement {
  version: 1
  workspaceId: string
  deviceId: string
  consumedThrough: Record<string, number>
  updatedAt: string
}
type PackedOperation = SyncOperation & { syncRevision: number }

const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/
const MAX_FILE_BYTES = 5_000_000
const encoder = new TextEncoder(), decoder = new TextDecoder()
const SYNC_ENTITY_TYPES = new Set<string>([
  'project', 'board', 'card', 'card_relation', 'note_document', 'note_block', 'tag',
  'habit', 'habit_checkin', 'app_state', 'focus_record', 'reminder_settings'
] satisfies SyncOperation['entityType'][])

/** Immutable-pack sync protocol shared by every object-store provider. */
export class ObjectStoreSyncTransport implements SyncTransport {
  private readonly store: SyncObjectStore
  private readonly deviceId: string

  constructor(store: SyncObjectStore, deviceId: string, private readonly published?: () => Promise<void>) {
    this.store = store
    this.deviceId = deviceId
    assertSafeId(deviceId, 'device id')
  }

  async prepare(workspaceId: string, workspaceName = '', originDevice?: string, defaultWorkspace?: boolean): Promise<void> {
    assertSafeId(workspaceId, 'workspace id')
    await this.assertWorkspaceActive(workspaceId)
    await this.store.list(`${workspacePrefix(workspaceId)}/manifests`, null, 1)
    await this.publishCatalog(workspaceId, workspaceName, originDevice, defaultWorkspace)
  }

  async publishCatalog(workspaceId: string, workspaceName: string, originDevice?: string, defaultWorkspace?: boolean): Promise<void> {
    assertSafeId(workspaceId, 'workspace id')
    // Names are display labels. Only workspaceId identifies a remote workspace.
    const metadataKey = `${workspacePrefix(workspaceId)}/metadata.json`
    const previousMetadata = await readJson<WorkspaceMetadata>(this.store, metadataKey, isWorkspaceMetadata)
    const key = `yishankanban-sync/catalog/${this.deviceId}.json`
    const current = await readJson<DeviceCatalog>(this.store, key, isCatalog)
    const creator = sourceDevice(previousMetadata?.originDevice) ?? sourceDevice(originDevice)
    defaultWorkspace ??= previousMetadata?.defaultWorkspace
    const entry = { workspaceId, ...(creator ? { originDevice: creator } : {}),
      ...(defaultWorkspace === undefined ? {} : { defaultWorkspace }), name: workspaceName.trim().slice(0, 100) || workspaceId, updatedAt: new Date().toISOString() }
    if (!previousMetadata || previousMetadata.name !== entry.name || previousMetadata.originDevice !== creator || previousMetadata.defaultWorkspace !== defaultWorkspace) {
      await writeJson(this.store, metadataKey, { version: 1, ...entry } satisfies WorkspaceMetadata)
    }
    const workspaces = [...(current?.workspaces || []).filter((item) => item.workspaceId !== workspaceId), entry]
      .sort((left, right) => left.workspaceId.localeCompare(right.workspaceId)).slice(0, 500)
    await writeJson(this.store, key, { version: 1, deviceId: this.deviceId, workspaces } satisfies DeviceCatalog)
  }

  async discoverWorkspaces(): Promise<RemoteWorkspaceDescriptor[]> {
    const deleted = await this.deletedWorkspaceIds()
    const latest = new Map<string, RemoteWorkspaceDescriptor>()
    for (const key of await listAll(this.store, 'yishankanban-sync/catalog')) {
      const catalog = await readJson<DeviceCatalog>(this.store, key, isCatalog)
      for (const workspace of catalog?.workspaces || []) {
        if (deleted.has(workspace.workspaceId)) continue
        const existing = latest.get(workspace.workspaceId)
        const newest = existing && existing.updatedAt >= workspace.updatedAt ? existing : workspace
        const creator = sourceDevice(newest.originDevice) ?? existing?.originDevice ?? sourceDevice(workspace.originDevice)
        const entry = { ...newest }
        if (creator) entry.originDevice = creator
        else delete entry.originDevice
        if (typeof entry.defaultWorkspace !== 'boolean') delete entry.defaultWorkspace
        latest.set(workspace.workspaceId, entry)
      }
    }
    // Older clients could upload workspace data without successfully
    // publishing a device catalog entry. Recover those spaces directly from
    // their object prefixes so removing the local registration makes them
    // importable again instead of leaving them invisible forever.
    const workspaceIds = await discoverWorkspaceIds(this.store)
    for (const workspaceId of [...workspaceIds].slice(0, 500)) {
      if (deleted.has(workspaceId)) continue
      if (latest.has(workspaceId)) continue
      const metadata = await readJson<WorkspaceMetadata>(this.store,
        `${workspacePrefix(workspaceId)}/metadata.json`, isWorkspaceMetadata)
      latest.set(workspaceId, metadata
        ? { workspaceId, name: metadata.name, updatedAt: metadata.updatedAt, originDevice: sourceDevice(metadata.originDevice), defaultWorkspace: metadata.defaultWorkspace === true }
        : { workspaceId, name: workspaceId, updatedAt: new Date(0).toISOString() })
    }
    return [...latest.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async hasRemoteData(workspaceId: string): Promise<boolean> {
    assertSafeId(workspaceId, 'workspace id')
    await this.assertWorkspaceActive(workspaceId)
    const keys = await listAll(this.store, `${workspacePrefix(workspaceId)}/manifests`)
    return keys.some((key) => !key.endsWith(`/${this.deviceId}.json`))
  }

  async push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult> {
    assertSafeId(identity.workspaceId, 'workspace id')
    await this.assertWorkspaceActive(identity.workspaceId)
    if (!operations.length) return { accepted: [], rejected: [] }
    const prefix = workspacePrefix(identity.workspaceId)
    const manifestKey = `${prefix}/manifests/${this.deviceId}.json`
    const current = await readJson<DeviceManifest>(this.store, manifestKey, isManifest)
    const sequence = (current?.latestSequence || 0) + 1
    const createdAt = new Date().toISOString()
    let pack: ChangePack = {
      version: 1, workspaceId: identity.workspaceId, deviceId: this.deviceId, sequence, createdAt,
      operations: operations.map((operation, index) => ({ ...operation, deviceId: this.deviceId,
        syncRevision: Math.max(operation.baseRevision + 1, revisionFor(createdAt, index)) }))
    }
    const key = `${prefix}/changes/${this.deviceId}/${packName(sequence)}`
    try {
      await writeJson(this.store, key, pack, true)
    } catch (error) {
      // A previous attempt may have committed the pack but missed its manifest.
      const saved = await readJson<ChangePack>(this.store, key, isPack)
      if (!saved || saved.workspaceId !== identity.workspaceId || saved.deviceId !== this.deviceId ||
          saved.sequence !== sequence || !saved.operations.length ||
          !saved.operations.every((op, index) => {
            const candidate = pack.operations[index]
            return candidate && op.syncRevision > candidate.baseRevision && isDeepStrictEqual(op,
              JSON.parse(JSON.stringify({ ...candidate, retryCount: op.retryCount, syncRevision: op.syncRevision })))
          })) throw error
      pack = saved
    }
    await assertV1Open(this.store, identity.workspaceId)
    await writeJson(this.store, manifestKey, { version: 1, workspaceId: identity.workspaceId,
      deviceId: this.deviceId, latestSequence: sequence, updatedAt: pack.createdAt } satisfies DeviceManifest)
    await this.published?.()
    return { accepted: pack.operations.map((operation) => ({ operationId: operation.operationId,
      serverRevision: operation.syncRevision })), rejected: [] }
  }

  async pull(identity: SyncIdentity, cursor: string | null, limitValue: number): Promise<SyncPullResult> {
    assertSafeId(identity.workspaceId, 'workspace id')
    await this.assertWorkspaceActive(identity.workspaceId)
    const limit = Math.min(500, Math.max(1, Math.floor(limitValue)))
    const prefix = workspacePrefix(identity.workspaceId)
    const cursorByDevice = parseCursor(cursor)
    const manifests: DeviceManifest[] = []
    for (const key of (await listAll(this.store, `${prefix}/manifests`)).sort()) {
      if (!key.endsWith('.json')) continue
      const manifest = await readJson<DeviceManifest>(this.store, key, isManifest)
      if (manifest && manifest.workspaceId === identity.workspaceId && manifest.deviceId !== this.deviceId) manifests.push(manifest)
    }
    const changes: RemoteSyncChange[] = []
    let progressed = false
    outer: for (const manifest of manifests) {
      const position = cursorByDevice[manifest.deviceId] || { sequence: 1, offset: 0 }
      let sequence = position.sequence, offset = position.offset
      while (sequence <= manifest.latestSequence) {
        const pack = await readJson<ChangePack>(this.store,
          `${prefix}/changes/${manifest.deviceId}/${packName(sequence)}`, isPack)
        if (!pack || pack.workspaceId !== identity.workspaceId || pack.deviceId !== manifest.deviceId || pack.sequence !== sequence) {
          throw new Error('A shared sync pack is not available yet')
        }
        for (let index = offset; index < pack.operations.length && changes.length < limit; index += 1) {
          const operation = pack.operations[index]
          changes.push({ changeId: operation.operationId, revision: operation.syncRevision,
            entityType: operation.entityType, entityId: operation.entityId, operation: operation.operation,
            payload: operation.payload, deviceId: pack.deviceId, changedAt: pack.createdAt,
            baseRevision: operation.baseRevision, entityVersion: operation.entityVersion })
          offset = index + 1
          progressed = true
        }
        if (offset >= pack.operations.length) { sequence += 1; offset = 0; progressed = true }
        cursorByDevice[manifest.deviceId] = { sequence, offset }
        if (changes.length >= limit) break outer
      }
    }
    const hasMore = manifests.some((manifest) => (cursorByDevice[manifest.deviceId]?.sequence || 1) <= manifest.latestSequence)
    return { changes, nextCursor: progressed ? JSON.stringify(cursorByDevice) : cursor, hasMore }
  }

  /** Publish only fully consumed immutable packs. A partially consumed pack is
   * deliberately excluded until its final operation is durable locally. */
  async acknowledgePull(identity: SyncIdentity, cursor: string): Promise<void> {
    assertSafeId(identity.workspaceId, 'workspace id')
    await this.assertWorkspaceActive(identity.workspaceId)
    const parsed = parseCursor(cursor)
    const key = `${workspacePrefix(identity.workspaceId)}/acknowledgements/${this.deviceId}.json`
    const previous = await readJson<DeviceAcknowledgement>(this.store, key, isAcknowledgement)
    const consumedThrough = { ...(previous?.workspaceId === identity.workspaceId
      && previous.deviceId === this.deviceId ? previous.consumedThrough : {}) }
    for (const [sourceDevice, position] of Object.entries(parsed)
      .filter(([sourceDevice]) => sourceDevice !== this.deviceId)
    ) consumedThrough[sourceDevice] = Math.max(consumedThrough[sourceDevice] || 0, position.sequence - 1)
    if (previous?.workspaceId === identity.workspaceId && previous.deviceId === this.deviceId
      && sameSequenceMap(previous.consumedThrough, consumedThrough)) return
    const acknowledgement: DeviceAcknowledgement = {
      version: 1,
      workspaceId: identity.workspaceId,
      deviceId: this.deviceId,
      consumedThrough,
      updatedAt: new Date().toISOString()
    }
    await writeJson(this.store, key, acknowledgement)
  }

  /** Delete the shared copy without touching any device's local database.
   * The marker deliberately lives outside the workspace prefix: it is written
   * first and remains after object cleanup so stale clients cannot recreate the
   * workspace by uploading old packs. */
  async deleteRemoteWorkspace(workspaceId: string, name: string): Promise<void> {
    assertSafeId(workspaceId, 'workspace id')
    await assertV1Open(this.store, workspaceId)
    const deletedAt = new Date().toISOString()
    await writeJson(this.store, deletedWorkspaceKey(workspaceId), {
      version: 1, workspaceId, name: name.trim().slice(0, 100) || workspaceId,
      deletedAt, deletedBy: this.deviceId
    } satisfies DeletedWorkspace)
    const prefix = `${workspacePrefix(workspaceId)}/`
    let deletedCount = 0
    while (true) {
      const page = await this.store.list(prefix, null, 500)
      if (!page.keys.length) break
      for (const key of page.keys) await this.store.delete(key)
      deletedCount += page.keys.length
      if (deletedCount > 100_000) throw new Error('Remote workspace contains too many objects')
    }
  }

  private async assertWorkspaceActive(workspaceId: string): Promise<void> {
    const [marker] = await Promise.all([readJson<DeletedWorkspace>(this.store, deletedWorkspaceKey(workspaceId), isDeletedWorkspace), assertV1Open(this.store, workspaceId)])
    if (marker) throw new Error('REMOTE_WORKSPACE_DELETED')
    await checkCloudFormat(this.store, workspaceId, null, true)
  }

  private async deletedWorkspaceIds(): Promise<Set<string>> {
    const ids = new Set<string>()
    for (const key of await listAll(this.store, 'yishankanban-sync/deleted-workspaces')) {
      const marker = await readJson<DeletedWorkspace>(this.store, key, isDeletedWorkspace)
      if (marker) ids.add(marker.workspaceId)
    }
    return ids
  }
}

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
async function discoverWorkspaceIds(store: SyncObjectStore): Promise<Set<string>> {
  const workspaceIds = new Set<string>()
  let cursor: string | null = null
  let inspected = 0
  do {
    const page = await store.list('yishankanban-sync/workspaces', cursor, 1_000)
    for (const key of page.keys) {
      const match = /^yishankanban-sync\/workspaces\/([a-zA-Z0-9_-]{1,128})\//.exec(key)
      if (match) workspaceIds.add(match[1])
    }
    inspected += page.keys.length
    cursor = page.nextCursor
    if (workspaceIds.size > 500 || inspected > 100_000) throw new Error('Too many remote sync objects')
  } while (cursor)
  return workspaceIds
}

function workspacePrefix(id: string): string { return `yishankanban-sync/workspaces/${id}` }
function deletedWorkspaceKey(id: string): string { return `yishankanban-sync/deleted-workspaces/${id}.json` }
function assertSafeId(value: string, label: string): void { if (!SAFE_ID.test(value)) throw new TypeError(`Invalid ${label}`) }
function packName(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new TypeError('Invalid sync sequence')
  return `${String(sequence).padStart(16, '0')}.json`
}
function revisionFor(createdAt: string, index: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Date.parse(createdAt) * 100 + index))
}
function parseCursor(value: string | null): Record<string, DeviceCursor> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, raw]) => {
      if (!SAFE_ID.test(key)) return []
      if (Number.isSafeInteger(raw) && Number(raw) >= 0) return [[key, { sequence: Number(raw) + 1, offset: 0 }]]
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
      const row = raw as Record<string, unknown>
      return Number.isSafeInteger(row.sequence) && Number(row.sequence) >= 1
        && Number.isSafeInteger(row.offset) && Number(row.offset) >= 0
        ? [[key, { sequence: Number(row.sequence), offset: Number(row.offset) }]] : []
    }))
  } catch { return {} }
}
async function writeJson(store: SyncObjectStore, key: string, value: unknown, immutable = false): Promise<void> {
  const body = encoder.encode(JSON.stringify(value))
  if (body.byteLength > MAX_FILE_BYTES) throw new Error('Sync object is too large')
  await store.put(key, body, immutable ? { ifNoneMatch: '*' } : undefined)
}
async function readJson<T>(store: SyncObjectStore, key: string, validate: (value: unknown) => value is T): Promise<T | null> {
  const body = await store.get(key)
  if (!body) return null
  if (body.byteLength > MAX_FILE_BYTES) throw new Error('Sync object is too large')
  const parsed = JSON.parse(decoder.decode(body)) as unknown
  if (!validate(parsed)) throw new Error('Invalid sync object')
  return parsed
}
function isManifest(value: unknown): value is DeviceManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return row.version === 1 && typeof row.workspaceId === 'string' && SAFE_ID.test(row.workspaceId)
    && typeof row.deviceId === 'string' && SAFE_ID.test(row.deviceId)
    && Number.isSafeInteger(row.latestSequence) && Number(row.latestSequence) >= 0 && typeof row.updatedAt === 'string'
}
function isPack(value: unknown): value is ChangePack {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return row.version === 1 && typeof row.workspaceId === 'string' && SAFE_ID.test(row.workspaceId)
    && typeof row.deviceId === 'string' && SAFE_ID.test(row.deviceId)
    && Number.isSafeInteger(row.sequence) && Number(row.sequence) > 0
    && typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt))
    && Array.isArray(row.operations) && row.operations.length <= 500 && row.operations.every(isOperation)
}
function isCatalog(value: unknown): value is DeviceCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return row.version === 1 && typeof row.deviceId === 'string' && SAFE_ID.test(row.deviceId)
    && Array.isArray(row.workspaces) && row.workspaces.length <= 500 && row.workspaces.every((workspace) => {
      if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) return false
      const item = workspace as Record<string, unknown>
      return typeof item.workspaceId === 'string' && SAFE_ID.test(item.workspaceId)
        && typeof item.name === 'string' && item.name.length <= 100
        && typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt))
    })
}
function isWorkspaceMetadata(value: unknown): value is WorkspaceMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return row.version === 1 && typeof row.workspaceId === 'string' && SAFE_ID.test(row.workspaceId)
    && typeof row.name === 'string' && row.name.length <= 100
    && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt))
}
function isDeletedWorkspace(value: unknown): value is DeletedWorkspace {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return row.version === 1 && typeof row.workspaceId === 'string' && SAFE_ID.test(row.workspaceId)
    && typeof row.name === 'string' && row.name.length <= 100
    && typeof row.deletedAt === 'string' && Number.isFinite(Date.parse(row.deletedAt))
    && typeof row.deletedBy === 'string' && SAFE_ID.test(row.deletedBy)
}
function isAcknowledgement(value: unknown): value is DeviceAcknowledgement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (row.version !== 1 || typeof row.workspaceId !== 'string' || !SAFE_ID.test(row.workspaceId)
    || typeof row.deviceId !== 'string' || !SAFE_ID.test(row.deviceId)
    || typeof row.updatedAt !== 'string' || !Number.isFinite(Date.parse(row.updatedAt))
    || !row.consumedThrough || typeof row.consumedThrough !== 'object' || Array.isArray(row.consumedThrough)) return false
  const entries = Object.entries(row.consumedThrough as Record<string, unknown>)
  return entries.length <= 2_000 && entries.every(([deviceId, sequence]) => SAFE_ID.test(deviceId)
    && Number.isSafeInteger(sequence) && Number(sequence) >= 0)
}
function sameSequenceMap(left: Record<string, number>, right: Record<string, number>): boolean {
  const leftKeys = Object.keys(left), rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key])
}
function isOperation(value: unknown): value is PackedOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.operationId === 'string' && row.operationId.length <= 200
    && SYNC_ENTITY_TYPES.has(String(row.entityType))
    && typeof row.entityId === 'string' && row.entityId.length <= 500
    && ['upsert', 'patch', 'delete'].includes(String(row.operation))
    && Boolean(row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload))
    && Number.isSafeInteger(row.baseRevision) && Number.isSafeInteger(row.entityVersion)
    && typeof row.deviceId === 'string' && Number.isSafeInteger(row.retryCount)
    && Number.isSafeInteger(row.syncRevision) && Number(row.syncRevision) > 0
}
