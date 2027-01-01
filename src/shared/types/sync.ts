export interface SyncStatusSummary {
  configured: boolean
  pendingUploadCount: number
  downloadedPendingCount: number
  unresolvedConflictCount: number
  retryingCount: number
  lastError: string | null
  lastCheckedAt: string | null
}

/** Live state of the current workspace's background sync runtime. */
export type SyncRuntimeState = 'idle' | 'syncing' | 'success' | 'failed'

/** Stable discriminator for pluggable sync backends. Extend this union when a
 * new provider adapter is shipped; persisted provider records already carry
 * the same discriminator. */
export type SyncProviderType = 's3'

export interface S3SyncConnectionDetails {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  pathStyle: boolean
  /** Masked display value only. The real access key never crosses IPC. */
  accessKeyIdHint: string
  hasSessionToken: boolean
}

export interface SyncConnectionInfo {
  suggestedDefault?: RemoteSyncWorkspace
  configured: boolean
  provider: SyncProviderType | null
  /** Safe display location; credentials and bookmarks never cross IPC. */
  location: string
  details?: S3SyncConnectionDetails
}

export interface S3SyncSettings {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  pathStyle: boolean
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
}

/** Renderer-facing configuration envelope. Credentials remain inside the
 * selected provider's settings and are still sent through its narrow IPC
 * endpoint; adding a provider does not widen the existing S3 contract. */
export type SyncProviderSettings = { provider: 's3'; settings: S3SyncSettings }

export interface RemoteSyncWorkspace {
  originDevice?: string
  defaultWorkspace?: boolean
  workspaceId: string
  name: string
  updatedAt: string
}

export interface WorkspaceSyncSetting {
  restoreCloudId?: string
  workspaceId: string
  remoteWorkspaceId: string | null
  enabled: boolean
}

export interface SyncConflictItem {
  id: string
  entityType: 'project' | 'board' | 'card' | 'reminder_settings' | 'card_relation' | 'note_document' | 'note_block' | 'tag' | 'app_state' | 'focus_record'
  entityId: string
  entityTitle: string
  conflictingFields: string[]
  localPreview: string | null
  remotePreview: string | null
  createdAt: string
}

export interface SyncConflictPage { items: SyncConflictItem[]; total: number }

export type CloudImportProgress =
  | { stage: 'preparing' | 'verifying' | 'attachments' | 'opening' }
  | { stage: 'downloading'; received: number; total: number }
