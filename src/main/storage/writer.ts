// Entity-scoped SQLite writers. No function in this module replaces a workspace.
import { currentDatabase, inImmediateTransaction } from './connection'
import { isDeepStrictEqual } from 'node:util'
import { cardTypeOf } from '../../shared/utils/cardModel'
import type { CardRow, StoredCard, StoredFocus, StoredState } from './types'
import { mainLocalize } from '../system/localize'
import { INBOX_BOARD_ID, INBOX_BOARD_TITLE, PROJECT_INBOX_BOARD_PREFIX, isPersistedAppView, isProjectInboxBoardId } from '../../shared/constants'
import type { BoardCard, BoardMutationPatch, CardMutationBatch, CardMutationBatchResult, CardMutationPatch, CardMutationResult, FocusRecord, NoteBlock, NoteBlockDocument, NoteReferenceTarget, ProjectMutationPatch, SaveNoteBlockDocumentInput, StoredNoteDocument, TagMutationPatch, WorkspaceMutationBatch, WorkspaceMutationBatchResult } from '../../shared/types'
import { flattenNoteBlockDocument, indexNoteBlockDocument, parseNoteBlockDocument, projectNoteBlockDocument } from '../../shared/utils/noteBlocks'
import { storedCardFromRow } from './reader'
import { enqueueSyncChange } from './syncOutbox'
import { randomUUID } from 'node:crypto'
import { normalizeVisitHistory } from './visitHistory'
import { reconcileCardReminders } from './reminders'
import { ensureNoteVersionSchema } from './schema'

const NOTE_BLOCK_FOLDS_PREFIX = 'note_block_folds:'
const NOTES_OUTLINE_FOLDS_PREFIX = 'notes_outline_folds:'
const NOTE_RECENT_REFERENCES_KEY = 'note_recent_references'

export function loadBoundTaskIdsForNote(noteIdValue: unknown): string[] {
  if (typeof noteIdValue !== 'string' || !noteIdValue) return []
  return (currentDatabase().prepare(`SELECT target_id FROM entity_references
    WHERE source_note_id=? AND target_type='card' AND reference_kind='task_binding'
    ORDER BY target_id`).all(noteIdValue) as Array<{ target_id: string }>).map((row) => row.target_id)
}

export function cardHasActiveSourceNote(cardIdValue: unknown): boolean {
  if (typeof cardIdValue !== 'string' || !cardIdValue) return false
  const row = currentDatabase().prepare(`SELECT 1 AS found FROM cards
    WHERE id=? AND source_note_block_id IS NOT NULL AND source_note_missing=0 LIMIT 1`).get(cardIdValue) as { found: number } | undefined
  return Boolean(row?.found)
}

type StructuralCardRow = { board_id: string; card_type: string; kind: string; repeat_enabled: number }

function acceptsStructuralChild(parent: StructuralCardRow, childType: string, generatedInstance = false): boolean {
  if (parent.card_type === 'directory') return true
  if (parent.card_type === 'note' || parent.kind === 'note') return childType === 'note'
  if (parent.card_type === 'recurrence_rule' || parent.repeat_enabled) return childType === 'task' && generatedInstance
  return parent.card_type === 'task' && childType === 'task'
}

function loadNoteDocumentForVersion(target: ReturnType<typeof currentDatabase>, noteId: string): {
  format: 'blocks_v1'; schemaVersion: number; documentJson: string
  markdown: string; plainText: string; revision: number
} | null {
  const row = target.prepare(`SELECT c.content,d.format,d.schema_version,d.document_json,d.markdown_projection,
    d.plain_text_projection,d.revision FROM cards c LEFT JOIN note_documents d ON d.note_id=c.id WHERE c.id=?`)
    .get(noteId) as { content: string; format: string | null; schema_version: number | null; document_json: string | null
      markdown_projection: string | null; plain_text_projection: string | null; revision: number | null } | undefined
  if (!row || row.format !== 'blocks_v1' || !row.document_json) return null
  return {
    format: 'blocks_v1', schemaVersion: row.schema_version || 1, documentJson: row.document_json,
    markdown: row.markdown_projection || '', plainText: row.plain_text_projection || '', revision: row.revision || 0
  }
}

function noteVersionAssetManifest(documentJson: string, markdown: string): string {
  const names = new Set<string>()
  for (const match of `${documentJson}\n${markdown}`.matchAll(/yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))/gi)) {
    names.add(match[1].toLowerCase())
  }
  return JSON.stringify([...names].sort())
}

function saveSyncableAppState(key: string, value: unknown): void {
  const target = currentDatabase()
  const updatedAt = new Date().toISOString()
  inImmediateTransaction(target, () => {
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
        record_version=app_state.record_version + 1
    `).run(key, JSON.stringify(value), updatedAt)
    enqueueSyncChange(target, 'app_state', key, 'upsert', { value, updatedAt })
  })
}

function mergeJsonObjects(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    const previous = merged[key]
    merged[key] = value && typeof value === 'object' && !Array.isArray(value)
      && previous && typeof previous === 'object' && !Array.isArray(previous)
      ? mergeJsonObjects(previous as Record<string, unknown>, value as Record<string, unknown>)
      : value
  }
  return merged
}

function jsonPatchDifference(current: Record<string, unknown>, requested: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(requested).flatMap(([key, value]) => {
    const previous = current[key]
    if (value && typeof value === 'object' && !Array.isArray(value)
      && previous && typeof previous === 'object' && !Array.isArray(previous)) {
      const nested = jsonPatchDifference(previous as Record<string, unknown>, value as Record<string, unknown>)
      return Object.keys(nested).length ? [[key, nested]] : []
    }
    const equal = Array.isArray(value) || Array.isArray(previous)
      ? JSON.stringify(value) === JSON.stringify(previous)
      : value === previous
    return equal ? [] : [[key, value]]
  }))
}

function shallowPatchDifference(current: Record<string, unknown>, requested: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(requested).filter(([key, value]) => {
    const previous = current[key]
    return value && typeof value === 'object' || previous && typeof previous === 'object'
      ? JSON.stringify(value) !== JSON.stringify(previous)
      : value !== previous
  }))
}

function sqliteValuesEqual(current: unknown, requested: string | number | null): boolean {
  if (current == null || requested == null) return current == null && requested == null
  return typeof requested === 'number' ? Number(current) === requested : String(current) === requested
}

function normalizeOutlineIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 5000)
}

export function loadNotesOutlineFolds(projectId: unknown): import('../../shared/types').NotesOutlineFolds {
  if (typeof projectId !== 'string' || !projectId) throw new TypeError('Invalid project id')
  const row = currentDatabase().prepare('SELECT value_json FROM app_state WHERE key = ?')
    .get(`${NOTES_OUTLINE_FOLDS_PREFIX}${projectId}`) as { value_json: string } | undefined
  try {
    const value = row ? JSON.parse(row.value_json) as Record<string, unknown> : {}
    return {
      collapsedBoardIds: normalizeOutlineIds(value.collapsedBoardIds),
      collapsedNoteIds: normalizeOutlineIds(value.collapsedNoteIds),
      expandedNoteIds: normalizeOutlineIds(value.expandedNoteIds)
    }
  } catch { return { collapsedBoardIds: [], collapsedNoteIds: [], expandedNoteIds: [] } }
}

export function saveNotesOutlineFolds(projectId: unknown, value: unknown): boolean {
  if (typeof projectId !== 'string' || !projectId || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid notes outline folds')
  }
  const folds = value as Record<string, unknown>
  saveSyncableAppState(`${NOTES_OUTLINE_FOLDS_PREFIX}${projectId}`, {
    collapsedBoardIds: normalizeOutlineIds(folds.collapsedBoardIds),
    collapsedNoteIds: normalizeOutlineIds(folds.collapsedNoteIds),
    expandedNoteIds: normalizeOutlineIds(folds.expandedNoteIds)
  })
  return true
}

function normalizeFoldBlockIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 500)
}

export function loadNoteBlockFolds(noteId: unknown): string[] {
  if (typeof noteId !== 'string' || !noteId) throw new TypeError('Invalid note id')
  const row = currentDatabase().prepare('SELECT value_json FROM app_state WHERE key = ?')
    .get(`${NOTE_BLOCK_FOLDS_PREFIX}${noteId}`) as { value_json: string } | undefined
  try { return row ? normalizeFoldBlockIds(JSON.parse(row.value_json) as unknown) : [] } catch { return [] }
}

export function saveNoteBlockFolds(noteId: unknown, value: unknown): boolean {
  if (typeof noteId !== 'string' || !noteId || !Array.isArray(value)) throw new TypeError('Invalid note block folds')
  saveSyncableAppState(`${NOTE_BLOCK_FOLDS_PREFIX}${noteId}`, normalizeFoldBlockIds(value))
  return true
}

function normalizeRecentNoteReferences(value: unknown): NoteReferenceTarget[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((item): NoteReferenceTarget[] => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const target = item as Record<string, unknown>
    if (target.targetType !== 'note' && target.targetType !== 'note_block' && target.targetType !== 'card'
      || typeof target.targetId !== 'string' || !target.targetId || target.targetId.length > 256) return []
    const key = `${target.targetType}:${target.targetId}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{
      targetType: target.targetType,
      targetId: target.targetId,
      noteId: typeof target.noteId === 'string' ? target.noteId.slice(0, 256) : null,
      title: typeof target.title === 'string' ? target.title.slice(0, 240) : '',
      preview: typeof target.preview === 'string' ? target.preview.slice(0, 500) : '',
      ...(typeof target.path === 'string' && target.path ? { path: target.path.slice(0, 800) } : {})
    }]
  }).slice(0, 8)
}

export function loadRecentNoteReferences(): NoteReferenceTarget[] {
  const row = currentDatabase().prepare('SELECT value_json FROM app_state WHERE key=?').get(NOTE_RECENT_REFERENCES_KEY) as {
    value_json: string
  } | undefined
  try { return row ? normalizeRecentNoteReferences(JSON.parse(row.value_json) as unknown) : [] } catch { return [] }
}

export function saveRecentNoteReferences(value: unknown): boolean {
  if (!Array.isArray(value)) throw new TypeError('Invalid recent note references')
  saveSyncableAppState(NOTE_RECENT_REFERENCES_KEY, normalizeRecentNoteReferences(value))
  return true
}

export function saveNavigationState(lastProjectId: unknown, lastView: unknown): boolean {
  if (lastProjectId !== null && typeof lastProjectId !== 'string') throw new TypeError('Invalid project navigation state')
  if (!isPersistedAppView(lastView)) throw new TypeError('Invalid view navigation state')
  const target = currentDatabase()
  const value = JSON.stringify({ lastProjectId, lastView })
  const current = target.prepare("SELECT value_json FROM app_state WHERE key = 'navigation'").get() as { value_json?: string } | undefined
  if (current?.value_json === value) return true
  const now = new Date().toISOString()
  target.prepare(`
    INSERT INTO app_state (key, value_json, updated_at) VALUES ('navigation', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
      record_version=app_state.record_version + 1
  `).run(value, now)
  return true
}

export function saveVisitHistory(value: unknown): boolean {
  const history = normalizeVisitHistory(value)
  const target = currentDatabase()
  const encoded = JSON.stringify(history)
  const current = target.prepare("SELECT value_json FROM app_state WHERE key = 'visit_history'").get() as { value_json?: string } | undefined
  if (current?.value_json === encoded) return true
  target.prepare(`
    INSERT INTO app_state (key, value_json, updated_at) VALUES ('visit_history', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
      record_version=app_state.record_version + 1
  `).run(encoded, new Date().toISOString())
  return true
}

function patchSyncableAppState(key: string, value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid settings patch')
  const patch = value as Record<string, unknown>
  if (!Object.keys(patch).length) return true
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    const row = target.prepare('SELECT value_json FROM app_state WHERE key = ?').get(key) as { value_json: string } | undefined
    let current: Record<string, unknown> = {}
    try {
      const parsed = row ? JSON.parse(row.value_json) as unknown : null
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
    } catch { /* Replace malformed settings with the bounded patch. */ }
    const effectivePatch = jsonPatchDifference(current, patch)
    if (!Object.keys(effectivePatch).length) return true
    const merged = mergeJsonObjects(current, effectivePatch)
    const updatedAt = new Date().toISOString()
    target.prepare(`INSERT INTO app_state (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
        record_version=app_state.record_version + 1`).run(key, JSON.stringify(merged), updatedAt)
    enqueueSyncChange(target, 'app_state', key, 'patch', { patch: effectivePatch, updatedAt })
    return true
  })
}

const APP_SETTING_KEYS = new Set([
  'board_display_settings', 'theme_settings', 'shortcuts', 'focus_settings', 'schedule_settings', 'note_task_destination',
  'assignment_destinations'
])

