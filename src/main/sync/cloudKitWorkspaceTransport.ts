import { createHash, randomBytes } from 'node:crypto'
import { backup, type DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../../application/sync/types'
import type { RemoteWorkspaceDescriptor } from './objectStoreSyncTransport'
import { CloudKitHelperClient } from './cloudKitHelperClient'
import { CloudKitSyncTransport, parseCloudKitCursor } from './cloudKitSyncTransport'

const LAST_CHECKPOINT_KEY = 'cloudkit_checkpoint_published_at'
const CHECKPOINT_PERIOD_MS = 7 * 24 * 60 * 60_000
const IMAGE_NAME = /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/
const IMAGE_REFERENCE = /yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))/g

/** Adds CloudKit CKAsset bootstrap/attachment handling around the ordinary
 * immutable entity transport. SQLite remains live only on the local device;
 * the uploaded database copy is exclusively a verified new-device bootstrap. */
export class CloudKitWorkspaceTransport implements SyncTransport {
  private nextCheckpointCheck = 0

  constructor(private readonly entities: CloudKitSyncTransport, private readonly helper: CloudKitHelperClient,
    private readonly target: DatabaseSync, private readonly deviceId: string,
    private readonly imageDirectory: string) {}

  prepare(workspaceId: string, workspaceName = ''): Promise<void> {
    return this.entities.prepare(workspaceId, workspaceName)
  }
  discoverWorkspaces(): Promise<RemoteWorkspaceDescriptor[]> { return this.entities.discoverWorkspaces() }
  hasRemoteData(workspaceId: string): Promise<boolean> { return this.entities.hasRemoteData(workspaceId) }
  deleteRemoteWorkspace(workspaceId: string, name = ''): Promise<void> {
    return this.entities.deleteRemoteWorkspace(workspaceId, name)
  }
  destroy(): void { this.entities.destroy() }

  async push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult> {
    for (const name of attachmentNames(operations.map((operation) => operation.payload))) {
      const path = join(this.imageDirectory, name)
      const bytes = await readFile(path)
      validateImage(name, bytes)
      await this.helper.uploadAttachment(identity.workspaceId, name, path, bytes.byteLength, name.slice(0, 64))
    }
    return this.entities.push(identity, operations)
  }

  async pull(identity: SyncIdentity, cursor: string | null, limit: number): Promise<SyncPullResult> {
    const result = await this.entities.pull(identity, cursor, limit)
    for (const name of attachmentNames(result.changes.map((change) => change.payload))) {
      const path = join(this.imageDirectory, name)
      try { await stat(path); continue } catch { /* download missing asset */ }
      await mkdir(this.imageDirectory, { recursive: true })
      if (!await this.helper.downloadAttachment(identity.workspaceId, name, path)) {
        throw new Error('A referenced note image is missing from iCloud')
      }
      validateImage(name, await readFile(path))
    }
    return result
  }

