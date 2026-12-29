import { sharedPageFields } from './sharedPreferences'
import type { DatabaseSync } from 'node:sqlite'
import type { SyncEntityType } from '../../application/sync/types'
import { flattenNoteBlockDocument, parseNoteBlockDocument } from '../../shared/utils/noteBlocks'
import { enqueueSyncChange } from './syncOutbox'
import { sharedPreferenceKeysSQL } from './sharedPreferences'

export type SyncEntityPhase = 'project' | 'tag' | 'board' | 'card' | 'reminder_settings' | 'card_relation' | 'habit' | 'habit_checkin' | 'note_document' | 'note_block' | 'app_state' | 'focus_record'
export interface SyncEntityCursor { phase: SyncEntityPhase; lastId: string }
interface BaselineCursor extends SyncEntityCursor {}

const CURSOR_KEY = 'sync_baseline_cursor'
const COMPLETE_KEY = 'sync_baseline_complete'
export const SYNC_ENTITY_PHASES: SyncEntityPhase[] = ['project', 'tag', 'board', 'card', 'reminder_settings', 'card_relation', 'habit', 'habit_checkin', 'note_document', 'note_block', 'app_state', 'focus_record']
const PHASES = SYNC_ENTITY_PHASES
const TABLES: Record<SyncEntityPhase, { table: string; key: string }> = {
  project: { table: 'projects', key: 'id' }, tag: { table: 'tags', key: 'id' },
  board: { table: 'boards', key: 'id' }, card: { table: 'cards', key: 'id' },
  reminder_settings: { table: 'card_reminder_settings', key: 'card_id' },
  card_relation: { table: 'card_relations', key: 'id' },
  habit: { table: 'habits', key: 'id' }, habit_checkin: { table: 'habit_checkins', key: "habit_id || ':' || date" },
  note_document: { table: 'note_documents', key: 'note_id' },
  note_block: { table: 'note_block_sync', key: 'block_id' },
  app_state: { table: 'app_state', key: 'key' }, focus_record: { table: 'focus_records', key: 'id' }
}

/** Start a bounded entity-by-entity baseline. Existing mutation rows remain and
 * coalesce with baseline rows; no workspace snapshot is ever materialized. */
export function resetSyncBaseline(target: DatabaseSync): void {
  target.prepare("DELETE FROM metadata WHERE key IN (?, ?, 'sync_checkpoint_build', 'sync_checkpoint_published_at')")
    .run(CURSOR_KEY, COMPLETE_KEY)
}

export function seedNextSyncBaselinePage(target: DatabaseSync, limitValue = 50): boolean {
  if (target.prepare('SELECT 1 FROM metadata WHERE key=?').get(COMPLETE_KEY)) return false
  const limit = Math.min(200, Math.max(1, Math.floor(limitValue)))
  const cursor = readCursor(target)
  const descriptor = TABLES[cursor.phase]
  let rows: Array<Record<string, unknown>>
  target.exec('BEGIN IMMEDIATE')
  try {
    rows = target.prepare(`SELECT * FROM ${descriptor.table} WHERE ${descriptor.key} > ?
      ${cursor.phase === 'app_state' ? `AND key IN (${sharedPreferenceKeysSQL})` : ''}
      ORDER BY ${descriptor.key} LIMIT ?`)
      .all(cursor.lastId, limit) as Array<Record<string, unknown>>
    // A full baseline already includes all credits committed before this transaction.
    if (rows.length && ['project', 'board', 'card'].includes(cursor.phase)) {
      target.prepare(`DELETE FROM sync_outbox WHERE synced_at IS NULL AND entity_type=?
        AND entity_id IN (${rows.map(() => '?').join(',')}) AND operation='patch'
        AND coalesce_key IS NULL AND json_extract(payload_json, '$.focusMinutesDelta') IS NOT NULL`)
        .run(cursor.phase, ...rows.map(row => syncEntityId(cursor.phase, row)))
    }
    if (cursor.phase === 'note_document') ensureBlockRowsForDocuments(target, rows)
    for (const row of rows) enqueueSyncChange(target, cursor.phase as SyncEntityType,
      syncEntityId(cursor.phase, row), 'upsert', serializeSyncRow(target, cursor.phase, row))
    if (rows.length === limit) writeCursor(target, { phase: cursor.phase, lastId: syncEntityId(cursor.phase, rows.at(-1) || {}) })
    else advancePhase(target, cursor.phase)
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already closed */ }
    throw error
  }
  return rows.length > 0 || !target.prepare('SELECT 1 FROM metadata WHERE key=?').get(COMPLETE_KEY)
}

