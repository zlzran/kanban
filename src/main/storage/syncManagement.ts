import type { SyncConflictPage, SyncStatusSummary } from '../../shared/types'
import type { SyncEntityChange } from '../../application/sync/types'
import { mainLocalize } from '../system/localize'
import { publishableSQL } from './sharedPreferences'
import { currentDatabase } from './connection'
import { resolveRemoteConflict } from './remoteSyncApply'

export function loadSyncStatus(): SyncStatusSummary {
  const target = currentDatabase()
  const count = (sql: string): number => Number((target.prepare(sql).get() as { count: number }).count) || 0
  const error = target.prepare(`SELECT last_error FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL} AND last_error IS NOT NULL
    ORDER BY created_at DESC LIMIT 1`).get() as { last_error?: string } | undefined
  const provider = target.prepare("SELECT value FROM metadata WHERE key='sync_provider'").get() as { value?: string } | undefined
  const runtimeError = target.prepare("SELECT value FROM metadata WHERE key='sync_runtime_error'").get() as { value?: string } | undefined
  const lastChecked = target.prepare("SELECT value FROM metadata WHERE key='sync_last_checked_at'").get() as { value?: string } | undefined
  return {
    configured: Boolean(provider?.value),
    pendingUploadCount: count(`SELECT COUNT(*) count FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL}`),
    downloadedPendingCount: count('SELECT COUNT(*) count FROM sync_inbox WHERE applied_at IS NULL'),
    unresolvedConflictCount: count('SELECT COUNT(*) count FROM sync_conflicts WHERE resolved_at IS NULL'),
    retryingCount: count(`SELECT COUNT(*) count FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL} AND retry_count > 0`),
    lastError: error?.last_error || runtimeError?.value || null,
    lastCheckedAt: lastChecked?.value || null
  }
}

export function loadSyncConflicts(limitValue: unknown): SyncConflictPage {
  const limit = Math.min(200, Math.max(1, Math.floor(Number(limitValue) || 50)))
  const target = currentDatabase()
  const total = Number((target.prepare('SELECT COUNT(*) count FROM sync_conflicts WHERE resolved_at IS NULL').get() as { count: number }).count) || 0
  const rows = target.prepare(`SELECT c.id, c.entity_type, c.entity_id, c.conflicting_fields_json,
      c.local_payload_json, c.remote_payload_json, c.created_at,
      CASE c.entity_type
        WHEN 'project' THEN COALESCE((SELECT title FROM projects WHERE id=c.entity_id), '')
        WHEN 'board' THEN COALESCE((SELECT title FROM boards WHERE id=c.entity_id), '')
        WHEN 'card' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id), '')
        WHEN 'reminder_settings' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id), '')
        WHEN 'card_relation' THEN COALESCE((SELECT source.title || ' → ' || target.title
          FROM card_relations relation JOIN cards source ON source.id=relation.source_card_id
          LEFT JOIN cards target ON relation.target_type IN ('note','card') AND target.id=relation.target_id
          WHERE relation.id=c.entity_id), c.entity_id)
        WHEN 'note_document' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id), '')
        WHEN 'note_block' THEN COALESCE((SELECT title FROM cards WHERE id=(SELECT note_id FROM note_block_sync WHERE block_id=c.entity_id)), '')
        WHEN 'tag' THEN COALESCE((SELECT title FROM tags WHERE id=c.entity_id), '')
        ELSE c.entity_id END AS entity_title
    FROM sync_conflicts c WHERE c.resolved_at IS NULL ORDER BY c.created_at DESC, c.id LIMIT ?`).all(limit) as Array<{
      id: string; entity_type: SyncConflictPage['items'][number]['entityType']; entity_id: string
      conflicting_fields_json: string; local_payload_json: string; remote_payload_json: string
      created_at: string; entity_title: string
    }>
  return { total, items: rows.map((row) => {
    let conflictingFields: string[] = []
    try {
      const parsed = JSON.parse(row.conflicting_fields_json) as unknown
      if (Array.isArray(parsed)) conflictingFields = parsed.filter((field): field is string => typeof field === 'string')
    } catch { /* Keep malformed legacy rows manageable. */ }
    let localPreview: string | null = null
    let remotePreview: string | null = null
    if (row.entity_type === 'note_block') {
      const current = target.prepare('SELECT block_json FROM note_block_sync WHERE block_id=?').get(row.entity_id) as { block_json?: string } | undefined
      localPreview = previewNoteBlock(current?.block_json)
      try {
        const remote = JSON.parse(row.remote_payload_json) as { block?: unknown; deletedAt?: unknown }
        remotePreview = conflictingFields.includes('__delete__') || typeof remote.deletedAt === 'string'
          ? null : previewNoteBlock(remote.block === undefined ? current?.block_json : JSON.stringify(remote.block))
      } catch { remotePreview = null }
    } else if (row.entity_type === 'reminder_settings') {
      const current = target.prepare('SELECT specs_json FROM card_reminder_settings WHERE card_id=?').get(row.entity_id) as { specs_json?: string } | undefined
      localPreview = previewReminderSettings(current?.specs_json)
      try {
        const remote = JSON.parse(row.remote_payload_json) as { specs?: unknown }
        remotePreview = previewReminderSettings(remote.specs === undefined ? current?.specs_json : JSON.stringify(remote.specs))
      } catch { remotePreview = null }
    }
    return { id: row.id, entityType: row.entity_type, entityId: row.entity_id,
      entityTitle: row.entity_title, conflictingFields, localPreview, remotePreview, createdAt: row.created_at }
  }) }
}

