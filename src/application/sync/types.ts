export type SyncEntityType = 'project' | 'board' | 'card' | 'reminder_settings' | 'card_relation' | 'note_document' | 'note_block' | 'tag' | 'habit' | 'habit_checkin' | 'app_state' | 'focus_record'
export type SyncOperationType = 'upsert' | 'patch' | 'delete'

export interface SyncOperation {
  operationId: string
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperationType
  payload: Record<string, unknown>
  baseRevision: number
  entityVersion: number
  deviceId: string
  retryCount: number
}

export interface RemoteSyncChange {
  changeId: string
  revision: number
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperationType
  payload: Record<string, unknown>
  deviceId: string
  changedAt: string
  baseRevision?: number
  entityVersion?: number
}

export interface SyncIdentity { workspaceId: string; replicaId: string }
export interface SyncEntityChange {
  entityType: SyncEntityType
  entityId: string
  operation: SyncOperationType
  boardId?: string | null
  projectId?: string | null
  noteId?: string | null
}
export interface SyncPushResult {
  accepted: Array<{ operationId: string; serverRevision: number }>
  rejected: Array<{ operationId: string; retryable: boolean; message: string }>
}
export interface SyncPullResult { changes: RemoteSyncChange[]; nextCursor: string | null; hasMore: boolean }
export interface SyncCycleResult {
  pushed: number
  pulled: number
  applied: number
  conflicts: number
  deferred: number
  changes: SyncEntityChange[]
  hasMore: boolean
  /** More provider maintenance remains, but user data is already caught up. */
  maintenancePending?: boolean
}
