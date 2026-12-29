import type { SyncEntityChange, SyncIdentity, SyncOperation, SyncPullResult, SyncPushResult } from '../sync/types'

/** Cloud-provider boundary. Implementations may use an object store or another service. */
export interface SyncTransport {
  push(identity: SyncIdentity, operations: SyncOperation[]): Promise<SyncPushResult>
  pull(identity: SyncIdentity, cursor: string | null, limit: number): Promise<SyncPullResult>
  /** Records that a pull cursor is durably retained by the local store. This is
   * optional because server-backed transports may track delivery themselves. */
  acknowledgePull?(identity: SyncIdentity, cursor: string): Promise<void>
  /** Performs at most one bounded provider-maintenance step after ordinary
   * synchronization is caught up. */
  maintenance?(identity: SyncIdentity): Promise<boolean>
}

/** Local durable boundary. Implementations must keep acknowledgement/cursor writes transactional. */
export interface LocalSyncStore {
  identity(): Promise<SyncIdentity>
  pending(limit: number): Promise<SyncOperation[]>
  acknowledge(operationId: string, serverRevision: number): Promise<void>
  defer(operationId: string, message: string): Promise<void>
  cursor(): Promise<string | null>
  stageRemoteBatch(result: SyncPullResult): Promise<void>
  applyStaged(limit: number): Promise<{ applied: number; conflicts: number; changes: SyncEntityChange[]; remaining: boolean }>
  recordRuntimeError(message: string | null): Promise<void>
}
