import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../../application/sync/types'
import type { SyncObjectStore } from './objectStore'

const IMAGE_NAME = /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/
const IMAGE_REFERENCE = /yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))/g
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** Adds content-addressed note images to a provider-neutral entity transport.
 * Only images referenced by the current bounded operation page are touched. */
export class AttachmentSyncTransport implements SyncTransport {
  constructor(private readonly entities: SyncTransport, private readonly objects: SyncObjectStore,
    private readonly imageDirectory: string) {}

  async push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult> {
    const names = attachmentNames(operations.map((operation) => operation.payload))
    for (const name of names) await this.upload(identity.workspaceId, name)
    return this.entities.push(identity, operations)
  }

  async pull(identity: SyncIdentity, cursor: string | null, limit: number): Promise<SyncPullResult> {
    const result = await this.entities.pull(identity, cursor, limit)
    const names = attachmentNames(result.changes.map((change) => change.payload))
    for (const name of names) await this.download(identity.workspaceId, name)
    return result
  }

  async acknowledgePull(identity: SyncIdentity, cursor: string): Promise<void> {
    await this.entities.acknowledgePull?.(identity, cursor)
  }

  async maintenance(identity: SyncIdentity): Promise<boolean> {
    return await this.entities.maintenance?.(identity) || false
  }

  private async upload(workspaceId: string, name: string): Promise<void> {
    const key = attachmentKey(workspaceId, name)
    const existing = await this.objects.get(key)
    if (existing) return validateImage(name, existing)
    const bytes = await readFile(join(this.imageDirectory, name))
    validateImage(name, bytes)
    try { await this.objects.put(key, bytes, { ifNoneMatch: '*' }) }
    catch (error) {
      if (!isAlreadyExists(error)) throw error
      const concurrent = await this.objects.get(key)
      if (!concurrent) throw error
      validateImage(name, concurrent)
    }
  }

  private async download(workspaceId: string, name: string): Promise<void> {
    await downloadWorkspaceImage(this.objects, workspaceId, this.imageDirectory, name)
  }
}

/** Restore referenced images before installing a new device's workspace. */
export async function downloadReferencedWorkspaceImages(objects: SyncObjectStore, workspaceId: string,
  imageDirectory: string, values: unknown[]): Promise<void> {
  for (const name of attachmentNames(values)) await downloadWorkspaceImage(objects, workspaceId, imageDirectory, name)
}

async function downloadWorkspaceImage(objects: SyncObjectStore, workspaceId: string,
  imageDirectory: string, name: string): Promise<void> {
  const destination = join(imageDirectory, name)
  try { validateImage(name, await readFile(destination)); return } catch { /* recover missing or corrupt data */ }
  const bytes = await objects.get(attachmentKey(workspaceId, name))
  if (!bytes) throw new Error('A referenced note image is missing from sync storage')
  validateImage(name, bytes)
  await mkdir(imageDirectory, { recursive: true })
  const temporary = join(imageDirectory, '.' + randomUUID() + '.tmp')
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temporary, destination)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

export function attachmentNames(values: unknown[]): string[] {
  const names = new Set<string>()
  for (const value of values) {
    const source = typeof value === 'string' ? value : JSON.stringify(value)
    if (!source) continue
    for (const match of source.matchAll(IMAGE_REFERENCE)) if (IMAGE_NAME.test(match[1])) names.add(match[1])
  }
  return [...names]
}
function attachmentKey(workspaceId: string, name: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(workspaceId) || !IMAGE_NAME.test(name)) throw new TypeError('Invalid attachment identity')
  return `yishankanban-sync/workspaces/${workspaceId}/assets/images/${name}`
}
function validateImage(name: string, bytes: Uint8Array): void {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('Invalid note image size')
  if (createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) throw new Error('Note image hash mismatch')
}
function isAlreadyExists(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const row = error as { code?: string; name?: string; $metadata?: { httpStatusCode?: number } }
  return row.code === 'EEXIST' || row.name === 'PreconditionFailed' || row.$metadata?.httpStatusCode === 412
}