function readCursor(target: DatabaseSync): BaselineCursor {
  const row = target.prepare('SELECT value FROM metadata WHERE key=?').get(CURSOR_KEY) as { value?: string } | undefined
  try {
    const value = row?.value ? JSON.parse(row.value) as Partial<BaselineCursor> : null
    if (value && PHASES.includes(value.phase as SyncEntityPhase) && typeof value.lastId === 'string') return value as BaselineCursor
  } catch { /* restart corrupt cursor */ }
  return { phase: 'project', lastId: '' }
}
function writeCursor(target: DatabaseSync, cursor: BaselineCursor): void {
  target.prepare(`INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
    .run(CURSOR_KEY, JSON.stringify(cursor))
}
function advancePhase(target: DatabaseSync, phase: SyncEntityPhase): void {
  const next = PHASES[PHASES.indexOf(phase) + 1]
  if (next) writeCursor(target, { phase: next, lastId: '' })
  else {
    target.prepare('DELETE FROM metadata WHERE key=?').run(CURSOR_KEY)
    target.prepare(`INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(COMPLETE_KEY, new Date().toISOString())
  }
}

export function loadSyncEntityRows(target: DatabaseSync, cursor: SyncEntityCursor, limitValue = 100): {
  rows: Array<{ entityType: SyncEntityType; entityId: string; revision: number; payload: Record<string, unknown> }>
  nextCursor: SyncEntityCursor | null
} {
  const limit = Math.min(200, Math.max(1, Math.floor(limitValue)))
  const descriptor = TABLES[cursor.phase]
  const records = target.prepare(`SELECT * FROM ${descriptor.table} WHERE ${descriptor.key} > ?
      ${cursor.phase === 'app_state' ? `AND key IN (${sharedPreferenceKeysSQL})` : ''}
      ORDER BY ${descriptor.key} LIMIT ?`).all(cursor.lastId, limit) as Array<Record<string, unknown>>
  if (cursor.phase === 'note_document') ensureBlockRowsForDocuments(target, records)
  const rows = records.map((row) => ({ entityType: cursor.phase as SyncEntityType,
    entityId: syncEntityId(cursor.phase, row), revision: Math.max(0, Number(row.sync_revision) || 0),
    payload: serializeSyncRow(target, cursor.phase, row) }))
  if (records.length === limit) return { rows, nextCursor: { phase: cursor.phase,
    lastId: syncEntityId(cursor.phase, records.at(-1) || {}) } }
  const nextPhase = PHASES[PHASES.indexOf(cursor.phase) + 1]
  return { rows, nextCursor: nextPhase ? { phase: nextPhase, lastId: '' } : null }
}

