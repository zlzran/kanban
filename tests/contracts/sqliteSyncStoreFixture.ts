// Independent SQLite reference adapter for contract fixtures only.
import type { LocalSyncStore } from '../../src/application/ports/SyncTransport'
import type { SyncIdentity, SyncOperation, SyncPullResult } from '../../src/application/sync/types'
import type { DatabaseSync } from 'node:sqlite'
import { publishableSQL } from '../../src/main/storage/sharedPreferences'
import { acknowledgeSyncOperation, deferSyncOperation, loadPendingSyncOperations } from '../../src/main/storage/syncOutbox'
import { applyStagedRemoteChanges } from '../../src/main/storage/remoteSyncApply'
import { seedNextSyncBaselinePage } from '../../src/main/storage/syncBaseline'

/** Bind one sync turn to one database connection so a workspace switch cannot
 * redirect late network acknowledgements into the newly selected workspace. */
export function createSqliteSyncStore(target: DatabaseSync): LocalSyncStore {
  return {
  async identity(): Promise<SyncIdentity> {
    const rows = target.prepare("SELECT key, value FROM metadata WHERE key IN ('workspace_sync_id', 'replica_id')")
      .all() as Array<{ key: string; value: string }>
    const values = new Map(rows.map((row) => [row.key, row.value]))
    return { workspaceId: values.get('workspace_sync_id') || '', replicaId: values.get('replica_id') || '' }
  },
  async pending(limit): Promise<SyncOperation[]> {
    for (let turn = 0; turn < 8; turn += 1) {
      const count = (target.prepare(`SELECT COUNT(*) count FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL}`)
        .get() as { count: number }).count
      if (count >= limit || !seedNextSyncBaselinePage(target, limit - count)) break
    }
    // Match the Kernel claim. Edits made before acknowledgement must get
    // their own operation ID instead of being deleted by the earlier receipt.
    target.exec('SAVEPOINT claim_batch')
    try {
      const batch = loadPendingSyncOperations(target, limit)
      const claim = target.prepare('UPDATE sync_outbox SET coalesce_key=NULL WHERE operation_id=? AND synced_at IS NULL AND coalesce_key IS NOT NULL')
      for (const item of batch) claim.run(item.operationId)
      target.exec('RELEASE claim_batch')
      return batch
    } catch (error) {
      target.exec('ROLLBACK TO claim_batch; RELEASE claim_batch')
      throw error
    }
  },
  async acknowledge(operationId, serverRevision): Promise<void> {
    acknowledgeSyncOperation(target, operationId, serverRevision)
  },
  async defer(operationId, message): Promise<void> {
    deferSyncOperation(target, operationId, message)
  },
  async cursor(): Promise<string | null> {
    const row = target.prepare("SELECT value FROM metadata WHERE key = 'sync_pull_cursor'").get() as { value?: string } | undefined
    return row?.value || null
  },
  async stageRemoteBatch(result: SyncPullResult): Promise<void> {
    target.exec('BEGIN IMMEDIATE')
    try {
      const insert = target.prepare(`INSERT OR IGNORE INTO sync_inbox
        (change_id, revision, entity_type, entity_id, operation, payload_json, device_id, changed_at,
         base_revision, entity_version, applied_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
      for (const change of result.changes) insert.run(change.changeId, change.revision, change.entityType,
        change.entityId, change.operation, JSON.stringify(change.payload), change.deviceId, change.changedAt,
        Math.max(0, Number(change.baseRevision) || 0), Math.max(1, Number(change.entityVersion) || 1))
      if (result.nextCursor !== null) target.prepare(`INSERT INTO metadata(key, value) VALUES ('sync_pull_cursor', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(result.nextCursor)
      target.exec('COMMIT')
    } catch (error) {
      try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
      throw error
    }
  },
  async applyStaged(limit) {
    return applyStagedRemoteChanges(target, limit)
  },
  async recordRuntimeError(message): Promise<void> {
    if (message) target.prepare(`INSERT INTO metadata(key,value) VALUES ('sync_runtime_error', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(message.slice(0, 100))
    else {
      target.prepare("DELETE FROM metadata WHERE key='sync_runtime_error'").run()
      target.prepare(`INSERT INTO metadata(key,value) VALUES ('sync_last_checked_at', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(new Date().toISOString())
    }
  }
  }
}
