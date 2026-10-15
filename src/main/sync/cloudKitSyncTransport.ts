import { createHash } from 'node:crypto'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { RemoteSyncChange, SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../../application/sync/types'
import type { RemoteWorkspaceDescriptor } from './objectStoreSyncTransport'
import { CloudKitHelperClient, type CloudKitChangePack } from './cloudKitHelperClient'

interface ChangePack {
  version: 1
  workspaceId: string
  deviceId: string
  sequence: number
  createdAt: string
  operations: PackedOperation[]
}
interface CloudKitCursor { version: 1; token: string | null; sequences: Record<string, number> }
type PackedOperation = SyncOperation & { syncRevision: number }

const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/
const SYNC_ENTITY_TYPES = new Set<string>([
  'project', 'board', 'card', 'reminder_settings', 'card_relation', 'note_document', 'note_block', 'tag',
  'habit', 'habit_checkin', 'app_state', 'focus_record'
] satisfies SyncOperation['entityType'][])

/** CloudKit implementation of the same immutable change-pack protocol used by
 * S3. CloudKit remains transport only; SQLite and the shared sync application
 * layer retain authority over conflict handling and local transactions. */
export class CloudKitSyncTransport implements SyncTransport {
  constructor(private readonly helper: CloudKitHelperClient, private readonly deviceId: string) {
    assertSafeId(deviceId, 'device id')
  }

  async prepare(workspaceId: string, workspaceName = ''): Promise<void> {
    assertSafeId(workspaceId, 'workspace id')
    const duplicate = (await this.discoverWorkspaces()).find((workspace) => workspace.workspaceId !== workspaceId
      && normalizeName(workspace.name) === normalizeName(workspaceName || workspaceId))
    if (duplicate) throw new Error('REMOTE_WORKSPACE_NAME_CONFLICT')
    await this.helper.prepareWorkspace(workspaceId, workspaceName.trim().slice(0, 100) || workspaceId)
    await this.helper.ensureSubscription(workspaceId)
  }

  async discoverWorkspaces(): Promise<RemoteWorkspaceDescriptor[]> {
    return (await this.helper.listWorkspaces()).map((workspace) => ({
      workspaceId: workspace.id, name: workspace.name, updatedAt: workspace.updatedAt
    }))
  }

  async hasRemoteData(workspaceId: string): Promise<boolean> {
    assertSafeId(workspaceId, 'workspace id')
    return (await this.helper.listDeviceHeads(workspaceId))
      .some((head) => head.deviceId !== this.deviceId && head.latestSequence > 0)
  }

  async push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult> {
    assertSafeId(identity.workspaceId, 'workspace id')
    if (!operations.length) return { accepted: [], rejected: [] }
    const current = (await this.helper.listDeviceHeads(identity.workspaceId))
      .find((head) => head.deviceId === this.deviceId)?.latestSequence || 0
    const sequence = current + 1
    const createdAt = new Date().toISOString()
    const pack: ChangePack = {
      version: 1,
      workspaceId: identity.workspaceId,
      deviceId: this.deviceId,
      sequence,
      createdAt,
      operations: operations.map((operation, index) => ({ ...operation, deviceId: this.deviceId,
        syncRevision: Math.max(operation.baseRevision + 1, revisionFor(createdAt, index)) }))
    }
    const payload = Buffer.from(JSON.stringify(pack), 'utf8')
    const remotePack: CloudKitChangePack = {
      workspaceId: identity.workspaceId,
      deviceId: this.deviceId,
      sequence,
      createdAt,
      payloadBase64: payload.toString('base64'),
      sha256: createHash('sha256').update(payload).digest('hex')
    }
    await this.helper.commitChangePack(remotePack)
    return { accepted: pack.operations.map((operation) => ({ operationId: operation.operationId,
      serverRevision: operation.syncRevision })), rejected: [] }
  }

  async pull(identity: SyncIdentity, cursor: string | null, _limit: number): Promise<SyncPullResult> {
    assertSafeId(identity.workspaceId, 'workspace id')
    const position = parseCloudKitCursor(cursor)
    let token = position.token
    // A zone also contains metadata/head records. Consume those boundedly until
    // one foreign immutable pack is found, so the SQLite cursor never skips a
    // pack and one sync turn remains small.
    for (let inspected = 0; inspected < 100; inspected += 1) {
      const page = await this.helper.fetchChanges(identity.workspaceId, token, 1)
      token = page.tokenBase64
      const remote = page.packs.find((pack) => pack.deviceId !== this.deviceId
        && pack.sequence > (position.sequences[pack.deviceId] || 0))
      if (remote) {
        const pack = decodePack(remote, identity.workspaceId)
        position.sequences[pack.deviceId] = Math.max(position.sequences[pack.deviceId] || 0, pack.sequence)
        return { changes: pack.operations.map((operation) => toRemoteChange(pack, operation)),
          nextCursor: encodeCloudKitCursor(token, position.sequences), hasMore: page.moreComing }
      }
      if (!page.moreComing) return { changes: [], nextCursor: encodeCloudKitCursor(token, position.sequences), hasMore: false }
    }
    return { changes: [], nextCursor: encodeCloudKitCursor(token, position.sequences), hasMore: true }
  }

  async deleteRemoteWorkspace(workspaceId: string, _name = ''): Promise<void> {
    assertSafeId(workspaceId, 'workspace id')
    await this.helper.deleteWorkspace(workspaceId)
  }

  destroy(): void { this.helper.destroy() }
}

function decodePack(remote: CloudKitChangePack, workspaceId: string): ChangePack {
  const payload = Buffer.from(remote.payloadBase64, 'base64')
  if (createHash('sha256').update(payload).digest('hex') !== remote.sha256) throw new Error('Invalid iCloud sync pack')
  let value: unknown
  try { value = JSON.parse(payload.toString('utf8')) } catch { throw new Error('Invalid iCloud sync pack') }
  if (!isPack(value) || value.workspaceId !== workspaceId || value.deviceId !== remote.deviceId
    || value.sequence !== remote.sequence) throw new Error('Invalid iCloud sync pack')
  return value
}

function toRemoteChange(pack: ChangePack, operation: PackedOperation): RemoteSyncChange {
  return { changeId: operation.operationId, revision: operation.syncRevision,
    entityType: operation.entityType, entityId: operation.entityId, operation: operation.operation,
    payload: operation.payload, deviceId: pack.deviceId, changedAt: pack.createdAt,
    baseRevision: operation.baseRevision, entityVersion: operation.entityVersion }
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

function isOperation(value: unknown): value is PackedOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.operationId === 'string' && row.operationId.length <= 200
    && typeof row.entityType === 'string' && SYNC_ENTITY_TYPES.has(row.entityType)
    && typeof row.entityId === 'string' && row.entityId.length <= 200
    && (row.operation === 'upsert' || row.operation === 'patch' || row.operation === 'delete')
    && Boolean(row.payload) && typeof row.payload === 'object' && !Array.isArray(row.payload)
    && Number.isSafeInteger(row.baseRevision) && Number(row.baseRevision) >= 0
    && Number.isSafeInteger(row.entityVersion) && Number(row.entityVersion) >= 0
    && typeof row.deviceId === 'string' && SAFE_ID.test(row.deviceId)
    && Number.isSafeInteger(row.retryCount) && Number(row.retryCount) >= 0
    && Number.isSafeInteger(row.syncRevision) && Number(row.syncRevision) > 0
}

function revisionFor(createdAt: string, index: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Date.parse(createdAt) * 100 + index))
}
function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase()
}
export function parseCloudKitCursor(value: string | null): CloudKitCursor {
  if (!value) return { version: 1, token: null, sequences: {} }
  try {
    const row = JSON.parse(value) as Record<string, unknown>
    if (row.version !== 1 || (row.token !== null && typeof row.token !== 'string')
      || !row.sequences || typeof row.sequences !== 'object' || Array.isArray(row.sequences)) throw new Error()
    const sequences = Object.fromEntries(Object.entries(row.sequences as Record<string, unknown>)
      .filter(([id, sequence]) => SAFE_ID.test(id) && Number.isSafeInteger(sequence) && Number(sequence) >= 0)
      .map(([id, sequence]) => [id, Number(sequence)]))
    return { version: 1, token: row.token as string | null, sequences }
  } catch {
    // Compatibility with the first CloudKit development builds, which stored
    // the archived CKServerChangeToken directly.
    return { version: 1, token: value, sequences: {} }
  }
}
function encodeCloudKitCursor(token: string | null, sequences: Record<string, number>): string {
  return JSON.stringify({ version: 1, token, sequences } satisfies CloudKitCursor)
}
function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) throw new TypeError(`Invalid ${label}`)
}