  async maintenance(identity: SyncIdentity): Promise<boolean> {
    if (Date.now() < this.nextCheckpointCheck) return false
    const last = this.target.prepare('SELECT value FROM metadata WHERE key=?').get(LAST_CHECKPOINT_KEY) as
      { value?: string } | undefined
    if (last?.value && Date.now() - Date.parse(last.value) < CHECKPOINT_PERIOD_MS) {
      this.nextCheckpointCheck = Date.now() + 60 * 60_000
      return false
    }
    if (this.target.prepare('SELECT 1 FROM sync_outbox WHERE synced_at IS NULL LIMIT 1').get()
      || this.target.prepare('SELECT 1 FROM sync_inbox WHERE applied_at IS NULL LIMIT 1').get()
      || !this.target.prepare("SELECT 1 FROM metadata WHERE key='sync_baseline_complete'").get()) return false
    const heads = await this.helper.listDeviceHeads(identity.workspaceId)
    const cursorRow = this.target.prepare("SELECT value FROM metadata WHERE key='sync_pull_cursor'").get() as
      { value?: string } | undefined
    const sequences = parseCloudKitCursor(cursorRow?.value || null).sequences
    if (heads.some((head) => head.deviceId !== this.deviceId
      && (sequences[head.deviceId] || 0) < head.latestSequence)) return false
    const through = Object.fromEntries(heads.map((head) => [head.deviceId, head.latestSequence]))
    const directory = await mkdtemp(join(tmpdir(), 'yishankanban-cloudkit-bootstrap-'))
    const path = join(directory, 'data.sqlite')
    const createdAt = new Date().toISOString()
    const checkpointId = `${Date.now()}_${this.deviceId}_${randomBytes(5).toString('hex')}`
    try {
      await backup(this.target, path)
      const bytes = await readFile(path)
      await this.helper.uploadBootstrap(identity.workspaceId, checkpointId, createdAt, path,
        bytes.byteLength, createHash('sha256').update(bytes).digest('hex'),
        Buffer.from(JSON.stringify(through), 'utf8').toString('base64'))
      this.target.prepare(`INSERT INTO metadata(key,value) VALUES (?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(LAST_CHECKPOINT_KEY, createdAt)
      this.nextCheckpointCheck = Date.now() + CHECKPOINT_PERIOD_MS
      return false
    } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined) }
  }
}

export async function downloadLatestCloudKitBootstrap(helper: CloudKitHelperClient,
  workspaceId: string): Promise<{ directoryPath: string; databasePath: string; createdAt: string;
    through: Record<string, number> } | null> {
  const directoryPath = await mkdtemp(join(tmpdir(), 'yishankanban-icloud-workspace-'))
  const databasePath = join(directoryPath, 'data.sqlite')
  try {
    const result = await helper.downloadBootstrap(workspaceId, databasePath)
    if (!result.found || !result.bootstrap) { await rm(directoryPath, { recursive: true, force: true }); return null }
    const bytes = await readFile(databasePath)
    if (bytes.byteLength !== result.bootstrap.byteLength
      || createHash('sha256').update(bytes).digest('hex') !== result.bootstrap.sha256) {
      throw new Error('The iCloud workspace snapshot did not pass integrity verification')
    }
    const through = JSON.parse(Buffer.from(result.bootstrap.throughData, 'base64').toString('utf8')) as unknown
    if (!through || typeof through !== 'object' || Array.isArray(through)
      || Object.entries(through).some(([id, value]) => !/^[a-zA-Z0-9_-]{1,128}$/.test(id)
        || !Number.isSafeInteger(value) || Number(value) < 0)) throw new Error('Invalid iCloud bootstrap cursor')
    return { directoryPath, databasePath, createdAt: result.bootstrap.createdAt,
      through: through as Record<string, number> }
  } catch (error) {
    await rm(directoryPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function downloadCloudKitReferencedImages(helper: CloudKitHelperClient, workspaceId: string,
  imageDirectory: string, values: unknown[]): Promise<void> {
  await mkdir(imageDirectory, { recursive: true })
  for (const name of attachmentNames(values)) {
    const path = join(imageDirectory, name)
    try { await stat(path); continue } catch { /* download missing asset */ }
    if (!await helper.downloadAttachment(workspaceId, name, path)) {
      throw new Error('A referenced note image is missing from iCloud')
    }
    validateImage(name, await readFile(path))
  }
}

function attachmentNames(values: unknown[]): string[] {
  const names = new Set<string>()
  for (const value of values) {
    let source: string
    try { source = typeof value === 'string' ? value : JSON.stringify(value) } catch { continue }
    for (const match of source.matchAll(IMAGE_REFERENCE)) if (IMAGE_NAME.test(match[1])) names.add(match[1])
  }
  return [...names]
}
function validateImage(name: string, bytes: Uint8Array): void {
  if (!IMAGE_NAME.test(name) || bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024
    || createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) {
    throw new Error('Invalid note image in iCloud sync')
  }
}