export function patchAppSetting(key: unknown, value: unknown): boolean {
  if (typeof key !== 'string' || !APP_SETTING_KEYS.has(key)
    || !value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid app setting')
  return patchSyncableAppState(key, value)
}

export function patchDisplaySettings(value: unknown): boolean {
  return patchSyncableAppState('display_settings', value)
}

export function patchInboxSettings(value: unknown): boolean {
  return patchSyncableAppState('inbox_settings', value)
}

export function patchImportantSettings(value: unknown): boolean {
  return patchSyncableAppState('important_settings', value)
}

export function saveCardContent(cardId: unknown, content: unknown): BoardCard {
  if (typeof cardId !== 'string' || !cardId || typeof content !== 'string') throw new TypeError('Invalid card content')
  const updatedAt = new Date().toISOString()
  const target = currentDatabase()
  ensureNoteVersionSchema(target)
  target.exec('BEGIN IMMEDIATE')
  try {
    const current = target.prepare('SELECT content,card_type,kind FROM cards WHERE id=?').get(cardId) as { content: string; card_type: string; kind: string } | undefined
    if (current && (current.card_type === 'note' || current.kind === 'note')) {
      throw new Error(mainLocalize('笔记内容必须通过块编辑器保存', 'Note content must be saved through the block editor.'))
    }
    const result = target.prepare(`UPDATE cards SET content = ?, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
      .run(content, updatedAt, cardId)
    if (result.changes !== 1) throw new Error(mainLocalize('找不到需要保存的笔记', 'The note to save could not be found'))
    enqueueSyncChange(target, 'card', cardId, 'patch', { content, updatedAt })
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
  return readCardMutationEntity(cardId)
}

export function saveNoteBlockDocument(noteId: unknown, value: unknown): StoredNoteDocument {
  if (typeof noteId !== 'string' || !noteId || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid note block document input')
  }
  const input = value as SaveNoteBlockDocumentInput
  if (typeof input.markdownProjection !== 'string' || typeof input.plainTextProjection !== 'string'
    || input.expectedRevision !== undefined && (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0)
    || input.createdBoundTasks !== undefined && (!Array.isArray(input.createdBoundTasks) || input.createdBoundTasks.length > 100
      || input.createdBoundTasks.some((card) => !card || card.kind !== 'task' || card.cardType && card.cardType !== 'task'
        || card.sourceNoteId !== noteId || typeof card.sourceNoteBlockId !== 'string' || !card.sourceNoteBlockId))) {
    throw new TypeError('Invalid note block document projection')
  }
  const document = parseNoteBlockDocument(input.document)
  if (document.documentId !== noteId) throw new TypeError('Note document id does not match note id')
  const indexed = indexNoteBlockDocument(noteId, document)
  const target = currentDatabase()
  ensureNoteVersionSchema(target)
  const updatedAt = new Date().toISOString()
  const lastAutomatic = target.prepare("SELECT created_at FROM note_versions WHERE note_id=? AND kind='automatic' ORDER BY created_at DESC,id DESC LIMIT 1").get(noteId) as { created_at?: string } | undefined
  if (!lastAutomatic?.created_at || Date.now() - Date.parse(lastAutomatic.created_at) >= 10 * 60_000) {
    const previous = loadNoteDocumentForVersion(target, noteId)
    if (previous) target.prepare(`INSERT INTO note_versions(id,note_id,format,schema_version,document_json,markdown,plain_text,
      source_revision,kind,name,pinned,content_hash,asset_manifest_json,created_at) VALUES(?,?,?,?,?,?,?,?, 'automatic',NULL,0,?,?,?)`).run(
      randomUUID(), noteId, previous.format, previous.schemaVersion, previous.documentJson, previous.markdown, previous.plainText,
      previous.revision, `${previous.format}:${previous.documentJson || ''}:${previous.markdown}`,
      noteVersionAssetManifest(previous.documentJson || '', previous.markdown), updatedAt)
  }
  target.exec('BEGIN IMMEDIATE')
  try {
    const card = target.prepare('SELECT card_type, kind, content FROM cards WHERE id = ?').get(noteId) as {
      card_type: string; kind: string; content: string
    } | undefined
    if (!card || card.card_type !== 'note' && card.kind !== 'note') {
      throw new Error(mainLocalize('找不到需要保存的笔记', 'The note to save could not be found'))
    }
    const current = target.prepare('SELECT revision FROM note_documents WHERE note_id = ?').get(noteId) as { revision: number } | undefined
    const currentRevision = Math.max(0, Number(current?.revision) || 0)
    if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
      throw new Error(mainLocalize('笔记已在其他位置更新，请重新加载后再试', 'This note changed elsewhere. Reload it and try again.'))
    }
    // The task rows must exist before the document reference index is rebuilt.
    // createCards participates in this existing immediate transaction, so a
    // document failure rolls the generated tasks back as well.
    if (input.createdBoundTasks?.length) createCards(input.createdBoundTasks)
    const nextRevision = currentRevision + 1
    const previousBoundTaskIds = new Set((target.prepare(`SELECT target_id FROM entity_references
      WHERE source_note_id=? AND target_type='card' AND reference_kind='task_binding'`).all(noteId) as Array<{ target_id: string }>)
      .map((row) => row.target_id))
    const nextBoundTaskIds = new Set(indexed.references.filter((reference) => reference.targetType === 'card' && reference.kind === 'task_binding')
      .map((reference) => reference.targetId))
    target.prepare(`
      INSERT INTO note_documents
        (note_id, format, schema_version, document_json, markdown_projection, plain_text_projection, revision, updated_at)
      VALUES (?, 'blocks_v1', 1, ?, ?, ?, ?, ?)
      ON CONFLICT(note_id) DO UPDATE SET
        format=excluded.format, schema_version=excluded.schema_version, document_json=excluded.document_json,
        markdown_projection=excluded.markdown_projection, plain_text_projection=excluded.plain_text_projection,
        revision=excluded.revision, updated_at=excluded.updated_at, record_version=note_documents.record_version + 1
    `).run(noteId, JSON.stringify(document), input.markdownProjection, input.plainTextProjection, nextRevision, updatedAt)
    const replica = target.prepare("SELECT value FROM metadata WHERE key='replica_id'").get() as { value?: string } | undefined
    const existingSyncBlocks = target.prepare(`SELECT block_id, parent_block_id, block_type, sort, block_json, deleted_at
      FROM note_block_sync WHERE note_id=?`).all(noteId) as Array<{
        block_id: string; parent_block_id: string | null; block_type: string; sort: number; block_json: string; deleted_at: string | null
      }>
    const previousById = new Map(existingSyncBlocks.map((row) => [row.block_id, row]))
    const liveIds = new Set<string>()
    const upsertSyncBlock = target.prepare(`INSERT INTO note_block_sync
      (block_id, note_id, parent_block_id, block_type, sort, block_json, deleted_at, updated_at, record_version, last_modified_device_id)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?)
      ON CONFLICT(block_id) DO UPDATE SET note_id=excluded.note_id, parent_block_id=excluded.parent_block_id,
        block_type=excluded.block_type, sort=excluded.sort, block_json=excluded.block_json, deleted_at=NULL,
        updated_at=excluded.updated_at, record_version=note_block_sync.record_version + 1,
        last_modified_device_id=excluded.last_modified_device_id`)
    for (const row of flattenNoteBlockDocument(document)) {
      const blockJson = JSON.stringify(row.block)
      const previous = previousById.get(row.block.id)
      // Go sorts object keys. A serialization-only difference is not an edit.
      const contentChanged = !previous || (previous.block_json !== blockJson
        && !isDeepStrictEqual(JSON.parse(previous.block_json), JSON.parse(blockJson)))
      liveIds.add(row.block.id)
      if (previous && previous.parent_block_id === row.parentBlockId && previous.block_type === row.block.type
        && Number(previous.sort) === row.sort && !contentChanged && previous.deleted_at === null) continue
      upsertSyncBlock.run(row.block.id, noteId, row.parentBlockId, row.block.type, row.sort, blockJson, updatedAt, replica?.value || null)
      const syncPayload: Record<string, unknown> = previous ? { updatedAt } : {
        noteId, parentBlockId: row.parentBlockId, blockType: row.block.type, sort: row.sort,
        block: row.block, deletedAt: null, updatedAt
      }
      if (previous) {
        if (previous.parent_block_id !== row.parentBlockId) syncPayload.parentBlockId = row.parentBlockId
        if (previous.block_type !== row.block.type) syncPayload.blockType = row.block.type
        if (Number(previous.sort) !== row.sort) syncPayload.sort = row.sort
        if (contentChanged) syncPayload.block = row.block
        if (previous.deleted_at !== null) syncPayload.deletedAt = null
      }
      enqueueSyncChange(target, 'note_block', row.block.id, previous ? 'patch' : 'upsert', syncPayload)
    }
    const tombstoneSyncBlock = target.prepare(`UPDATE note_block_sync SET deleted_at=?, updated_at=?,
      record_version=record_version + 1, last_modified_device_id=? WHERE block_id=? AND deleted_at IS NULL`)
    for (const previous of existingSyncBlocks) {
      if (liveIds.has(previous.block_id) || previous.deleted_at !== null) continue
      tombstoneSyncBlock.run(updatedAt, updatedAt, replica?.value || null, previous.block_id)
      enqueueSyncChange(target, 'note_block', previous.block_id, 'patch', { deletedAt: updatedAt, updatedAt })
    }
    target.prepare('DELETE FROM entity_references WHERE source_note_id = ?').run(noteId)
    target.prepare('DELETE FROM note_blocks WHERE note_id = ?').run(noteId)
    const insertBlock = target.prepare(`INSERT INTO note_blocks
      (block_id, note_id, parent_block_id, block_type, sort, text_preview, block_name, aliases_json, memo, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const block of indexed.blocks) insertBlock.run(
      block.blockId, noteId, block.parentBlockId, block.blockType, block.sort, block.textPreview,
      block.name, JSON.stringify(block.aliases), block.memo, updatedAt
    )
    const insertReference = target.prepare(`INSERT OR IGNORE INTO entity_references
      (source_type, source_id, source_note_id, target_type, target_id, reference_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    for (const reference of indexed.references) insertReference.run(
      reference.sourceType, reference.sourceId, noteId, reference.targetType, reference.targetId, reference.kind, updatedAt
    )
    target.prepare('UPDATE cards SET content = ?, updated_at = ?, record_version = record_version + 1 WHERE id = ?')
      .run(input.markdownProjection, updatedAt, noteId)
    // Once a note has block rows, those rows are the sync authority. Keep the
    // note_document operation metadata-only so edits to separate blocks merge
    // without also producing a redundant whole-document conflict.
    enqueueSyncChange(target, 'note_document', noteId, current ? 'patch' : 'upsert', {
      format: 'blocks_v1', schemaVersion: 1,
      updatedAt
    })
    // cards.content is a local compatibility projection for block notes. Remote
    // peers derive it from merged note_block rows, so it must not compete as a
    // second sync authority.
    target.exec('COMMIT')
    return {
      noteId,
      format: 'blocks_v1',
      schemaVersion: 1,
      document,
      markdownProjection: input.markdownProjection,
      plainTextProjection: input.plainTextProjection,
      revision: nextRevision,
      updatedAt,
      card: readCardMutationEntity(noteId),
      affectedSourceTaskIds: [...new Set([...previousBoundTaskIds, ...nextBoundTaskIds])]
        .filter((taskId) => previousBoundTaskIds.has(taskId) !== nextBoundTaskIds.has(taskId))
    }
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

const cardReferenceKinds = new Set(['inline', 'embed', 'supporting_note', 'outcome_note', 'related'])
const semanticCardReferenceKinds = new Set(['supporting_note', 'outcome_note', 'related'])
function cardRelationId(sourceCardId: string, targetType: string, targetId: string, kind: string): string {
  return `relation-v1:${sourceCardId}:${targetType}:${targetId}:${kind}`
}

export function addCardReference(cardId: unknown, targetType: unknown, targetId: unknown, kindValue: unknown = 'inline'): boolean {
  const referenceKind = typeof kindValue === 'string' && cardReferenceKinds.has(kindValue) ? kindValue : null
  if (typeof cardId !== 'string' || !cardId || typeof targetId !== 'string' || !targetId
    || targetType !== 'note' && targetType !== 'note_block' && targetType !== 'card' || !referenceKind) {
    throw new TypeError('Invalid card reference')
  }
  const target = currentDatabase()
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    const source = target.prepare("SELECT card_type FROM cards WHERE id = ? AND deleted_at IS NULL AND lifecycle_status = 'normal'").get(cardId) as {
      card_type: string
    } | undefined
    if (!source || source.card_type !== 'task') throw new Error(mainLocalize('找不到需要添加引用的任务', 'The task to reference from could not be found'))
    if ((referenceKind === 'supporting_note' || referenceKind === 'outcome_note') && targetType !== 'note' && targetType !== 'note_block') {
      throw new TypeError('A task note relation must target a note')
    }
    const destination = targetType === 'note_block'
      ? target.prepare('SELECT 1 FROM note_blocks WHERE block_id = ?').get(targetId)
      : target.prepare(`SELECT 1 FROM cards WHERE id = ? AND deleted_at IS NULL AND lifecycle_status = 'normal'
          AND (? = 'card' OR card_type = 'note')`).get(targetId, targetType)
    if (!destination) throw new Error(mainLocalize('引用目标已不存在', 'The reference target no longer exists'))
    target.prepare(`INSERT OR IGNORE INTO entity_references
      (source_type, source_id, source_note_id, target_type, target_id, reference_kind, created_at)
      VALUES ('card', ?, NULL, ?, ?, ?, ?)`).run(cardId, targetType, targetId, referenceKind, now)
    if (semanticCardReferenceKinds.has(referenceKind)) {
      const relationId = cardRelationId(cardId, targetType, targetId, referenceKind)
      const existed = target.prepare('SELECT 1 FROM card_relations WHERE id = ?').get(relationId)
      target.prepare(`INSERT INTO card_relations
        (id, source_card_id, target_type, target_id, relation_kind, deleted_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(id) DO UPDATE SET deleted_at=NULL, updated_at=excluded.updated_at,
          record_version=card_relations.record_version + 1`).run(
        relationId, cardId, targetType, targetId, referenceKind, now, now)
      enqueueSyncChange(target, 'card_relation', relationId, existed ? 'patch' : 'upsert', {
        sourceCardId: cardId, targetType, targetId, relationKind: referenceKind,
        deletedAt: null, createdAt: now, updatedAt: now
      })
    }
    target.prepare(`UPDATE cards SET reference_count = (
      SELECT COUNT(*) FROM entity_references WHERE source_type = 'card' AND source_id = ?
    ) WHERE id = ?`).run(cardId, cardId)
    target.exec('COMMIT')
    return true
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

export function removeCardReference(cardId: unknown, targetType: unknown, targetId: unknown, kindValue: unknown = null): boolean {
  const referenceKind = typeof kindValue === 'string' && cardReferenceKinds.has(kindValue) ? kindValue : null
  if (typeof cardId !== 'string' || !cardId || typeof targetId !== 'string' || !targetId
    || targetType !== 'note' && targetType !== 'note_block' && targetType !== 'card'
    || kindValue !== null && kindValue !== undefined && !referenceKind) {
    throw new TypeError('Invalid card reference')
  }
  const target = currentDatabase()
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    if (referenceKind) target.prepare(`DELETE FROM entity_references
      WHERE source_type = 'card' AND source_id = ? AND target_type = ? AND target_id = ? AND reference_kind = ?`)
      .run(cardId, targetType, targetId, referenceKind)
    else target.prepare(`DELETE FROM entity_references
      WHERE source_type = 'card' AND source_id = ? AND target_type = ? AND target_id = ?`)
      .run(cardId, targetType, targetId)
    const semanticKinds = referenceKind ? [referenceKind].filter((kind) => semanticCardReferenceKinds.has(kind))
      : [...semanticCardReferenceKinds]
    for (const kind of semanticKinds) {
      const relationId = cardRelationId(cardId, targetType, targetId, kind)
      const changed = target.prepare(`UPDATE card_relations SET deleted_at=?, updated_at=?,
        record_version=record_version + 1 WHERE id=? AND deleted_at IS NULL`).run(now, now, relationId)
      if (changed.changes) enqueueSyncChange(target, 'card_relation', relationId, 'patch', {
        sourceCardId: cardId, targetType, targetId, relationKind: kind, deletedAt: now, updatedAt: now
      })
    }
    target.prepare(`UPDATE cards SET reference_count = (
      SELECT COUNT(*) FROM entity_references WHERE source_type = 'card' AND source_id = ?
    ) WHERE id = ?`).run(cardId, cardId)
    target.exec('COMMIT')
    return true
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

/** Persist project archive/delete state immediately without serializing its kanbans. */
export function saveProjectLifecycle(projectId: unknown, archivedAt: unknown, deletedAt: unknown): boolean {
  if (typeof projectId !== 'string' || !projectId
    || archivedAt !== null && typeof archivedAt !== 'string'
    || deletedAt !== null && typeof deletedAt !== 'string') throw new TypeError('Invalid project lifecycle')
  const updatedAt = new Date().toISOString()
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    const result = target.prepare(`
      UPDATE projects
      SET archived_at = ?, deleted_at = ?, updated_at = ?, record_version = record_version + 1
      WHERE id = ?
    `).run(archivedAt, deletedAt, updatedAt, projectId)
    if (result.changes !== 1) throw new Error(mainLocalize('找不到需要更新的项目', 'The project to update could not be found'))
    enqueueSyncChange(target, 'project', projectId, 'patch', { archivedAt, deletedAt, updatedAt })
    return true
  })
}

export function createProject(value: unknown): boolean {
  const project = value as StoredState['projects'][number]
  if (!project || typeof project !== 'object' || typeof project.id !== 'string' || !project.id
    || typeof project.title !== 'string' || typeof project.sort !== 'number' || !Number.isFinite(project.sort)) throw new TypeError('Invalid project')
  const target = currentDatabase()
  const insert = target.prepare(`
    INSERT INTO projects (id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count, created_at, updated_at, deleted_at, archived_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  return inImmediateTransaction(target, () => {
    const now = new Date().toISOString()
    insert.run(project.id, project.title, Number(Boolean(project.titleAutoGenerated)), project.color || '', project.sort,
      Math.max(0, Number(project.focusMinutes) || 0), Math.max(0, Number(project.pomodoroCount) || 0),
      project.createdAt || now, project.updatedAt || now, project.deletedAt || null, project.archivedAt || null)
    enqueueSyncChange(target, 'project', project.id, 'upsert', { ...project })
    return true
  })
}

export function patchProject(projectIdValue: unknown, patchValue: unknown): boolean {
  if (typeof projectIdValue !== 'string' || !projectIdValue || !patchValue || typeof patchValue !== 'object' || Array.isArray(patchValue)) throw new TypeError('Invalid project patch')
  const projectId = projectIdValue
  const patch = patchValue as ProjectMutationPatch
  const columns: Record<keyof ProjectMutationPatch, string> = {
    title: 'title', titleAutoGenerated: 'title_auto_generated', color: 'color', sort: 'sort', focusMinutes: 'focus_minutes',
    pomodoroCount: 'pomodoro_count', deletedAt: 'deleted_at', archivedAt: 'archived_at'
  }
  if (Object.keys(patch).some((key) => !(key in columns))) throw new TypeError('Invalid project patch field')
  const assignments: string[] = []
  const values: Array<string | number | null> = []
  const effectivePatch: ProjectMutationPatch = {}
  const target = currentDatabase()
  const current = target.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Record<string, unknown> | undefined
  if (!current) throw new Error(mainLocalize('找不到需要更新的项目', 'The project to update could not be found.'))
  for (const [key, raw] of Object.entries(patch) as Array<[keyof ProjectMutationPatch, unknown]>) {
    const value = key === 'titleAutoGenerated' ? Number(Boolean(raw))
      : key === 'sort' || key === 'focusMinutes' || key === 'pomodoroCount' ? Number(raw) || 0
        : raw == null ? null : String(raw)
    if (sqliteValuesEqual(current[columns[key]], value)) continue
    assignments.push(`${columns[key]} = ?`); values.push(value)
    ;(effectivePatch as Record<string, unknown>)[key] = raw
  }
  if (!assignments.length) return true
  const updatedAt = new Date().toISOString()
  return inImmediateTransaction(target, () => {
    const result = target.prepare(`UPDATE projects SET ${assignments.join(', ')}, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
      .run(...values, updatedAt, projectId)
    if (result.changes !== 1) throw new Error(mainLocalize('找不到需要更新的项目', 'The project to update could not be found.'))
    enqueueSyncChange(target, 'project', projectId, 'patch', { ...effectivePatch, updatedAt })
    return true
  })
}

export function createTag(value: unknown): boolean {
  const tag = value as StoredState['tags'][number]
  if (!tag || typeof tag !== 'object' || typeof tag.id !== 'string' || !tag.id
    || typeof tag.title !== 'string' || typeof tag.sort !== 'number' || !Number.isFinite(tag.sort)
    || tag.parentId !== null && typeof tag.parentId !== 'string') throw new TypeError('Invalid tag')
  const target = currentDatabase()
  const insert = target.prepare(`
    INSERT INTO tags (id, title, title_auto_generated, parent_id, sort, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  return inImmediateTransaction(target, () => {
    const now = new Date().toISOString()
    insert.run(tag.id, tag.title, Number(Boolean(tag.titleAutoGenerated)), tag.parentId, tag.sort,
      tag.createdAt || now, tag.updatedAt || now, tag.deletedAt || null)
    enqueueSyncChange(target, 'tag', tag.id, 'upsert', { ...tag })
    return true
  })
}

export function patchTag(tagIdValue: unknown, patchValue: unknown): boolean {
  if (typeof tagIdValue !== 'string' || !tagIdValue || !patchValue || typeof patchValue !== 'object' || Array.isArray(patchValue)) throw new TypeError('Invalid tag patch')
  const tagId = tagIdValue
  const patch = patchValue as TagMutationPatch
  const columns: Record<keyof TagMutationPatch, string> = {
    title: 'title', titleAutoGenerated: 'title_auto_generated', parentId: 'parent_id', sort: 'sort', deletedAt: 'deleted_at'
  }
  if (Object.keys(patch).some((key) => !(key in columns))) throw new TypeError('Invalid tag patch field')
  const assignments: string[] = []
  const values: Array<string | number | null> = []
  const effectivePatch: TagMutationPatch = {}
  const target = currentDatabase()
  const current = target.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as Record<string, unknown> | undefined
  if (!current) throw new Error(mainLocalize('找不到需要更新的标签', 'The tag to update could not be found.'))
  for (const [key, raw] of Object.entries(patch) as Array<[keyof TagMutationPatch, unknown]>) {
    const value = key === 'titleAutoGenerated' ? Number(Boolean(raw)) : key === 'sort' ? Number(raw) || 0 : raw == null ? null : String(raw)
    if (sqliteValuesEqual(current[columns[key]], value)) continue
    assignments.push(`${columns[key]} = ?`); values.push(value)
    ;(effectivePatch as Record<string, unknown>)[key] = raw
  }
  if (!assignments.length) return true
  const updatedAt = new Date().toISOString()
  return inImmediateTransaction(target, () => {
    const result = target.prepare(`UPDATE tags SET ${assignments.join(', ')}, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
      .run(...values, updatedAt, tagId)
    if (result.changes !== 1) throw new Error(mainLocalize('找不到需要更新的标签', 'The tag to update could not be found.'))
    enqueueSyncChange(target, 'tag', tagId, 'patch', { ...effectivePatch, updatedAt })
    return true
  })
}

export function permanentlyDelete(type: unknown, id: unknown): boolean {
  if ((type !== 'project' && type !== 'board' && type !== 'card' && type !== 'habit' && type !== 'tag')
    || typeof id !== 'string' || !id) throw new TypeError('Invalid permanent deletion target')
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    if (type === 'habit') {
      if (!target.prepare('SELECT 1 FROM habits WHERE id=? AND deleted_at IS NOT NULL').get(id)) return false
      target.prepare(`DELETE FROM sync_outbox WHERE entity_type='habit_checkin'
        AND entity_id IN (SELECT habit_id || ':' || date FROM habit_checkins WHERE habit_id=?)`).run(id)
    }
    enqueueSyncChange(target, type, id, 'delete', { permanentlyDeleted: true, deletedAt: new Date().toISOString() })
    if (type === 'project') {
      target.prepare('DELETE FROM cards WHERE board_id IN (SELECT id FROM boards WHERE project_id = ?)').run(id)
      target.prepare('DELETE FROM boards WHERE project_id = ?').run(id)
      target.prepare('DELETE FROM projects WHERE id = ?').run(id)
    } else if (type === 'board') {
      target.prepare('DELETE FROM cards WHERE board_id = ?').run(id)
      target.prepare('DELETE FROM boards WHERE id = ?').run(id)
    } else if (type === 'habit') {
      target.prepare('DELETE FROM habits WHERE id = ? AND deleted_at IS NOT NULL').run(id)
    } else if (type === 'tag') {
      const row = target.prepare('SELECT parent_id FROM tags WHERE id = ?').get(id) as { parent_id: string | null } | undefined
      target.prepare('UPDATE tags SET parent_id = ?, updated_at = ?, record_version = record_version + 1 WHERE parent_id = ?').run(row?.parent_id || null, new Date().toISOString(), id)
      target.prepare('DELETE FROM tags WHERE id = ?').run(id)
    } else {
      target.prepare(`
        WITH RECURSIVE branch(id, path) AS (
          SELECT id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT child.id, branch.path || child.id || ','
          FROM cards child JOIN branch ON child.parent_id = branch.id OR child.generated_by_rule_id = branch.id
          WHERE instr(branch.path, ',' || child.id || ',') = 0
        )
        DELETE FROM cards WHERE id IN (SELECT id FROM branch)
      `).run(id)
    }
    return true
  })
}

/** Persist one kanban's shell fields without cloning any of its cards. */
export function createBoard(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid kanban metadata')
  const board = value as Partial<StoredState['boards'][number]>
  if (typeof board.id !== 'string' || !board.id || typeof board.projectId !== 'string'
    || typeof board.title !== 'string' || typeof board.sort !== 'number' || !Number.isFinite(board.sort)
    || !board.filter || typeof board.filter !== 'object') throw new TypeError('Invalid kanban metadata')
  const boardId = board.id
  const projectId = board.projectId
  const title = board.title
  const sort = board.sort
  const filter = board.filter
  const updatedAt = new Date().toISOString()
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    target.prepare(`
      INSERT INTO boards (id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height,
        execution_mode, focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress,
        filter_done, filter_abandoned, filter_deleted, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      boardId, projectId, board.status === 'archived' || board.status === 'deleted' ? board.status : 'active',
      board.statusChangedAt || null, title, Number(Boolean(board.titleAutoGenerated)),
      typeof board.color === 'string' ? board.color : '', sort,
      typeof board.height === 'number' && Number.isFinite(board.height) ? board.height : null,
      board.executionMode === 'serial' ? 'serial' : 'parallel', Math.max(0, Number(board.focusMinutes) || 0),
      Math.max(0, Number(board.pomodoroCount) || 0), Number(filter.waiting !== false),
      Number(filter.staged === true), Number(filter.in_progress !== false), Number(filter.done === true),
      Number(filter.abandoned === true), Number(filter.deleted === true), updatedAt, updatedAt
    )
    enqueueSyncChange(target, 'board', boardId, 'upsert', { ...board, updatedAt })
    return true
  })
}

/** Update only explicitly changed kanban fields on top of the latest row. */
export function patchBoard(boardIdValue: unknown, patchValue: unknown): boolean {
  if (typeof boardIdValue !== 'string' || !boardIdValue || !patchValue || typeof patchValue !== 'object' || Array.isArray(patchValue)) {
    throw new TypeError('Invalid kanban patch')
  }
  const boardId = boardIdValue
  const patch = patchValue as BoardMutationPatch
  const allowed = new Set(['title', 'titleAutoGenerated', 'color', 'sort', 'height', 'executionMode', 'filter', 'status', 'statusChangedAt'])
  if (Object.keys(patch).some((key) => !allowed.has(key))) throw new TypeError('Invalid kanban patch field')
  const assignments: string[] = []
  const values: Array<string | number | null> = []
  const effectivePatch: Record<string, unknown> = {}
  const target = currentDatabase()
  const current = target.prepare('SELECT * FROM boards WHERE id = ?').get(boardId) as Record<string, unknown> | undefined
  if (!current) throw new Error(mainLocalize('找不到需要更新的看板', 'The kanban to update could not be found.'))
  const add = (key: string, column: string, value: string | number | null, original: unknown): void => {
    if (sqliteValuesEqual(current[column], value)) return
    assignments.push(`${column} = ?`); values.push(value); effectivePatch[key] = original
  }
  if ('title' in patch) add('title', 'title', patch.title || '', patch.title)
  if ('titleAutoGenerated' in patch) add('titleAutoGenerated', 'title_auto_generated', Number(Boolean(patch.titleAutoGenerated)), patch.titleAutoGenerated)
  if ('color' in patch) add('color', 'color', patch.color || '', patch.color)
  if ('sort' in patch) add('sort', 'sort', Number(patch.sort) || 0, patch.sort)
  if ('height' in patch) add('height', 'height', patch.height == null ? null : Number(patch.height), patch.height)
  if ('executionMode' in patch) add('executionMode', 'execution_mode', patch.executionMode === 'serial' ? 'serial' : 'parallel', patch.executionMode)
  if ('status' in patch) add('status', 'status', patch.status === 'archived' || patch.status === 'deleted' ? patch.status : 'active', patch.status)
  if ('statusChangedAt' in patch) add('statusChangedAt', 'status_changed_at', patch.statusChangedAt || null, patch.statusChangedAt)
  if (patch.filter) {
    const filterPatch: Record<string, boolean> = {}
    const addFilter = (key: keyof typeof patch.filter, column: string, value: boolean): void => {
      if (sqliteValuesEqual(current[column], Number(value))) return
      assignments.push(`${column} = ?`); values.push(Number(value)); filterPatch[key] = value
    }
    addFilter('waiting', 'filter_pending', patch.filter.waiting !== false)
    addFilter('staged', 'filter_staged', patch.filter.staged === true)
    addFilter('in_progress', 'filter_in_progress', patch.filter.in_progress !== false)
    addFilter('done', 'filter_done', patch.filter.done === true)
    addFilter('abandoned', 'filter_abandoned', patch.filter.abandoned === true)
    addFilter('deleted', 'filter_deleted', patch.filter.deleted === true)
    if (Object.keys(filterPatch).length) effectivePatch.filter = filterPatch
  }
  if (!assignments.length) return true
  const updatedAt = new Date().toISOString()
  return inImmediateTransaction(target, () => {
    const result = target.prepare(`UPDATE boards SET ${assignments.join(', ')}, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
      .run(...values, updatedAt, boardId)
    if (result.changes !== 1) throw new Error(mainLocalize('找不到需要更新的看板', 'The kanban to update could not be found.'))
    enqueueSyncChange(target, 'board', boardId, 'patch', { ...effectivePatch, updatedAt })
    return true
  })
}

/** Persist metadata-only edits for existing cards without serializing the workspace. */
/** Insert new cards only. Existing ids are rejected instead of overwritten. */
export function createCards(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 500) throw new TypeError('Invalid card batch')
  const cards = value as StoredCard[]
  if (cards.some((card) => !card || typeof card !== 'object' || typeof card.id !== 'string' || !card.id
    || typeof card.boardId !== 'string' || !card.boardId || !Array.isArray(card.tagIds))) throw new TypeError('Invalid card batch')
  const target = currentDatabase()
  const ensureInboxBoard = target.prepare(`
    INSERT INTO boards (id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height,
      execution_mode, focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress,
      filter_done, filter_abandoned, filter_deleted, created_at, updated_at, deleted_at)
    VALUES (?, ?, 'active', NULL, ?, 1, '#aeb1b9', -1, NULL, 'parallel', 0, 0, 1, 1, 1, 0, 0, 0, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, status='active', status_changed_at=NULL,
      title=excluded.title, title_auto_generated=1, deleted_at=NULL, updated_at=excluded.updated_at
  `)
  const insert = target.prepare(`
    INSERT INTO cards (id, board_id, parent_id, title, title_auto_generated, content, kind, card_type, content_mode, execution_status, lifecycle_status, generated_by_rule_id, source_note_id, source_note_block_id, source_note_missing, note_archived_at, status, status_before_delete, status_changed_at, flagged, due_at, trigger_at, available_at, started_at, repeat_enabled, repeat_paused, repeat_paused_at, repeat_instance, is_directory, repeat_interval, repeat_unit, repeat_start, repeat_weekdays, repeat_month_days, repeat_auto_abandon_enabled, repeat_auto_abandon_after, repeat_due_enabled, repeat_due_interval, repeat_due_unit, repeat_cycle_interval, repeat_cycle_unit, child_mode, sort, focus_minutes, pomodoro_count, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `)
  const cardExists = target.prepare('SELECT 1 FROM cards WHERE id = ?')
  const readStructuralCard = target.prepare('SELECT board_id, card_type, kind, repeat_enabled FROM cards WHERE id = ?')
  const deleteTags = target.prepare('DELETE FROM card_tags WHERE card_id = ?')
  const insertTag = target.prepare('INSERT OR IGNORE INTO card_tags (card_id, tag_id) SELECT ?, id FROM tags WHERE id = ?')
  const insertTaskBinding = target.prepare(`INSERT OR REPLACE INTO entity_references
    (source_type, source_id, source_note_id, target_type, target_id, reference_kind, created_at)
    SELECT 'note_block', ?, ?, 'card', ?, 'task_binding', ?
    WHERE EXISTS (SELECT 1 FROM note_blocks WHERE block_id = ? AND note_id = ?)`)
  const insertNewNoteDocument = target.prepare(`INSERT INTO note_documents
    (note_id, format, schema_version, document_json, markdown_projection, plain_text_projection, revision, updated_at)
    VALUES (?, 'blocks_v1', 1, ?, '', '', 0, ?)`)
  const insertNewNoteBlock = target.prepare(`INSERT INTO note_blocks
    (block_id, note_id, parent_block_id, block_type, sort, text_preview, updated_at)
    VALUES (?, ?, NULL, 'paragraph', 0, '', ?)`)
  const insertNewNoteSyncBlock = target.prepare(`INSERT INTO note_block_sync
    (block_id, note_id, parent_block_id, block_type, sort, block_json, deleted_at, updated_at)
    VALUES (?, ?, NULL, 'paragraph', 0, ?, NULL, ?)`)
  return inImmediateTransaction(target, () => {
    const now = new Date().toISOString()
    for (const boardId of new Set(cards.map((card) => card.boardId))) {
      if (boardId !== INBOX_BOARD_ID && !isProjectInboxBoardId(boardId)) continue
      const projectId = boardId === INBOX_BOARD_ID ? '' : boardId.slice(PROJECT_INBOX_BOARD_PREFIX.length)
      if (projectId && !target.prepare('SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL AND deleted_at IS NULL').get(projectId)) {
        throw new Error(mainLocalize('找不到项目收件箱所属的项目', 'The project for this project inbox could not be found.'))
      }
      ensureInboxBoard.run(boardId, projectId, INBOX_BOARD_TITLE, now, now)
    }
    for (const input of cards) {
      const cardType = cardTypeOf(input)
      const kind = cardType === 'note' ? 'note' : 'task'
      // Persist and enqueue the same mirrors, even when an input flag is stale.
      const card: StoredCard = {
        ...input, cardType, kind, contentMode: kind === 'note' ? 'note' : 'standard',
        repeatEnabled: cardType === 'recurrence_rule',
        isDirectory: cardType === 'directory' || cardType === 'recurrence_rule'
      }
      if (cardExists.get(card.id)) {
        throw new Error(mainLocalize('不能用新增操作覆盖已有卡片', 'A create operation cannot replace an existing card.'))
      }
      if (card.parentId) {
        const parent = readStructuralCard.get(card.parentId) as StructuralCardRow | undefined
        if (!parent || parent.board_id !== card.boardId
          || !acceptsStructuralChild(parent, cardType, Boolean(card.repeatInstance && card.generatedByRuleId === card.parentId))) {
          throw new Error(mainLocalize('不能把卡片放到这个上级下面', 'This card cannot use the selected structural parent.'))
        }
      }
      const now = new Date().toISOString()
      insert.run(
          card.id, card.boardId, card.parentId, card.title || '', Number(Boolean(card.titleAutoGenerated)), card.content || '', kind,
          cardType,
          card.contentMode || (kind === 'note' ? 'note' : 'standard'),
          card.executionStatus || (card.status === 'abandoned' ? 'paused' : card.status === 'deleted' ? card.statusBeforeDelete || 'in_progress' : card.status),
          card.lifecycleStatus || (card.status === 'deleted' ? 'deleted' : card.noteArchivedAt ? 'archived' : 'normal'),
          card.generatedByRuleId || (card.repeatInstance ? card.parentId : null), card.sourceNoteId || null,
          card.sourceNoteBlockId || null, Number(Boolean(card.sourceNoteMissing)), kind === 'note' ? card.noteArchivedAt || null : null,
          card.status || 'in_progress', card.statusBeforeDelete || null, card.statusChangedAt || null, Number(Boolean(card.flagged)),
          card.repeatEnabled ? null : card.dueAt, card.triggerAt || null, card.repeatEnabled ? null : card.availableAt || null, card.startedAt || null,
          Number(Boolean(card.repeatEnabled)), Number(Boolean(card.repeatEnabled && card.repeatPaused)), card.repeatEnabled && card.repeatPaused ? card.repeatPausedAt || null : null,
          Number(Boolean(card.repeatInstance)), Number(Boolean(card.isDirectory || card.repeatEnabled)), Math.max(1, card.repeatInterval || 1), card.repeatUnit || 'day', card.repeatStart || null,
          JSON.stringify(card.repeatWeekdays || []), JSON.stringify(card.repeatMonthDays || []), Number(Boolean(card.repeatAutoAbandonEnabled)),
          Math.max(1, Math.floor(Number(card.repeatAutoAbandonAfter) || 1)), Number(Boolean(card.repeatDueEnabled)),
          Math.max(1, Math.floor(Number(card.repeatDueInterval) || 1)), card.repeatDueUnit || 'hour', card.repeatCycleInterval, card.repeatCycleUnit,
          card.childMode === 'serial' ? 'serial' : 'parallel', card.sort || 0, card.focusMinutes || 0, card.pomodoroCount || 0,
          card.createdAt || now, card.updatedAt || now
      )
      deleteTags.run(card.id)
      for (const tagId of card.tagIds) insertTag.run(card.id, tagId)
      if (kind === 'task' && card.sourceNoteId && card.sourceNoteBlockId && !card.sourceNoteMissing) {
        insertTaskBinding.run(card.sourceNoteBlockId, card.sourceNoteId, card.id, now, card.sourceNoteBlockId, card.sourceNoteId)
      }
      enqueueSyncChange(target, 'card', card.id, 'upsert', { ...card })
      if (kind === 'note' && !(card.content || '').trim()) {
        const blockId = randomUUID()
        const document = { version: 1, documentId: card.id, blocks: [{ id: blockId, type: 'paragraph' }] }
        const noteUpdatedAt = card.updatedAt || now
        insertNewNoteDocument.run(card.id, JSON.stringify(document), noteUpdatedAt)
        insertNewNoteBlock.run(blockId, card.id, noteUpdatedAt)
        insertNewNoteSyncBlock.run(blockId, card.id, JSON.stringify(document.blocks[0]), noteUpdatedAt)
        enqueueSyncChange(target, 'note_document', card.id, 'upsert', {
          format: 'blocks_v1', schemaVersion: 1, updatedAt: noteUpdatedAt
        })
        enqueueSyncChange(target, 'note_block', blockId, 'upsert', {
          noteId: card.id, parentBlockId: null, blockType: 'paragraph', sort: 0,
          block: document.blocks[0], deletedAt: null, updatedAt: noteUpdatedAt
        })
      }
      if (card.repeatInstance && card.generatedByRuleId) reconcileCardReminders(target, card.id)
    }
    return true
  })
}

const CARD_PATCH_COLUMNS: Record<Exclude<keyof CardMutationPatch, 'addTagIds' | 'removeTagIds'>, string> = {
  title: 'title',
  titleAutoGenerated: 'title_auto_generated',
  content: 'content',
  kind: 'kind',
  cardType: 'card_type',
  contentMode: 'content_mode',
  generatedByRuleId: 'generated_by_rule_id',
  noteArchivedAt: 'note_archived_at',
  status: 'status',
  executionStatus: 'execution_status',
  lifecycleStatus: 'lifecycle_status',
  statusBeforeDelete: 'status_before_delete',
  statusChangedAt: 'status_changed_at',
  flagged: 'flagged',
  dueAt: 'due_at',
  availableAt: 'available_at',
  triggerAt: 'trigger_at',
  startedAt: 'started_at',
  repeatEnabled: 'repeat_enabled',
  repeatPaused: 'repeat_paused',
  repeatPausedAt: 'repeat_paused_at',
  repeatInstance: 'repeat_instance',
  isDirectory: 'is_directory',
  repeatInterval: 'repeat_interval',
  repeatUnit: 'repeat_unit',
  repeatStart: 'repeat_start',
  repeatWeekdays: 'repeat_weekdays',
  repeatMonthDays: 'repeat_month_days',
  repeatAutoAbandonEnabled: 'repeat_auto_abandon_enabled',
  repeatAutoAbandonAfter: 'repeat_auto_abandon_after',
  repeatDueEnabled: 'repeat_due_enabled',
  repeatDueInterval: 'repeat_due_interval',
  repeatDueUnit: 'repeat_due_unit',
  repeatCycleInterval: 'repeat_cycle_interval',
  repeatCycleUnit: 'repeat_cycle_unit',
  childMode: 'child_mode',
  focusMinutes: 'focus_minutes',
  pomodoroCount: 'pomodoro_count'
}

function readCardMutationEntity(cardId: string): BoardCard {
  const target = currentDatabase()
  const row = target.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id = ?
  `).get(cardId) as (CardRow & { direct_child_count: number }) | undefined
  if (!row) throw new Error(mainLocalize('找不到需要更新的卡片', 'The card to update could not be found'))
  const tags = target.prepare('SELECT tag_id FROM card_tags WHERE card_id = ? ORDER BY tag_id')
    .all(cardId) as Array<{ tag_id: string }>
  return storedCardFromRow(row, tags.map((item) => item.tag_id)) as BoardCard
}

function noteBlockText(block: NoteBlock): string {
  const own = (block.content || []).map((inline) => inline.type === 'text' ? inline.text
    : inline.type === 'entity_reference' ? inline.label || ''
      : inline.type === 'math_inline' ? inline.latex
        : inline.type === 'image' ? typeof inline.props.alt === 'string' ? inline.props.alt : '' : '\n').join('')
  if (own) return own
  for (const child of block.children || []) {
    const value = noteBlockText(child)
    if (value) return value
  }
  return ''
}

function replaceNoteBlockPrimaryText(block: NoteBlock, text: string): NoteBlock {
  if (block.content?.length || !block.children?.length) {
    return { ...block, content: text ? [{ type: 'text', text }] : [] }
  }
  const [first, ...rest] = block.children
  return { ...block, children: [replaceNoteBlockPrimaryText(first, text), ...rest] }
}

function taskTodoText(title: string, content: string, previousText: string): string {
  const trimmedContent = content.trim()
  const characters = Array.from(trimmedContent)
  const generatedTitles = new Set([characters.slice(0, 10).join(''), characters.slice(0, 6).join('')])
  if (!/[|｜]/.test(previousText) && generatedTitles.has(title)) return trimmedContent
  return trimmedContent ? `${title} | ${trimmedContent}` : title
}

/** Mirror a note-generated task mutation into its exact source block while the
 * card transaction is still open. The block document is authoritative; all
 * compatibility/search/sync projections are rebuilt from the same document. */
function syncTaskMutationToSourceNote(
  target: ReturnType<typeof currentDatabase>,
  cardId: string,
  patch: CardMutationPatch,
  updatedAt: string
): number | undefined {
  if (!['title', 'content', 'status', 'executionStatus', 'lifecycleStatus'].some((key) => key in patch)) return undefined
  const card = target.prepare(`SELECT title,content,status,execution_status,lifecycle_status,
    source_note_id,source_note_block_id,source_note_missing FROM cards WHERE id=?`).get(cardId) as {
      title: string; content: string; status: string; execution_status: string; lifecycle_status: string
      source_note_id: string | null; source_note_block_id: string | null; source_note_missing: number
    } | undefined
  if (!card?.source_note_id || !card.source_note_block_id || card.source_note_missing) return undefined
  const stored = target.prepare('SELECT document_json,revision FROM note_documents WHERE note_id=?').get(card.source_note_id) as {
    document_json: string; revision: number
  } | undefined
  if (!stored?.document_json) return undefined
  const document = parseNoteBlockDocument(JSON.parse(stored.document_json) as unknown)
  let changed = false
  const visit = (blocks: NoteBlock[]): NoteBlock[] => blocks.map((block) => {
    if (block.id !== card.source_note_block_id) {
      const children = block.children?.length ? visit(block.children) : block.children
      return children === block.children ? block : { ...block, children }
    }
    if (block.type !== 'task_list_item') return block
    changed = true
    const deleted = card.lifecycle_status === 'deleted' || card.status === 'deleted'
    if (deleted) return {
      ...block,
      props: { ...(block.props || {}), boundTaskId: null, boundTaskTitle: card.title, bindingState: 'deleted' }
    }
    const previousText = noteBlockText(block)
    const withText = replaceNoteBlockPrimaryText(block, taskTodoText(card.title, card.content, previousText))
    return {
      ...withText,
      props: {
        ...(withText.props || {}), checked: card.status === 'done', boundTaskId: cardId,
        boundTaskTitle: card.title, bindingState: 'active',
        ...(card.status !== 'done' ? { reopenStatus: card.status === 'abandoned' ? 'abandoned' : card.status } : {})
      }
    }
  })
  const nextDocument: NoteBlockDocument = { ...document, blocks: visit(document.blocks) }
  if (!changed) {
    target.prepare('UPDATE cards SET source_note_missing=1 WHERE id=?').run(cardId)
    return undefined
  }
  if (JSON.stringify(nextDocument) === JSON.stringify(document)) return undefined
  const projection = projectNoteBlockDocument(nextDocument)
  const indexed = indexNoteBlockDocument(card.source_note_id, nextDocument)
  const nextRevision = Math.max(0, Number(stored.revision) || 0) + 1
  target.prepare(`UPDATE note_documents SET document_json=?,markdown_projection=?,plain_text_projection=?,
    revision=?,updated_at=?,record_version=record_version + 1 WHERE note_id=?`).run(
    JSON.stringify(nextDocument), projection.markdownProjection, projection.plainTextProjection,
    nextRevision, updatedAt, card.source_note_id)
  target.prepare('DELETE FROM note_blocks WHERE note_id=?').run(card.source_note_id)
  const insertBlock = target.prepare(`INSERT INTO note_blocks
    (block_id,note_id,parent_block_id,block_type,sort,text_preview,block_name,aliases_json,memo,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
  for (const block of indexed.blocks) insertBlock.run(
    block.blockId, card.source_note_id, block.parentBlockId, block.blockType, block.sort, block.textPreview,
    block.name, JSON.stringify(block.aliases), block.memo, updatedAt)
  const source = flattenNoteBlockDocument(nextDocument).find((row) => row.block.id === card.source_note_block_id)
  if (source) {
    const blockJson = JSON.stringify(source.block)
    target.prepare(`UPDATE note_block_sync SET block_json=?,updated_at=?,record_version=record_version + 1
      WHERE block_id=?`).run(blockJson, updatedAt, source.block.id)
    enqueueSyncChange(target, 'note_block', source.block.id, 'patch', { block: source.block, updatedAt })
  }
  if (card.lifecycle_status === 'deleted' || card.status === 'deleted') {
    // The todo remains in the note, but no longer points at the deleted task.
    // The trigger retains the task's historical source ids and marks them
    // missing, so restoring the task cannot silently recreate the binding.
    target.prepare(`DELETE FROM entity_references WHERE source_type='note_block' AND source_id=?
      AND target_type='card' AND target_id=? AND reference_kind='task_binding'`)
      .run(card.source_note_block_id, cardId)
  }
  target.prepare('UPDATE cards SET content=?,updated_at=?,record_version=record_version + 1 WHERE id=?')
    .run(projection.markdownProjection, updatedAt, card.source_note_id)
  enqueueSyncChange(target, 'note_document', card.source_note_id, 'patch', { format: 'blocks_v1', schemaVersion: 1, updatedAt })
  return nextRevision
}

/** Development-kernel writes use a separate SQLite connection, so mirror the
 * source-note projection immediately after that narrow card write completes. */
export function syncTaskSourceNote(cardIdValue: unknown, patchValue: unknown): number | undefined {
  if (typeof cardIdValue !== 'string' || !cardIdValue || !patchValue || typeof patchValue !== 'object' || Array.isArray(patchValue)) {
    throw new TypeError('Invalid source note synchronization')
  }
  const target = currentDatabase()
  const updatedAt = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    const revision = syncTaskMutationToSourceNote(target, cardIdValue, patchValue as CardMutationPatch, updatedAt)
    target.exec('COMMIT')
    return revision
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

/**
 * Apply a narrow card mutation directly on top of the latest database row.
 * Record versions are entity revisions, not field locks: content autosave,
 * title edits, tags, and status controls may legitimately follow each other
 * from different paged surfaces. Since this command writes only fields present
 * in the patch, rebasing it cannot restore unrelated stale values.
 */
export function patchCard(cardIdValue: unknown, patchValue: unknown, expectedVersionValue: unknown): CardMutationResult {
  if (typeof cardIdValue !== 'string' || !cardIdValue || !patchValue || typeof patchValue !== 'object' || Array.isArray(patchValue)) {
    throw new TypeError('Invalid card mutation')
  }
  const cardId = cardIdValue
  const patch = patchValue as CardMutationPatch
  const patchKeys = Object.keys(patch)
  if (patchKeys.some((key) => key !== 'addTagIds' && key !== 'removeTagIds' && !(key in CARD_PATCH_COLUMNS))) throw new TypeError('Invalid card mutation field')
  for (const tagIds of [patch.addTagIds, patch.removeTagIds]) {
    if (tagIds !== undefined && (!Array.isArray(tagIds) || tagIds.length > 500
      || tagIds.some((tagId) => typeof tagId !== 'string' || !tagId))) throw new TypeError('Invalid card tag delta')
  }
  const expectedVersion = expectedVersionValue == null ? null : Number(expectedVersionValue)
  if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) throw new TypeError('Invalid card version')
  const target = currentDatabase()
  const current = target.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as Record<string, unknown> | undefined
  if (!current) throw new Error(mainLocalize('找不到需要更新的卡片', 'The card to update could not be found'))
  if (expectedVersion !== null && Number(current.record_version) !== expectedVersion) {
    return { status: 'conflict', card: readCardMutationEntity(cardId) }
  }
  if ('content' in patch && (current.card_type === 'note' || current.kind === 'note')) {
    throw new Error(mainLocalize('笔记内容必须通过块编辑器保存', 'Note content must be saved through the block editor.'))
  }
  const assignments: string[] = []
  const values: Array<string | number | null> = []
  const effectiveFieldPatch: Record<string, unknown> = {}
  for (const [key, column] of Object.entries(CARD_PATCH_COLUMNS) as Array<[Exclude<keyof CardMutationPatch, 'addTagIds' | 'removeTagIds'>, string]>) {
    if (!(key in patch)) continue
    const value = patch[key]
    const sqlValue = value == null ? null
      : Array.isArray(value) ? JSON.stringify(value)
        : typeof value === 'boolean' ? Number(value) : value as string | number
    if (sqliteValuesEqual(current[column], sqlValue)) continue
    assignments.push(`${column} = ?`)
    values.push(sqlValue)
    effectiveFieldPatch[key] = value
  }
  const currentTagIds = new Set((target.prepare('SELECT tag_id FROM card_tags WHERE card_id = ?').all(cardId) as Array<{ tag_id: string }>)
    .map((row) => row.tag_id))
  const addTagIds = [...new Set(patch.addTagIds || [])].filter((tagId) => !currentTagIds.has(tagId))
  const removeTagIds = [...new Set(patch.removeTagIds || [])]
    .filter((tagId) => !addTagIds.includes(tagId) && currentTagIds.has(tagId))
  if (!assignments.length && !addTagIds.length && !removeTagIds.length) return { status: 'applied', card: readCardMutationEntity(cardId) }
  const updatedAt = new Date().toISOString()
  let sourceNoteRevision: number | undefined
  let affectedSourceTaskIds: string[] = []
  let affectedRecurrenceTaskIds: string[] = []
  inImmediateTransaction(target, () => {
    if (assignments.length) {
      const result = target.prepare(`UPDATE cards SET ${assignments.join(', ')}, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
        .run(...values, updatedAt, cardId)
      if (result.changes !== 1) {
        throw new Error(mainLocalize('找不到需要更新的卡片', 'The card to update could not be found'))
      }
    } else {
      const result = target.prepare(`UPDATE cards SET updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
        .run(updatedAt, cardId)
      if (result.changes !== 1) {
        throw new Error(mainLocalize('找不到需要更新的卡片', 'The card to update could not be found'))
      }
    }
    const removeTag = target.prepare('DELETE FROM card_tags WHERE card_id = ? AND tag_id = ?')
    for (const tagId of removeTagIds) removeTag.run(cardId, tagId)
    const insertTag = target.prepare('INSERT OR IGNORE INTO card_tags (card_id, tag_id) SELECT ?, id FROM tags WHERE id = ?')
    for (const tagId of addTagIds) insertTag.run(cardId, tagId)
    if (Boolean(current.repeat_enabled) && patch.repeatEnabled === false) {
      affectedRecurrenceTaskIds = (target.prepare(`SELECT id FROM cards
        WHERE parent_id=? AND (repeat_instance=1 OR generated_by_rule_id=?)`).all(cardId, cardId) as Array<{ id: string }>).map((row) => row.id)
      if (affectedRecurrenceTaskIds.length) {
        const detachInstance = target.prepare(`UPDATE cards SET repeat_instance=0,generated_by_rule_id=NULL,
          trigger_at=NULL,repeat_cycle_interval=NULL,repeat_cycle_unit=NULL,updated_at=?,record_version=record_version+1 WHERE id=?`)
        for (const childId of affectedRecurrenceTaskIds) {
          detachInstance.run(updatedAt, childId)
          enqueueSyncChange(target, 'card', childId, 'patch', {
            repeatInstance: false, generatedByRuleId: null, triggerAt: null,
            repeatCycleInterval: null, repeatCycleUnit: null, updatedAt
          })
        }
      }
    }
    const tagChanges = Object.fromEntries([
      ...removeTagIds.map((tagId) => [tagId, false] as const),
      ...addTagIds.map((tagId) => [tagId, true] as const)
    ])
    enqueueSyncChange(target, 'card', cardId, 'patch', {
      ...effectiveFieldPatch, ...(Object.keys(tagChanges).length ? { tagChanges } : {}), updatedAt
    })
    if (['availableAt', 'dueAt', 'status', 'executionStatus', 'lifecycleStatus'].some((key) => key in effectiveFieldPatch)) {
      reconcileCardReminders(target, cardId)
    }
    sourceNoteRevision = syncTaskMutationToSourceNote(target, cardId, patch, updatedAt)
    const resultingLifecycle = 'lifecycleStatus' in patch ? patch.lifecycleStatus : current.lifecycle_status
    const resultingLegacyStatus = 'status' in patch ? patch.status : current.status
    if ((current.card_type === 'note' || current.kind === 'note')
      && (resultingLifecycle === 'deleted' || resultingLegacyStatus === 'deleted')) {
      affectedSourceTaskIds = (target.prepare(`SELECT target_id FROM entity_references
        WHERE source_note_id=? AND target_type='card' AND reference_kind='task_binding'`).all(cardId) as Array<{ target_id: string }>)
        .map((row) => row.target_id)
      target.prepare(`DELETE FROM entity_references WHERE source_note_id=?
        AND target_type='card' AND reference_kind='task_binding'`).run(cardId)
    }
  })
  return {
    status: 'applied', card: readCardMutationEntity(cardId),
    ...(sourceNoteRevision !== undefined ? { sourceNoteRevision } : {}),
    ...(affectedSourceTaskIds.length ? { affectedSourceTaskIds } : {}),
    ...(affectedRecurrenceTaskIds.length ? { affectedRecurrenceTaskIds } : {})
  }
}

/** Apply related card patches and creations as one all-or-nothing SQLite commit. */
export function applyCardMutationBatch(value: unknown): CardMutationBatchResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid card mutation batch')
  const batch = value as CardMutationBatch
  if (!Array.isArray(batch.patches) || !Array.isArray(batch.creates)
    || batch.patches.length > 500 || batch.creates.length > 500
    || batch.deletes !== undefined && (!Array.isArray(batch.deletes) || batch.deletes.length > 500
      || batch.deletes.some((id) => typeof id !== 'string' || !id))
    || batch.positions !== undefined && (!Array.isArray(batch.positions) || batch.positions.length > 100_000)
    || batch.patches.some((item) => !item || typeof item.cardId !== 'string' || !item.cardId
      || !item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch))) {
    throw new TypeError('Invalid card mutation batch')
  }
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    const results = batch.patches.map((item) => patchCard(item.cardId, item.patch, item.expectedVersion))
    if (results.some((result) => result.status === 'conflict')) throw new Error('CARD_VERSION_CONFLICT')
    if (batch.creates.length) createCards(batch.creates)
    if (batch.positions?.length) saveCardPositions(batch.positions)
    const deletedIds = [...new Set(batch.deletes || [])].filter((id) => Boolean(target.prepare('SELECT 1 FROM cards WHERE id=?').get(id)))
    if (deletedIds.length) deleteCards(deletedIds)
    const resultIds = [...new Set([
      ...results.map((result) => result.card.id),
      ...batch.creates.map((card) => card.id),
      ...(batch.positions || []).map((position) => position.id)
    ])].filter((id) => !deletedIds.includes(id))
    return {
      cards: resultIds.map((id) => readCardMutationEntity(id)),
      sourceNoteRevisions: results.flatMap((result) => result.sourceNoteRevision !== undefined && result.card.sourceNoteId
        ? [{ cardId: result.card.id, noteId: result.card.sourceNoteId, revision: result.sourceNoteRevision }]
        : []),
      affectedSourceTaskIds: [...new Set(results.flatMap((result) => result.affectedSourceTaskIds || []))],
      affectedRecurrenceTaskIds: [...new Set(results.flatMap((result) => result.affectedRecurrenceTaskIds || []))],
      deletedIds
    }
  })
}

/** Commit project/kanban lifecycle changes and their derived card mutations together. */
export function applyWorkspaceMutationBatch(value: unknown): WorkspaceMutationBatchResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid workspace mutation batch')
  const batch = value as WorkspaceMutationBatch
  if (!batch.cards || typeof batch.cards !== 'object' || Array.isArray(batch.cards)
    || batch.boards !== undefined && (!Array.isArray(batch.boards) || batch.boards.length > 100
      || batch.boards.some((item) => !item || typeof item.boardId !== 'string' || !item.boardId
        || !item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch)))
    || batch.boardCreates !== undefined && (!Array.isArray(batch.boardCreates) || batch.boardCreates.length > 100)
    || batch.projects !== undefined && (!Array.isArray(batch.projects) || batch.projects.length > 100
      || batch.projects.some((item) => !item || typeof item.projectId !== 'string' || !item.projectId
        || !item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch)))
    || batch.projectCreates !== undefined && (!Array.isArray(batch.projectCreates) || batch.projectCreates.length > 100)
    || batch.tags !== undefined && (!Array.isArray(batch.tags) || batch.tags.length > 500
      || batch.tags.some((item) => !item || typeof item.tagId !== 'string' || !item.tagId
        || !item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch)))
    || batch.tagCreates !== undefined && (!Array.isArray(batch.tagCreates) || batch.tagCreates.length > 500)
    || batch.appStates !== undefined && (!Array.isArray(batch.appStates) || batch.appStates.length > 20
      || batch.appStates.some((item) => !item || !['display_settings', 'inbox_settings', 'important_settings', 'tag_view_settings', 'page_filter_settings', 'theme_settings', 'focus_settings', 'shortcuts', 'navigation'].includes(item.key)
        || !item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch)))
    || batch.permanentDeletes !== undefined && (!Array.isArray(batch.permanentDeletes) || batch.permanentDeletes.length > 100
      || batch.permanentDeletes.some((item) => !item || !['project', 'board', 'card', 'habit', 'tag'].includes(item.type)
        || typeof item.id !== 'string' || !item.id))
    || batch.projectLifecycles !== undefined && (!Array.isArray(batch.projectLifecycles) || batch.projectLifecycles.length > 100
      || batch.projectLifecycles.some((item) => !item || typeof item.projectId !== 'string' || !item.projectId))) {
    throw new TypeError('Invalid workspace mutation batch')
  }
  const target = currentDatabase()
  return inImmediateTransaction(target, () => {
    for (const item of batch.projectLifecycles || []) {
      saveProjectLifecycle(item.projectId, item.archivedAt, item.deletedAt)
    }
    for (const project of batch.projectCreates || []) createProject(project)
    for (const item of batch.projects || []) patchProject(item.projectId, item.patch)
    for (const board of batch.boardCreates || []) createBoard(board)
    for (const item of batch.boards || []) patchBoard(item.boardId, item.patch)
    for (const tag of batch.tagCreates || []) createTag(tag)
    for (const item of batch.tags || []) patchTag(item.tagId, item.patch)
    for (const item of batch.appStates || []) {
      if (item.key === 'navigation') saveNavigationState(item.patch.lastProjectId, item.patch.lastView)
      else patchSyncableAppState(item.key, item.patch)
    }
    const cards = applyCardMutationBatch(batch.cards)
    for (const item of batch.permanentDeletes || []) permanentlyDelete(item.type, item.id)
    return {
      ...cards,
      boardIds: [...new Set([
        ...(batch.boardCreates || []).map((board) => board.id),
        ...(batch.boards || []).map((item) => item.boardId)
      ])],
      projectIds: [...new Set([
        ...(batch.projectCreates || []).map((project) => project.id),
        ...(batch.projectLifecycles || []).map((item) => item.projectId),
        ...(batch.projects || []).map((item) => item.projectId)
      ])],
      tagIds: [...new Set([...(batch.tagCreates || []).map((tag) => tag.id), ...(batch.tags || []).map((item) => item.tagId)])],
      appStateKeys: [...new Set((batch.appStates || []).map((item) => item.key))],
      permanentlyDeleted: [...new Map((batch.permanentDeletes || []).map((item) => [`${item.type}:${item.id}`, item] as const)).values()]
    }
  })
}

/** Delete an exact set of transient cards without walking their descendants. */
export function deleteCards(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 500
    || value.some((id) => typeof id !== 'string' || !id)) throw new TypeError('Invalid card deletion batch')
  if (!value.length) return true
  const target = currentDatabase()
  const read = target.prepare('SELECT id FROM cards WHERE id = ?')
  const remove = target.prepare('DELETE FROM cards WHERE id = ?')
  return inImmediateTransaction(target, () => {
    for (const id of new Set(value as string[])) {
      // The requested ids may come from a paged renderer snapshot. Re-read
      // SQLite inside the transaction so a stale command cannot manufacture
      // a deletion event for an entity that no longer exists.
      if (!read.get(id)) continue
      enqueueSyncChange(target, 'card', id, 'delete', { deletedAt: new Date().toISOString() })
      remove.run(id)
    }
    return true
  })
}

/** Record one manually completed focus session and its aggregate atomically. */
export function recordFocusCredit(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid focus credit')
  const record = value as FocusRecord
  const targetType = record.targetType === 'project' || record.targetType === 'board' || record.targetType === 'global' ? record.targetType : 'card'
  if (typeof record.id !== 'string' || !record.id || typeof record.targetId !== 'string' || !record.targetId
    || typeof record.completedAt !== 'string' || !Number.isFinite(record.minutes) || record.minutes < 0
    || !Number.isFinite(record.pomodoros) || record.pomodoros < 0) throw new TypeError('Invalid focus credit')
  const target = currentDatabase()
  target.exec('BEGIN IMMEDIATE')
  try {
    const inserted = target.prepare(`
      INSERT INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(record.id, targetType, record.targetId, record.projectId || null, record.completedAt, record.minutes, record.pomodoros)
    if (inserted.changes === 0) {
      target.exec('COMMIT')
      return true
    }
    enqueueSyncChange(target, 'focus_record', record.id, 'upsert', { ...record, targetType })
    if (targetType !== 'global') {
      const table = targetType === 'project' ? 'projects' : targetType === 'board' ? 'boards' : 'cards'
      target.prepare(`UPDATE ${table}
        SET focus_minutes = focus_minutes + ?, pomodoro_count = pomodoro_count + ?,
          record_version = record_version + 1, updated_at = ? WHERE id = ?`)
        .run(record.minutes, record.pomodoros, record.completedAt, record.targetId)
      enqueueSyncChange(target, targetType, record.targetId, 'patch', {
        focusMinutesDelta: record.minutes, pomodoroCountDelta: record.pomodoros, updatedAt: record.completedAt
      })
    }
    target.exec('COMMIT')
    return true
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

/** Move one just-completed global focus record onto a concrete target without double-counting it. */
export function assignGlobalFocusRecord(recordIdValue: unknown, targetTypeValue: unknown, targetIdValue: unknown): FocusRecord {
  if (typeof recordIdValue !== 'string' || !recordIdValue || typeof targetIdValue !== 'string' || !targetIdValue
    || targetTypeValue !== 'project' && targetTypeValue !== 'board' && targetTypeValue !== 'card') {
    throw new TypeError('Invalid global focus assignment')
  }
  const recordId = recordIdValue
  const targetType = targetTypeValue
  const targetId = targetIdValue
  const target = currentDatabase()
  const existing = target.prepare(`
    SELECT id, target_type AS targetType, target_id AS targetId, project_id AS projectId,
      completed_at AS completedAt, minutes, pomodoros
    FROM focus_records WHERE id = ?
  `).get(recordId) as FocusRecord | undefined
  if (!existing) throw new Error('Focus record not found')
  if (existing.targetType !== 'global') {
    if (existing.targetType === targetType && existing.targetId === targetId) return existing
    throw new Error('Focus record was already assigned')
  }

  let projectId: string | null = null
  let targetExists = false
  if (targetType === 'project') {
    targetExists = Boolean(target.prepare('SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL AND archived_at IS NULL').get(targetId))
    projectId = targetId
  } else if (targetType === 'board') {
    const row = target.prepare(`SELECT b.project_id AS projectId FROM boards b JOIN projects p ON p.id = b.project_id
      WHERE b.id = ? AND b.deleted_at IS NULL AND b.status NOT IN ('archived', 'deleted')
        AND p.deleted_at IS NULL AND p.archived_at IS NULL`).get(targetId) as { projectId: string } | undefined
    targetExists = Boolean(row)
    projectId = row?.projectId || null
  } else {
    const row = target.prepare(`SELECT NULLIF(b.project_id, '') AS projectId FROM cards c JOIN boards b ON b.id = c.board_id
      LEFT JOIN projects p ON p.id = b.project_id
      WHERE c.id = ? AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
        AND COALESCE(c.card_type, CASE WHEN c.is_directory = 1 THEN 'directory' WHEN c.repeat_enabled = 1 THEN 'recurrence_rule'
          WHEN c.kind = 'note' THEN 'note' ELSE 'task' END) = 'task'
        AND b.deleted_at IS NULL AND b.status NOT IN ('archived', 'deleted')
        AND (b.project_id = '' OR (p.deleted_at IS NULL AND p.archived_at IS NULL))`).get(targetId) as { projectId: string | null } | undefined
    targetExists = Boolean(row)
    projectId = row?.projectId || null
  }
  if (!targetExists) throw new Error('Focus assignment target is unavailable')

  const now = new Date().toISOString()
  const assigned: FocusRecord = { ...existing, targetType, targetId, projectId }
  target.exec('BEGIN IMMEDIATE')
  try {
    const updated = target.prepare(`UPDATE focus_records SET target_type = ?, target_id = ?, project_id = ?,
      record_version = record_version + 1 WHERE id = ? AND target_type = 'global'`)
      .run(targetType, targetId, projectId, recordId)
    if (updated.changes !== 1) throw new Error('Focus record was already assigned')
    const table = targetType === 'project' ? 'projects' : targetType === 'board' ? 'boards' : 'cards'
    target.prepare(`UPDATE ${table} SET focus_minutes = focus_minutes + ?, pomodoro_count = pomodoro_count + ?,
      record_version = record_version + 1, updated_at = ? WHERE id = ?`)
      .run(existing.minutes, existing.pomodoros, now, targetId)
    enqueueSyncChange(target, 'focus_record', recordId, 'upsert', { ...assigned })
    enqueueSyncChange(target, targetType, targetId, 'patch', {
      focusMinutesDelta: existing.minutes, pomodoroCountDelta: existing.pomodoros, updatedAt: now
    })
    target.exec('COMMIT')
    return assigned
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

/** Persist drag/reparent results without cloning or rewriting card contents. */
export function saveCardPositions(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 100_000) throw new TypeError('Invalid card positions')
  const positions = value as Array<{ id?: unknown; boardId?: unknown; parentId?: unknown; sort?: unknown }>
  if (positions.some((position) => !position || typeof position.id !== 'string' || !position.id
    || typeof position.boardId !== 'string' || !position.boardId
    || position.parentId !== null && typeof position.parentId !== 'string'
    || typeof position.sort !== 'number' || !Number.isFinite(position.sort))) throw new TypeError('Invalid card positions')
  const normalized = [...new Map((positions as Array<{ id: string; boardId: string; parentId: string | null; sort: number }>)
    .map((position) => [position.id, position] as const)).values()]
  const target = currentDatabase()
  const readPosition = target.prepare('SELECT board_id, parent_id, sort, card_type, kind, repeat_enabled FROM cards WHERE id = ?')
  const requestedPositions = new Map(normalized.map((position) => [position.id, position] as const))
  const updatedAt = new Date().toISOString()
  return inImmediateTransaction(target, () => {
    for (const position of normalized) {
      const previous = readPosition.get(position.id) as (StructuralCardRow & { parent_id: string | null; sort: number }) | undefined
      if (!previous) continue
      if (position.parentId) {
        if (position.parentId === position.id) throw new Error(mainLocalize('卡片不能成为自己的上级', 'A card cannot be its own parent.'))
        const parent = readPosition.get(position.parentId) as (StructuralCardRow & { parent_id: string | null; sort: number }) | undefined
        const parentBoardId = requestedPositions.get(position.parentId)?.boardId || parent?.board_id
        if (!parent || parentBoardId !== position.boardId || !acceptsStructuralChild(parent, previous.card_type)) {
          throw new Error(mainLocalize('不能把卡片放到这个上级下面', 'This card cannot use the selected structural parent.'))
        }
      }
      const assignments: string[] = []
      const values: Array<string | number | null> = []
      const patch: Record<string, unknown> = {}
      if (previous.board_id !== position.boardId) {
        assignments.push('board_id = ?'); values.push(position.boardId); patch.boardId = position.boardId
      }
      if (previous.parent_id !== position.parentId) {
        assignments.push('parent_id = ?'); values.push(position.parentId); patch.parentId = position.parentId
      }
      if (Number(previous.sort) !== position.sort) {
        assignments.push('sort = ?'); values.push(position.sort); patch.sort = position.sort
      }
      if (!assignments.length) continue
      target.prepare(`UPDATE cards SET ${assignments.join(', ')}, updated_at = ?, record_version = record_version + 1 WHERE id = ?`)
        .run(...values, updatedAt, position.id)
      enqueueSyncChange(target, 'card', position.id, 'patch', { ...patch, updatedAt })
      if (previous.board_id !== position.boardId) {
        // Descendants may not be resident after hierarchy paging. Move their
        // persisted ownership with the parent without requiring a renderer snapshot.
        // Match by primary key instead of joining the entire cards index.
        // UNION de-duplicates ids even if legacy data has a parent cycle.
        const descendants = target.prepare(`
          WITH RECURSIVE descendants(id) AS (
            SELECT id FROM cards WHERE parent_id = ?
            UNION
            SELECT child.id FROM cards child JOIN descendants ON child.parent_id = descendants.id
          )
          UPDATE cards SET board_id = ?, updated_at = ?, record_version = record_version + 1
          WHERE id IN (SELECT id FROM descendants) AND board_id <> ?
          RETURNING id
        `).all(position.id, position.boardId, updatedAt, position.boardId) as Array<{ id: string }>
        for (const descendant of descendants) enqueueSyncChange(target, 'card', descendant.id, 'patch', { boardId: position.boardId, updatedAt })
      }
    }
    return true
  })
}

function mergePageFilterSettings(patch: Record<string, unknown>): boolean {
  const target = currentDatabase()
  target.exec('BEGIN IMMEDIATE')
  try {
    const row = target.prepare("SELECT value_json FROM app_state WHERE key = 'page_filter_settings'").get() as { value_json: string } | undefined
    let current: Record<string, unknown> = {}
    try {
      const parsed = row ? JSON.parse(row.value_json) as unknown : null
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
    } catch { /* Replace malformed settings with the validated patch. */ }
    const effectivePatch = shallowPatchDifference(current, patch)
    if (!Object.keys(effectivePatch).length) {
      target.exec('COMMIT')
      return true
    }
    const merged = { ...current, ...effectivePatch }
    const updatedAt = new Date().toISOString()
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('page_filter_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
        record_version=app_state.record_version + 1
    `).run(JSON.stringify(merged), updatedAt)
    enqueueSyncChange(target, 'app_state', 'page_filter_settings', 'patch', { patch: effectivePatch, updatedAt })
    target.exec('COMMIT')
    return true
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

export function savePageNavigation(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid page navigation')
  const patch = value as { selectedTagId?: unknown }
  if (patch.selectedTagId !== null && patch.selectedTagId !== undefined && typeof patch.selectedTagId !== 'string') throw new TypeError('Invalid selected tag')
  return patch.selectedTagId === undefined ? true : mergePageFilterSettings({ selectedTagId: patch.selectedTagId })
}

export function patchTagViewSettings(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid view settings patch')
  const target = currentDatabase()
  target.exec('BEGIN IMMEDIATE')
  try {
    const row = target.prepare("SELECT value_json FROM app_state WHERE key = 'tag_view_settings'").get() as { value_json: string } | undefined
    let current: Record<string, unknown> = {}
    try {
      const parsed = row ? JSON.parse(row.value_json) as unknown : null
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
    } catch { /* Replace malformed settings with the bounded patch. */ }
    const effectivePatch = jsonPatchDifference(current, value as Record<string, unknown>)
    if (!Object.keys(effectivePatch).length) {
      target.exec('COMMIT')
      return true
    }
    const merged = mergeJsonObjects(current, effectivePatch)
    const updatedAt = new Date().toISOString()
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('tag_view_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
        record_version=app_state.record_version + 1
    `).run(JSON.stringify(merged), updatedAt)
    enqueueSyncChange(target, 'app_state', 'tag_view_settings', 'patch', { patch: effectivePatch, updatedAt })
    target.exec('COMMIT')
    return true
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

export function patchPageFocusTarget(pageKeyValue: unknown, value: unknown): boolean {
  if (typeof pageKeyValue !== 'string' || !pageKeyValue) throw new TypeError('Invalid page focus key')
  if (value !== null && (!value || typeof value !== 'object' || Array.isArray(value))) throw new TypeError('Invalid page focus target')
  const candidate = value as { type?: unknown; id?: unknown } | null
  if (candidate && ((candidate.type !== 'board' && candidate.type !== 'card') || typeof candidate.id !== 'string' || !candidate.id)) {
    throw new TypeError('Invalid page focus target')
  }
  const target = currentDatabase()
  const row = target.prepare("SELECT value_json FROM app_state WHERE key = 'page_filter_settings'").get() as { value_json: string } | undefined
  let pageFocusTargets: Record<string, unknown> = {}
  try {
    const parsed = row ? JSON.parse(row.value_json) as { pageFocusTargets?: unknown } : null
    if (parsed?.pageFocusTargets && typeof parsed.pageFocusTargets === 'object' && !Array.isArray(parsed.pageFocusTargets)) {
      pageFocusTargets = { ...parsed.pageFocusTargets as Record<string, unknown> }
    }
  } catch { /* Recreate the bounded focus-target map. */ }
  if (candidate) pageFocusTargets[pageKeyValue] = { type: candidate.type, id: candidate.id }
  else delete pageFocusTargets[pageKeyValue]
  return mergePageFilterSettings({ pageFocusTargets })
}

export function patchPageFilterSettings(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid page filter settings patch')
  const patch = value as Record<string, unknown>
  const allowed = new Set([
    'sidebarOrder', 'sidebarPinned', 'projectFocusEnabled', 'projectFocusIds', 'collapsedCardIds', 'nowSkippedUntil', 'nowTodayDate', 'nowTodayCardIds', 'nowBoardOrder', 'nowBoardHeights', 'nowPrimaryCardId', 'nowPrimaryExpiresAt', 'habitView', 'settingsLocation', 'scheduleTab', 'calendarView', 'calendarProjectIds', 'scheduleProjectIds', 'overdueProjectIds', 'statisticsProjectIds',
    'focusedProjectFilters', 'habitProjectIds', 'habitStatisticsRange',
    'calendarFilter', 'scheduleFilter', 'overdueFilter', 'calendarFlaggedOnly', 'scheduleFlaggedOnly', 'overdueFlaggedOnly',
    'importantProjectIds', 'tagProjectIds', 'tagFilter', 'childDisplaySettings', 'mergeRepeats', 'search'
  ])
  if (Object.keys(patch).some((key) => !allowed.has(key))) throw new TypeError('Invalid page filter settings patch field')
  const sidebarIds = new Set(['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics'])
  for (const key of ['sidebarOrder', 'sidebarPinned'] as const) {
    const value = patch[key]
    if (value !== undefined && (!Array.isArray(value) || value.length > sidebarIds.size
      || value.some((id) => typeof id !== 'string' || !sidebarIds.has(id))
      || new Set(value).size !== value.length)) throw new TypeError(`Invalid ${key}`)
  }
  if (patch.projectFocusEnabled !== undefined && typeof patch.projectFocusEnabled !== 'boolean') {
    throw new TypeError('Invalid project focus state')
  }
  if (patch.projectFocusIds !== undefined && (!Array.isArray(patch.projectFocusIds)
    || patch.projectFocusIds.length > 1000
    || patch.projectFocusIds.some((id) => typeof id !== 'string' || !id || id.length > 128))) {
    throw new TypeError('Invalid project focus ids')
  }
  if (patch.collapsedCardIds !== undefined && (!Array.isArray(patch.collapsedCardIds)
    || patch.collapsedCardIds.length > 10000
    || patch.collapsedCardIds.some((id) => typeof id !== 'string' || !id || id.length > 128))) {
    throw new TypeError('Invalid collapsed card ids')
  }
  if (patch.nowSkippedUntil !== undefined) {
    if (!patch.nowSkippedUntil || typeof patch.nowSkippedUntil !== 'object' || Array.isArray(patch.nowSkippedUntil)) throw new TypeError('Invalid Now skip settings')
    const entries = Object.entries(patch.nowSkippedUntil as Record<string, unknown>)
    if (entries.length > 1000 || entries.some(([cardId, until]) => !cardId || cardId.length > 128
      || typeof until !== 'string' || !Number.isFinite(new Date(until).getTime()))) throw new TypeError('Invalid Now skip settings')
  }
  if (patch.nowTodayDate !== undefined && patch.nowTodayDate !== null
    && (typeof patch.nowTodayDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(patch.nowTodayDate))) throw new TypeError('Invalid Now date')
  if (patch.nowTodayCardIds !== undefined && (!Array.isArray(patch.nowTodayCardIds)
    || patch.nowTodayCardIds.length > 100
    || patch.nowTodayCardIds.some((id) => typeof id !== 'string' || !id || id.length > 128))) throw new TypeError('Invalid Now card ids')
  if (patch.nowBoardOrder !== undefined && (!Array.isArray(patch.nowBoardOrder)
    || patch.nowBoardOrder.length > 20
    || patch.nowBoardOrder.some((id) => typeof id !== 'string' || !id || id.length > 64))) throw new TypeError('Invalid Now kanban order')
  if (patch.nowBoardHeights !== undefined) {
    if (!patch.nowBoardHeights || typeof patch.nowBoardHeights !== 'object' || Array.isArray(patch.nowBoardHeights)) throw new TypeError('Invalid Now kanban heights')
    const entries = Object.entries(patch.nowBoardHeights as Record<string, unknown>)
    if (entries.length > 20 || entries.some(([boardId, height]) => !boardId || boardId.length > 64
      || !Number.isFinite(height) || Number(height) < 160 || Number(height) > 10000)) throw new TypeError('Invalid Now kanban heights')
  }
  if (patch.nowPrimaryCardId !== undefined && patch.nowPrimaryCardId !== null
    && (typeof patch.nowPrimaryCardId !== 'string' || !patch.nowPrimaryCardId || patch.nowPrimaryCardId.length > 128)) throw new TypeError('Invalid Now primary card')
  if (patch.nowPrimaryExpiresAt !== undefined && patch.nowPrimaryExpiresAt !== null
    && (typeof patch.nowPrimaryExpiresAt !== 'string' || !Number.isFinite(new Date(patch.nowPrimaryExpiresAt).getTime()))) throw new TypeError('Invalid Now primary expiry')
  const validProjectIds = (ids: unknown): boolean => Array.isArray(ids) && ids.length <= 1000
    && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)
  if (patch.habitProjectIds !== undefined && !validProjectIds(patch.habitProjectIds)) throw new TypeError('Invalid habit projects')
  if (patch.focusedProjectFilters !== undefined) {
    const filters = patch.focusedProjectFilters
    if (!filters || typeof filters !== 'object' || Array.isArray(filters)
      || Object.entries(filters).some(([key, ids]) => !['calendar', 'schedule', 'tags', 'important', 'overdue', 'statistics', 'habits'].includes(key)
        || !validProjectIds(ids))) throw new TypeError('Invalid focused project filters')
  }
  if (patch.habitStatisticsRange !== undefined && (typeof patch.habitStatisticsRange !== 'string'
    || !['7d', '30d', '90d', '1y', 'all'].includes(patch.habitStatisticsRange))) throw new TypeError('Invalid habit statistics range')
  if (patch.habitView !== undefined && patch.habitView !== 'week' && patch.habitView !== 'month') throw new TypeError('Invalid habit view')
  if (patch.settingsLocation !== undefined) {
    if (!patch.settingsLocation || typeof patch.settingsLocation !== 'object' || Array.isArray(patch.settingsLocation)) {
      throw new TypeError('Invalid settings location')
    }
    const location = patch.settingsLocation as Record<string, unknown>
    if (!['data', 'sync', 'display', 'shortcuts', 'card', 'system'].includes(String(location.tab))
      || (location.dataTab !== undefined && location.dataTab !== 'archived' && location.dataTab !== 'deleted')) {
      throw new TypeError('Invalid settings location')
    }
  }
  if (!Object.keys(patch).length) return true
  return mergePageFilterSettings(patch)
}

export function saveFocusState(value: unknown): boolean {
  let focus: StoredFocus | null = null
  if (value !== null) {
    if (!value || typeof value !== 'object') return false
    const candidate = value as Partial<StoredFocus>
    if (typeof candidate.cardId !== 'string' || !candidate.cardId
      || typeof candidate.running !== 'boolean' || !Number.isFinite(candidate.startedAt)
      || !Number.isFinite(candidate.endsAt) || !Number.isFinite(candidate.remainingMs)
      || !Number.isFinite(candidate.durationMs)) return false
    focus = {
      cardId: candidate.cardId,
      targetType: candidate.targetType === 'board' || candidate.targetType === 'project' ? candidate.targetType : 'card',
      startedAt: Number(candidate.startedAt), endsAt: Number(candidate.endsAt),
      remainingMs: Number(candidate.remainingMs), durationMs: Number(candidate.durationMs), running: candidate.running
    }
  }
  const target = currentDatabase()
  const serialized = JSON.stringify(focus)
  const current = target.prepare("SELECT value_json FROM app_state WHERE key = 'focus'").get() as { value_json?: string } | undefined
  if (current?.value_json === serialized) return true
  const now = new Date().toISOString()
  target.prepare(`
    INSERT INTO app_state (key, value_json, updated_at) VALUES ('focus', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at,
      record_version=app_state.record_version + 1
  `).run(serialized, now)
  return true
}

export function completeFocusSession(value: unknown): boolean {
  if (!value || typeof value !== 'object') throw new TypeError('Invalid completed focus')
  const focus = value as Partial<StoredFocus> & { completedAt?: unknown; recordId?: unknown }
  if (typeof focus.cardId !== 'string' || !focus.cardId || !Number.isFinite(focus.endsAt)
    || !Number.isFinite(focus.durationMs) || typeof focus.completedAt !== 'string'
    || typeof focus.recordId !== 'string' || !focus.recordId) throw new TypeError('Invalid completed focus')
  const targetType = focus.targetType === 'board' || focus.targetType === 'project' || focus.targetType === 'global' ? focus.targetType : 'card'
  const target = currentDatabase()
  const focusRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'focus'").get() as { value_json: string } | undefined
  let storedFocus: Partial<StoredFocus> | null = null
  try { storedFocus = focusRow ? JSON.parse(focusRow.value_json) as Partial<StoredFocus> : null } catch { return false }
  if (storedFocus?.cardId !== focus.cardId || storedFocus.endsAt !== focus.endsAt) return false
  const minutes = Math.max(0, Number(focus.durationMs) / 60_000)
  const projectId = targetType === 'project'
    ? focus.cardId
    : targetType === 'board'
      ? (target.prepare('SELECT project_id FROM boards WHERE id = ?').get(focus.cardId) as { project_id?: string } | undefined)?.project_id || null
      : (target.prepare('SELECT b.project_id FROM cards c JOIN boards b ON b.id = c.board_id WHERE c.id = ?').get(focus.cardId) as { project_id?: string } | undefined)?.project_id || null
  target.exec('BEGIN IMMEDIATE')
  try {
    const focusRecordId = focus.recordId
    target.prepare(`
      INSERT INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(focusRecordId, targetType, focus.cardId, projectId, focus.completedAt, minutes)
    enqueueSyncChange(target, 'focus_record', focusRecordId, 'upsert', {
      id: focusRecordId, targetType, targetId: focus.cardId, projectId, completedAt: focus.completedAt, minutes, pomodoros: 1
    })
    if (targetType === 'project') {
      target.prepare('UPDATE projects SET focus_minutes = focus_minutes + ?, pomodoro_count = pomodoro_count + 1, record_version = record_version + 1, updated_at = ? WHERE id = ?')
        .run(minutes, focus.completedAt, focus.cardId)
    } else if (targetType === 'board') {
      target.prepare('UPDATE boards SET focus_minutes = focus_minutes + ?, pomodoro_count = pomodoro_count + 1, record_version = record_version + 1, updated_at = ? WHERE id = ?')
        .run(minutes, focus.completedAt, focus.cardId)
    } else if (targetType === 'card') {
      target.prepare('UPDATE cards SET focus_minutes = focus_minutes + ?, pomodoro_count = pomodoro_count + 1, record_version = record_version + 1, updated_at = ? WHERE id = ?')
        .run(minutes, focus.completedAt, focus.cardId)
    }
    if (targetType !== 'global') enqueueSyncChange(target, targetType, focus.cardId, 'patch', { focusMinutesDelta: minutes, pomodoroCountDelta: 1, updatedAt: focus.completedAt })
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('focus', 'null', ?)
      ON CONFLICT(key) DO UPDATE SET value_json='null', updated_at=excluded.updated_at,
        record_version=app_state.record_version + 1
    `).run(focus.completedAt)
    target.exec('COMMIT')
    return true
  } catch (error) {
    target.exec('ROLLBACK')
    throw error
  }
}

export function addQuickInboxCard(titleValue: string, contentValue: string): StoredCard {
  const title = titleValue.trim()
  if (!title) throw new Error(mainLocalize('标题不能为空', 'Title cannot be empty'))
  const content = contentValue.trim()
  const target = currentDatabase()
  const now = new Date().toISOString()
  const boardId = INBOX_BOARD_ID
  const cardId = crypto.randomUUID()
  target.exec('BEGIN IMMEDIATE')
  try {
    target.prepare(`
      INSERT INTO boards
        (id, project_id, title, title_auto_generated, color, sort, filter_staged, filter_in_progress, filter_done, filter_deleted, created_at, updated_at, deleted_at)
      VALUES (?, '', ?, 1, '#aeb1b9', -1, 1, 1, 0, 0, ?, ?, NULL)
      ON CONFLICT(id) DO UPDATE SET title_auto_generated=1, deleted_at=NULL, updated_at=excluded.updated_at
    `).run(boardId, INBOX_BOARD_TITLE, now, now)
    const sort = (target.prepare(
      'SELECT COALESCE(MIN(sort), 0) - 1 AS sort FROM cards WHERE board_id = ? AND deleted_at IS NULL'
    ).get(boardId) as { sort: number }).sort
    target.prepare(`
      INSERT INTO cards
        (id, board_id, parent_id, title, title_auto_generated, content, status, flagged, due_at, trigger_at,
         available_at, started_at, repeat_enabled, repeat_instance, is_directory, repeat_interval, repeat_unit,
         repeat_auto_abandon_enabled, repeat_auto_abandon_after, repeat_due_enabled, repeat_due_interval, repeat_due_unit,
         repeat_cycle_interval, repeat_cycle_unit, sort, focus_minutes,
         pomodoro_count, created_at, updated_at, deleted_at)
      VALUES (?, ?, NULL, ?, 0, ?, 'in_progress', 0, NULL, NULL, NULL, ?, 0, 0, 0, 1, 'day', 0, 1, 0, 1, 'hour', NULL, NULL, ?, 0, 0, ?, ?, NULL)
    `).run(cardId, boardId, title, content, now, sort, now, now)
    enqueueSyncChange(target, 'card', cardId, 'upsert', { id: cardId, boardId, parentId: null, title, content, sort, createdAt: now, updatedAt: now })
    target.exec('COMMIT')
    return {
      id: cardId, boardId, parentId: null, title, titleAutoGenerated: false, content, status: 'in_progress', flagged: false,
      kind: 'task', noteArchivedAt: null,
      dueAt: null, triggerAt: null, availableAt: null, startedAt: now,
      repeatEnabled: false, repeatPaused: false, repeatPausedAt: null, repeatInstance: false, isDirectory: false, repeatInterval: 1, repeatUnit: 'day', repeatStart: null,
      repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: 'hour',
      repeatCycleInterval: null, repeatCycleUnit: null,
      tagIds: [],
      childMode: 'parallel', sort,
      focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: null, statusChangedAt: null, createdAt: now, updatedAt: now
    }
  } catch (error) {
    target.exec('ROLLBACK')
    throw error
  }
}

/** Restore one lifecycle entity without requiring its project or kanban in renderer memory. */
export function restoreEntity(typeValue: unknown, idValue: unknown): boolean {
  if (typeValue !== 'project' && typeValue !== 'board' && typeValue !== 'card' && typeValue !== 'habit' && typeValue !== 'tag') throw new TypeError('Invalid restore entity type')
  if (typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid restore entity id')
  const target = currentDatabase()
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    if (typeValue === 'project') {
      target.prepare('UPDATE projects SET archived_at = NULL, deleted_at = NULL, updated_at = ?, record_version = record_version + 1 WHERE id = ?')
        .run(now, idValue)
    } else if (typeValue === 'board') {
      target.prepare("UPDATE boards SET status = 'active', status_changed_at = NULL, deleted_at = NULL, updated_at = ?, record_version = record_version + 1 WHERE id = ?")
        .run(now, idValue)
    } else if (typeValue === 'habit') {
      target.prepare('UPDATE habits SET archived_at = NULL, deleted_at = NULL, updated_at = ?, record_version = record_version + 1 WHERE id = ?')
        .run(now, idValue)
    } else if (typeValue === 'tag') {
      target.prepare('UPDATE tags SET deleted_at = NULL, updated_at = ?, record_version = record_version + 1 WHERE id = ?').run(now, idValue)
    } else {
      const row = target.prepare('SELECT status, lifecycle_status, deleted_at, status_changed_at FROM cards WHERE id = ?').get(idValue) as {
        status: string; lifecycle_status: string; deleted_at: string | null; status_changed_at: string | null
      } | undefined
      if (!row) throw new Error('Card not found')
      const restoringDeleted = row.status === 'deleted' || row.lifecycle_status === 'deleted' || Boolean(row.deleted_at)
      if (!restoringDeleted) {
        target.prepare(`UPDATE cards SET lifecycle_status = 'normal', note_archived_at = NULL, deleted_at = NULL,
          updated_at = ?, record_version = record_version + 1 WHERE id = ?`).run(now, idValue)
      } else target.prepare(`
        WITH RECURSIVE branch(id, path) AS (
          SELECT id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT child.id, branch.path || child.id || ',' FROM cards child JOIN branch ON child.parent_id = branch.id
          WHERE instr(branch.path, ',' || child.id || ',') = 0
        )
        UPDATE cards SET
          status = CASE WHEN status = 'deleted' AND status_changed_at IS ? THEN COALESCE(NULLIF(status_before_delete, ''), 'in_progress') ELSE status END,
          execution_status = CASE WHEN status = 'deleted' AND status_changed_at IS ?
            THEN CASE WHEN status_before_delete = 'abandoned' THEN 'paused' ELSE COALESCE(NULLIF(status_before_delete, ''), 'in_progress') END
            ELSE execution_status END,
          lifecycle_status = CASE WHEN id = ? OR (status = 'deleted' AND status_changed_at IS ?) THEN 'normal' ELSE lifecycle_status END,
          note_archived_at = CASE WHEN id = ? THEN NULL ELSE note_archived_at END,
          deleted_at = CASE WHEN id = ? OR (status = 'deleted' AND status_changed_at IS ?) THEN NULL ELSE deleted_at END,
          status_before_delete = CASE WHEN status = 'deleted' AND status_changed_at IS ? THEN NULL ELSE status_before_delete END,
          status_changed_at = CASE WHEN status = 'deleted' AND status_changed_at IS ? THEN NULL ELSE status_changed_at END,
          updated_at = ?, record_version = record_version + 1
        WHERE id IN (SELECT id FROM branch)
          AND (id = ? OR (status = 'deleted' AND status_changed_at IS ?))
      `).run(idValue, row.status_changed_at, row.status_changed_at, idValue, row.status_changed_at,
        idValue, idValue, row.status_changed_at, row.status_changed_at, row.status_changed_at,
        now, idValue, row.status_changed_at)
    }
    enqueueSyncChange(target, typeValue, idValue, 'patch', typeValue === 'habit'
      ? { archivedAt: null, deletedAt: null, updatedAt: now } : { restoredAt: now })
    target.exec('COMMIT')
    return true
  } catch (error) {
    target.exec('ROLLBACK')
    throw error
  }
}
