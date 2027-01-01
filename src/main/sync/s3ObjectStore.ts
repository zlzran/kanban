import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { SyncObjectPage, SyncObjectStore } from './objectStore'

export interface S3ObjectStoreOptions {
  endpoint: string
  region: string
  bucket: string
  prefix?: string
  pathStyle?: boolean
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export class S3ObjectStore implements SyncObjectStore {
  private readonly client: S3Client
  private readonly bucket: string
  private readonly prefix: string

  constructor(options: S3ObjectStoreOptions, source?: import('../../application/sync/cloudAccess').CredentialSource<
    Pick<S3ObjectStoreOptions, 'accessKeyId' | 'secretAccessKey' | 'sessionToken'>>) {
    if (!options.bucket.trim() || !options.region.trim() || !options.accessKeyId?.trim() || !options.secretAccessKey?.trim()) {
      throw new TypeError('Incomplete S3 sync configuration')
    }
    if (options.endpoint) validateEndpoint(options.endpoint)
    this.bucket = options.bucket.trim()
    this.prefix = normalizePrefix(options.prefix || '')
    this.client = new S3Client({
      region: options.region.trim(),
      ...(options.endpoint.trim() ? { endpoint: options.endpoint.trim().replace(/\/+$/, '') } : {}),
      forcePathStyle: Boolean(options.pathStyle),
      credentials: source ? () => source.resolve() : { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey,
        ...(options.sessionToken ? { sessionToken: options.sessionToken } : {}) }
    })
  }

  async list(prefix: string, cursor: string | null = null, limitValue = 200, startAfter?: string): Promise<SyncObjectPage> {
    const result = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket, Prefix: prefix.endsWith('/') ? this.key(prefix.slice(0, -1)) + '/' : this.key(prefix), ContinuationToken: cursor || undefined,
      StartAfter: startAfter ? this.key(startAfter) : undefined,
      MaxKeys: Math.min(1_000, Math.max(1, Math.floor(limitValue)))
    }))
    if (result.IsTruncated && !result.NextContinuationToken) throw new Error('SYNC_V2_LIST')
    const keys = (result.Contents || []).flatMap((item) => item.Key ? [this.unkey(item.Key)] : [])
    return { keys, nextCursor: result.IsTruncated ? result.NextContinuationToken || null : null }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(key) }))
      return result.Body ? await result.Body.transformToByteArray() : new Uint8Array()
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }

  async readVersion(key: string): Promise<{ bytes: Buffer; etag: string }> {
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(key) }))
    if (!result.Body || !result.ETag) throw new Error('SYNC_V2_INVALID')
    return { bytes: Buffer.from(await result.Body.transformToByteArray()), etag: result.ETag }
  }

  async put(key: string, data: Uint8Array, options?: { ifNoneMatch?: '*'; ifMatch?: string }): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.key(key), Body: data,
      ContentType: 'application/octet-stream', IfNoneMatch: options?.ifNoneMatch, IfMatch: options?.ifMatch }))
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.key(key) }))
  }

  destroy(): void { this.client.destroy() }

  private key(key: string): string { return `${this.prefix}${normalizeKey(key)}` }
  private unkey(key: string): string { return this.prefix && key.startsWith(this.prefix) ? key.slice(this.prefix.length) : key }
}

function normalizePrefix(value: string): string {
  const normalized = value.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  if (!normalized) return ''
  if (normalized.split('/').some((part) => part === '.' || part === '..' || !part)) throw new TypeError('Invalid S3 prefix')
  return `${normalized}/`
}
function normalizeKey(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!normalized || normalized.split('/').some((part) => part === '.' || part === '..' || !part)) throw new TypeError('Invalid object key')
  return normalized
}
function validateEndpoint(value: string): void {
  const url = new URL(value)
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new TypeError('S3 endpoint must use HTTPS')
  if (url.username || url.password || url.search || url.hash) throw new TypeError('Invalid S3 endpoint')
}
function isMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const row = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  return row.name === 'NoSuchKey' || row.name === 'NotFound' || row.$metadata?.httpStatusCode === 404
}
