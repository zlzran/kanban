import { permitsCloudSync, type CloudDestination, type CloudSubscription, type CredentialSource } from '../../application/sync/cloudAccess'
import type { SyncConnectionInfo } from '../../shared/types'
import type { SyncObjectStore } from './objectStore'
import type { SyncProviderConfig, S3SyncConfig } from './providerConfigStore'
import { S3ObjectStore } from './s3ObjectStore'

export interface ManagedSyncObjectStore extends SyncObjectStore {
  destroy(): void
}

/** Runtime boundary between the provider-neutral sync protocol and a concrete
 * storage service. A future WebDAV or other object-store implementation only
 * needs to add its config union member and adapter here. */
export interface SyncProviderAdapter {
  readonly type: CloudDestination['provider']
  readonly destination: CloudDestination
  subscribe?(workspaceId: string, onChange: () => void): () => void
  subscription(): CloudSubscription
  readonly deviceId: string
  createObjectStore(): ManagedSyncObjectStore
  describe(): SyncConnectionInfo
}

class S3SyncProviderAdapter implements SyncProviderAdapter {
  readonly type = 's3' as const
  readonly deviceId: string

  readonly destination: CloudDestination
  private readonly credentials: CredentialSource<Pick<S3SyncConfig, 'accessKeyId' | 'secretAccessKey' | 'sessionToken'>>
  subscription(): CloudSubscription { return 'none' }

  constructor(private readonly config: S3SyncConfig) {
    const { endpoint, bucket, prefix, accessKeyId, secretAccessKey, sessionToken } = config
    this.destination = { provider: 's3', endpoint, bucket, prefix }
    this.credentials = { resolve: async () => ({ accessKeyId, secretAccessKey, sessionToken }) }
    this.deviceId = config.deviceId
  }

  createObjectStore(): ManagedSyncObjectStore { return new S3ObjectStore(this.config, this.credentials) }

  describe(): SyncConnectionInfo {
    return { configured: true, provider: this.type, location: this.formatLocation(), details: safeS3Details(this.config) }
  }

  private formatLocation(): string {
    return `s3://${this.config.bucket}/${this.config.prefix.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '')
  }
}

export function createSyncProviderAdapter(config: SyncProviderConfig): SyncProviderAdapter {
  switch (config.provider) {
    case 's3': return new S3SyncProviderAdapter(config)
  }
}

function safeS3Details(config: S3SyncConfig): NonNullable<SyncConnectionInfo['details']> {
  if (config.provider !== 's3') throw new TypeError('S3 configuration expected')
  const suffix = config.accessKeyId.slice(-4)
  return { endpoint: config.endpoint, region: config.region, bucket: config.bucket, prefix: config.prefix,
    pathStyle: config.pathStyle, accessKeyIdHint: suffix ? `••••${suffix}` : '••••',
    hasSessionToken: Boolean(config.sessionToken) }
}

// Scope every operation to the connection that started it, including the
// completion of an in-flight read. A rejected write is never replayed here.
export function openCloudStore(adapter: SyncProviderAdapter, current: () => boolean): ManagedSyncObjectStore {
  let closed = false
  function validate(): void {
    if (closed || !current()) throw new Error('SYNC_WORKSPACE_CHANGED')
    if (!permitsCloudSync(adapter.destination, adapter.subscription())) throw new Error('SYNC_ACCESS_REQUIRED')
  }
  validate()
  const store = adapter.createObjectStore()
  async function run<T>(action: () => Promise<T>): Promise<T> {
    validate()
    const result = await action()
    validate()
    return result
  }
  return {
    list: (...args) => run(() => store.list(...args)),
    get: key => run(() => store.get(key)),
    put: (...args) => run(() => store.put(...args)),
    delete: key => run(() => store.delete(key)),
    destroy() {
      if (closed) return
      closed = true
      store.destroy()
    }
  }
}
