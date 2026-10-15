import type { SyncProviderType } from '../../shared/types'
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
  readonly type: SyncProviderType
  readonly deviceId: string
  createObjectStore(): ManagedSyncObjectStore
  formatLocation(): string
}

class S3SyncProviderAdapter implements SyncProviderAdapter {
  readonly type = 's3' as const
  readonly deviceId: string

  constructor(private readonly config: S3SyncConfig) {
    this.deviceId = config.deviceId
  }

  createObjectStore(): ManagedSyncObjectStore { return new S3ObjectStore(this.config) }

  formatLocation(): string {
    return `s3://${this.config.bucket}/${this.config.prefix.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '')
  }
}

export function createSyncProviderAdapter(config: Extract<SyncProviderConfig, { provider: 's3' }>): SyncProviderAdapter {
  switch (config.provider) {
    case 's3': return new S3SyncProviderAdapter(config)
  }
}