function previewReminderSettings(value: string | undefined): string | null {
  if (!value) return null
  try {
    const specs = JSON.parse(value) as unknown
    if (!Array.isArray(specs)) return null
    const items = specs.flatMap((spec) => {
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return []
      const item = spec as Record<string, unknown>
      if (item.anchor === 'at' && typeof item.at === 'string') return [`at:${item.at}`]
      return (item.anchor === 'start' || item.anchor === 'due') && Number.isFinite(Number(item.offsetMinutes))
        ? [`${item.anchor}:${Number(item.offsetMinutes)}`] : []
    })
    return items.join(', ') || 'none'
  } catch { return null }
}

function previewNoteBlock(value: string | undefined): string | null {
  if (!value) return null
  try {
    const block = JSON.parse(value) as { type?: unknown; content?: unknown; props?: Record<string, unknown> }
    const text = Array.isArray(block.content) ? block.content.map((inline) => {
      if (!inline || typeof inline !== 'object') return ''
      const item = inline as Record<string, unknown>
      if (item.type === 'text' && typeof item.text === 'string') return item.text
      if (item.type === 'entity_reference') return typeof item.label === 'string' ? item.label : String(item.targetId || '')
      if (item.type === 'math_inline') return String(item.latex || '')
      if (item.type === 'image' && item.props && typeof item.props === 'object' && !Array.isArray(item.props)) {
        return typeof (item.props as Record<string, unknown>).alt === 'string' ? String((item.props as Record<string, unknown>).alt) : ''
      }
      return item.type === 'line_break' ? '\n' : ''
    }).join('').trim() : ''
    const fallback = typeof block.props?.latex === 'string' ? block.props.latex
      : typeof block.props?.alt === 'string' ? block.props.alt : ''
    return (text || fallback || mainLocalize('（空内容）', '(Empty)')).slice(0, 500)
  } catch { return null }
}

export function resolveSyncConflict(idValue: unknown, resolutionValue: unknown): SyncEntityChange | null {
  if (typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid sync conflict id')
  if (resolutionValue !== 'keep_local' && resolutionValue !== 'use_remote') throw new TypeError('Invalid sync conflict resolution')
  return resolveRemoteConflict(currentDatabase(), idValue, resolutionValue)
}