export function serializeSyncRow(target: DatabaseSync, phase: SyncEntityPhase, row: Record<string, unknown>): Record<string, unknown> {
  if (phase === 'reminder_settings') return { specs: parseJson(String(row.specs_json || '[]')), updatedAt: row.updated_at }
  if (phase === 'app_state') {
    const value = parseJson(String(row.value_json))
    return row.key === 'page_filter_settings' ? { patch: sharedPageFields(value), updatedAt: row.updated_at } : { value, updatedAt: row.updated_at }
  }
  if (phase === 'note_document') return {
    format: row.format, schemaVersion: row.schema_version,
    updatedAt: row.updated_at
  }
  if (phase === 'note_block') return {
    noteId: row.note_id, parentBlockId: row.parent_block_id, blockType: row.block_type,
    sort: row.sort, block: parseJson(String(row.block_json)), deletedAt: row.deleted_at, updatedAt: row.updated_at
  }
  if (phase === 'card_relation') return {
    sourceCardId: row.source_card_id, targetType: row.target_type, targetId: row.target_id,
    relationKind: row.relation_kind, deletedAt: row.deleted_at, createdAt: row.created_at, updatedAt: row.updated_at
  }
  if (phase === 'habit') return {
    title: row.title, kind: row.kind, targetValue: row.target_value, unit: row.unit, color: row.color,
    weekdays: parseJson(String(row.weekdays_json || '[]')), monthDays: parseJson(String(row.month_days_json || '[]')), startDate: row.start_date, endDate: row.end_date,
    projectId: row.project_id, archivedAt: row.archived_at, deletedAt: row.deleted_at,
    createdAt: row.created_at, updatedAt: row.updated_at
  }
  if (phase === 'habit_checkin') return {
    value: row.value, completed: Boolean(row.completed), note: row.note,
    targetAtCheckin: row.target_at_checkin ?? null, completedAt: row.completed_at, updatedAt: row.updated_at
  }
  const payload = Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
    if (['record_version', 'sync_revision', 'last_modified_device_id'].includes(key)) return []
    if (key === 'id' || key === 'rowid') return []
    const name = camelCase(key)
    if (key === 'repeat_weekdays' || key === 'repeat_month_days') return [[name, parseJson(String(value || '[]'))]]
    if (BOOLEAN_COLUMNS.has(key)) return [[name, Boolean(value)]]
    return [[name, value]]
  }))
  if (phase === 'board') {
    delete payload.height
    // Baselines and incremental edits must use the same per-filter conflict paths.
    payload.filter = {
      waiting: payload.filterPending, staged: payload.filterStaged, in_progress: payload.filterInProgress,
      done: payload.filterDone, abandoned: payload.filterAbandoned, deleted: payload.filterDeleted
    }
    for (const key of ['filterPending', 'filterStaged', 'filterInProgress', 'filterDone', 'filterAbandoned', 'filterDeleted']) delete payload[key]
  }
  if (phase === 'card') {
    payload.tagIds = (target.prepare('SELECT tag_id FROM card_tags WHERE card_id=? ORDER BY tag_id').all(String(row.id)) as Array<{ tag_id: string }>).map((item) => item.tag_id)
  }
  return payload
}

function syncEntityId(phase: SyncEntityPhase, row: Record<string, unknown>): string {
  return phase === 'habit_checkin' ? `${String(row.habit_id || '')}:${String(row.date || '')}` : String(row[TABLES[phase].key] || '')
}

const BOOLEAN_COLUMNS = new Set(['title_auto_generated', 'source_note_missing', 'flagged', 'repeat_enabled', 'repeat_paused', 'repeat_instance',
  'is_directory', 'repeat_auto_abandon_enabled', 'repeat_due_enabled', 'filter_pending', 'filter_staged',
  'filter_in_progress', 'filter_done', 'filter_abandoned', 'filter_deleted'])
function camelCase(value: string): string { return value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()) }
function parseJson(value: string): unknown { try { return JSON.parse(value) } catch { return null } }

/** Lazily seed independently syncable rows for block notes created before the
 * block-sync schema existed. This is bounded by the current baseline page. */
function ensureBlockRowsForDocuments(target: DatabaseSync, rows: Array<Record<string, unknown>>): void {
  const insert = target.prepare(`INSERT OR IGNORE INTO note_block_sync
    (block_id, note_id, parent_block_id, block_type, sort, block_json, deleted_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`)
  for (const row of rows) {
    if (row.format !== 'blocks_v1' || typeof row.note_id !== 'string' || typeof row.document_json !== 'string') continue
    try {
      const document = parseNoteBlockDocument(JSON.parse(row.document_json) as unknown)
      for (const block of flattenNoteBlockDocument(document)) insert.run(block.block.id, row.note_id,
        block.parentBlockId, block.block.type, block.sort, JSON.stringify(block.block), String(row.updated_at || new Date().toISOString()))
    } catch { /* A malformed legacy document remains available for repair. */ }
  }
}
