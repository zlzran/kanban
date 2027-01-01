import { sharedPageFields } from './sharedPreferences'
import { sharesPreference, publishableSQL } from './sharedPreferences'
import type { DatabaseSync } from 'node:sqlite'

export type SyncEntityType = 'project' | 'board' | 'card' | 'reminder_settings' | 'card_relation' | 'note_document' | 'note_block' | 'tag' | 'habit' | 'habit_checkin' | 'app_state' | 'focus_record'
export type SyncOperationType = 'upsert' | 'patch' | 'delete'

export interface PendingSyncOperation {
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

const TABLES: Record<SyncEntityType, { table: string; key: string }> = {
  project: { table: 'projects', key: 'id' },
  board: { table: 'boards', key: 'id' },
  card: { table: 'cards', key: 'id' },
  reminder_settings: { table: 'card_reminder_settings', key: 'card_id' },
  card_relation: { table: 'card_relations', key: 'id' },
  note_document: { table: 'note_documents', key: 'note_id' },
  note_block: { table: 'note_block_sync', key: 'block_id' },
  tag: { table: 'tags', key: 'id' },
  habit: { table: 'habits', key: 'id' },
  habit_checkin: { table: 'habit_checkins', key: 'habit_id' },
  app_state: { table: 'app_state', key: 'key' },
  focus_record: { table: 'focus_records', key: 'id' }
}

let wakeSync: (() => void) | null = null

/** Registered by the optional background sync runtime, never by business writers. */
export function wakePendingSync(): void {
  if (wakeSync) queueMicrotask(() => wakeSync?.())
}

export function setSyncOutboxWakeHandler(handler: (() => void) | null): void {
  wakeSync = handler
}

/**
 * Record a local mutation in the same transaction as the entity write.
 * Pending changes coalesce per entity, keeping offline editing bounded. JSON
 * patches merge shallowly; entity-specific conflict handling belongs to the
 * later sync-transport stage.
 */
export function enqueueSyncChange(target: DatabaseSync, entityType: SyncEntityType, entityId: string,
  operation: SyncOperationType, payload: Record<string, unknown>): void {
  if (entityType === 'app_state' && !sharesPreference(entityId)) return
  if (entityType === 'app_state' && entityId === 'page_filter_settings') {
    const patch = { ...sharedPageFields(payload.value), ...sharedPageFields(payload.patch) }
    if (!Object.keys(patch).length) return
    payload = { ...payload, patch }
    delete payload.value
  }
  if (entityType === 'board' && 'height' in payload) {
    payload = { ...payload }
    delete payload.height
    if (operation === 'patch' && Object.keys(payload).every(key => key === 'updatedAt')) return
  }
  const descriptor = TABLES[entityType]
  const checkinParts = entityType === 'habit_checkin' ? splitHabitCheckinId(entityId) : null
  const row = (checkinParts
    ? target.prepare('SELECT record_version, sync_revision FROM habit_checkins WHERE habit_id=? AND date=?').get(...checkinParts)
    : target.prepare(`SELECT record_version, sync_revision FROM ${descriptor.table} WHERE ${descriptor.key} = ?`).get(entityId)) as { record_version: number; sync_revision: number } | undefined
  const device = target.prepare("SELECT value FROM metadata WHERE key = 'replica_id'").get() as { value?: string } | undefined
  const now = new Date().toISOString()
  // Each credit needs its own replay identity. JSON merge would discard earlier increments.
  const coalesceKey = 'focusMinutesDelta' in payload ? null : `${entityType}:${entityId}`
  target.prepare(`
    INSERT INTO sync_outbox
      (operation_id, entity_type, entity_id, operation, payload_json, created_at, synced_at,
       coalesce_key, base_revision, entity_version, device_id, retry_count, next_attempt_at, last_error)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, NULL, NULL)
    ON CONFLICT(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL DO UPDATE SET
      operation=CASE
        WHEN excluded.operation = 'delete' THEN 'delete'
        WHEN excluded.operation = 'upsert' THEN 'upsert'
        WHEN sync_outbox.operation = 'upsert' THEN 'upsert'
        ELSE excluded.operation
      END,
      payload_json=CASE
        WHEN excluded.operation IN ('delete', 'upsert') THEN excluded.payload_json
        ELSE json_patch(sync_outbox.payload_json, excluded.payload_json)
      END,
      created_at=CASE WHEN sync_outbox.operation='upsert' AND excluded.operation!='delete' THEN sync_outbox.created_at ELSE excluded.created_at END,
      entity_version=excluded.entity_version,
      device_id=excluded.device_id,
      retry_count=0, next_attempt_at=NULL, last_error=NULL
  `).run(crypto.randomUUID(), entityType, entityId, operation, JSON.stringify(payload), now,
    coalesceKey, Math.max(0, Number(row?.sync_revision) || 0), Math.max(1, Number(row?.record_version) || 1), device?.value || null)
  // The caller's transaction commits before this microtask runs. Coalesce many
  // writes in one event-loop turn into one background sync nudge.
  wakePendingSync()
}

export function loadPendingSyncOperations(target: DatabaseSync, limit = 100): PendingSyncOperation[] {
  const boundedLimit = Math.min(500, Math.max(1, Math.floor(limit)))
  const now = new Date().toISOString()
  // Bound the indexed scan to the last candidate second before comparing
  // variable-length fractional timestamps emitted by the Kernel.
  const eligible = `synced_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ?) AND ${publishableSQL}`
  const rows = target.prepare(`SELECT operation_id, entity_type, entity_id, operation, payload_json,
      base_revision, entity_version, device_id, retry_count FROM sync_outbox
    WHERE ${eligible} AND created_at <= (
      SELECT substr(max(created_at), 1, 19) || 'Z' FROM (
        SELECT created_at FROM sync_outbox WHERE ${eligible} ORDER BY created_at LIMIT ?
      )
    )
    ORDER BY rtrim(created_at, 'Z'),
      CASE entity_type WHEN 'project' THEN 0 WHEN 'board' THEN 1 WHEN 'card' THEN 2
        WHEN 'reminder_settings' THEN 3 WHEN 'card_relation' THEN 4 WHEN 'note_document' THEN 5 WHEN 'note_block' THEN 6 ELSE 7 END,
      operation_id LIMIT ?`).all(now, now, boundedLimit, boundedLimit) as Array<Record<string, unknown>>
  return rows.flatMap((row) => {
    try {
      return [{
        operationId: String(row.operation_id), entityType: row.entity_type as SyncEntityType,
        entityId: String(row.entity_id), operation: row.operation as SyncOperationType,
        payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
        baseRevision: Number(row.base_revision) || 0, entityVersion: Number(row.entity_version) || 1,
        deviceId: String(row.device_id || ''), retryCount: Number(row.retry_count) || 0
      }]
    } catch { return [] }
  })
}

export function acknowledgeSyncOperation(target: DatabaseSync, operationId: string, serverRevision: number): void {
  const row = target.prepare(`SELECT entity_type, entity_id, payload_json, device_id
    FROM sync_outbox WHERE operation_id = ? AND synced_at IS NULL`)
    .get(operationId) as { entity_type: SyncEntityType; entity_id: string; payload_json: string; device_id: string | null } | undefined
  if (!row) return
  const descriptor = TABLES[row.entity_type]
  target.exec('BEGIN IMMEDIATE')
  try {
    const checkinParts = row.entity_type === 'habit_checkin' ? splitHabitCheckinId(row.entity_id) : null
    if (checkinParts) target.prepare('UPDATE habit_checkins SET sync_revision=MAX(sync_revision,?) WHERE habit_id=? AND date=?')
      .run(Math.max(0, Math.floor(serverRevision)), ...checkinParts)
    else target.prepare(`UPDATE ${descriptor.table} SET sync_revision = MAX(sync_revision, ?) WHERE ${descriptor.key} = ?`)
      .run(Math.max(0, Math.floor(serverRevision)), row.entity_id)
    let payload: Record<string, unknown> = {}
    try { payload = JSON.parse(row.payload_json) as Record<string, unknown> } catch { /* acknowledge malformed legacy payload */ }
    recordSyncFieldRevisions(target, row.entity_type, row.entity_id,
      syncPayloadFieldPaths(row.entity_type, payload), serverRevision, row.device_id)
    target.prepare('DELETE FROM sync_outbox WHERE operation_id = ?').run(operationId)
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

export function syncPayloadFieldPaths(entityType: SyncEntityType, payload: Record<string, unknown>): string[] {
  const fields = Object.keys(payload).filter((key) => key !== 'updatedAt' && !(entityType === 'note_block' && key === 'resolvedNoteFields'))
  const nestedPaths = (value: unknown, prefix: string): string[] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix]
    const entries = Object.entries(value as Record<string, unknown>)
    return entries.length ? entries.flatMap(([key, child]) => nestedPaths(child, `${prefix}.${key}`)) : [prefix]
  }
  if (entityType === 'app_state' && payload.patch && typeof payload.patch === 'object' && !Array.isArray(payload.patch)) {
    return [...fields.filter((key) => key !== 'patch'), ...nestedPaths(payload.patch, 'patch')]
  }
  if (entityType === 'board' && payload.filter && typeof payload.filter === 'object' && !Array.isArray(payload.filter)) {
    return [...fields.filter((key) => key !== 'filter'), ...nestedPaths(payload.filter, 'filter')]
  }
  if (entityType === 'card' && payload.tagChanges && typeof payload.tagChanges === 'object' && !Array.isArray(payload.tagChanges)) {
    return [...fields.filter((key) => key !== 'tagChanges'), ...nestedPaths(payload.tagChanges, 'tagChanges')]
  }
  return fields
}

export function recordSyncFieldRevisions(target: DatabaseSync, entityType: SyncEntityType, entityId: string,
  fields: string[], revision: number, deviceId: string | null): void {
  const write = target.prepare(`INSERT INTO sync_field_revisions(entity_type,entity_id,field_path,revision,device_id)
    VALUES(?,?,?,?,?) ON CONFLICT(entity_type,entity_id,field_path) DO UPDATE SET
      revision=MAX(sync_field_revisions.revision,excluded.revision),
      device_id=CASE WHEN excluded.revision>=sync_field_revisions.revision THEN excluded.device_id ELSE sync_field_revisions.device_id END`)
  for (const field of new Set(fields.filter(Boolean))) write.run(entityType, entityId, field,
    Math.max(0, Math.floor(revision)), deviceId)
}

export function splitHabitCheckinId(value: string): [string, string] | null {
  const index = value.lastIndexOf(':')
  if (index <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(value.slice(index + 1))) return null
  const day = value.slice(index + 1)
  const parsed = new Date(day + 'T00:00:00Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return null
  return [value.slice(0, index), day]
}

export function deferSyncOperation(target: DatabaseSync, operationId: string, message: string): void {
  const row = target.prepare('SELECT retry_count FROM sync_outbox WHERE operation_id = ?').get(operationId) as { retry_count: number } | undefined
  if (!row) return
  const retryCount = Math.max(0, Number(row.retry_count) || 0) + 1
  const delayMs = Math.min(60 * 60_000, 1_000 * 2 ** Math.min(retryCount, 12))
  target.prepare(`UPDATE sync_outbox SET retry_count = ?, next_attempt_at = ?, last_error = ?
    WHERE operation_id = ? AND synced_at IS NULL`).run(retryCount, new Date(Date.now() + delayMs).toISOString(), message.slice(0, 500), operationId)
}
