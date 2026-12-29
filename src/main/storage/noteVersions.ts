import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { NoteVersion, NoteVersionKind, NoteVersionPage, StoredNoteDocument } from '../../shared/types'
import { parseNoteBlockDocument } from '../../shared/utils/noteBlocks'
import { currentDatabase, databasePath } from './connection'
import { loadNoteDocument } from './reader'
import { saveNoteBlockDocument } from './writer'
import { ensureNoteVersionSchema } from './schema'

const VERSION_LIMIT = 100

function hashVersion(format: string, document: string | null, markdown: string): string {
  return createHash('sha256').update(format).update('\0').update(document || '').update('\0').update(markdown).digest('hex')
}

function versionAssetNames(documentJson: string, markdown: string): string[] {
  const names = new Set<string>()
  for (const match of `${documentJson}\n${markdown}`.matchAll(/yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))/gi)) {
    names.add(match[1].toLowerCase())
  }
  return [...names].sort()
}

export function missingVersionAssetNames(names: string[]): string[] {
  const root = join(dirname(databasePath), 'assets', 'images')
  return names.filter((name) => !existsSync(join(root, name)))
}

export function captureCurrentNoteVersion(noteIdValue: unknown, kind: NoteVersionKind, nameValue?: unknown): NoteVersion {
  if (typeof noteIdValue !== 'string' || !noteIdValue) throw new TypeError('Invalid note id')
  const noteId = noteIdValue
  const name = typeof nameValue === 'string' && nameValue.trim() ? nameValue.trim().slice(0, 120) : null
  const source = loadNoteDocument(noteId)
  const documentJson = JSON.stringify(source.document)
  const contentHash = hashVersion(source.format, documentJson, source.markdownProjection)
  const assetNames = versionAssetNames(documentJson, source.markdownProjection)
  const target = currentDatabase()
  ensureNoteVersionSchema(target)
  const latest = target.prepare(`SELECT * FROM note_versions WHERE note_id=? AND content_hash=?
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(noteId, contentHash) as Record<string, unknown> | undefined
  if (latest && kind === 'automatic') return versionFromRow(latest)
  const version: NoteVersion = {
    id: randomUUID(), noteId, format: source.format, schemaVersion: source.schemaVersion,
    document: source.document, markdown: source.markdownProjection, plainText: source.plainTextProjection,
    sourceRevision: source.revision, kind, name, pinned: kind !== 'automatic', assetNames,
    missingAssetNames: missingVersionAssetNames(assetNames), createdAt: new Date().toISOString()
  }
  target.exec('BEGIN IMMEDIATE')
  try {
    target.prepare(`INSERT INTO note_versions(id,note_id,format,schema_version,document_json,markdown,plain_text,
      source_revision,kind,name,pinned,content_hash,asset_manifest_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      version.id, noteId, version.format, version.schemaVersion, documentJson, version.markdown, version.plainText,
      version.sourceRevision, version.kind, version.name, version.pinned ? 1 : 0, contentHash,
      JSON.stringify(assetNames), version.createdAt)
    target.prepare("DELETE FROM note_versions WHERE pinned=0 AND created_at < ?")
      .run(new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString())
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
  return version
}

export function captureAutomaticNoteVersion(noteId: string): void {
  const target = currentDatabase()
  ensureNoteVersionSchema(target)
  const recent = target.prepare(`SELECT created_at FROM note_versions WHERE note_id=? AND kind='automatic'
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(noteId) as { created_at?: string } | undefined
  if (recent?.created_at && Date.now() - Date.parse(recent.created_at) < 10 * 60_000) return
  captureCurrentNoteVersion(noteId, 'automatic')
}

export function loadNoteVersions(noteIdValue: unknown, cursorValue?: unknown, limitValue?: unknown): NoteVersionPage {
  if (typeof noteIdValue !== 'string' || !noteIdValue) throw new TypeError('Invalid note id')
  const cursor = cursorValue && typeof cursorValue === 'object' && !Array.isArray(cursorValue)
    ? cursorValue as { createdAt?: unknown; id?: unknown } : null
  const limit = Math.max(1, Math.min(VERSION_LIMIT, Number(limitValue) || 30))
  const target = currentDatabase()
  ensureNoteVersionSchema(target)
  const rows = target.prepare(`SELECT * FROM note_versions WHERE note_id=?
    ${typeof cursor?.createdAt === 'string' && typeof cursor.id === 'string' ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''}
    ORDER BY created_at DESC,id DESC LIMIT ?`).all(...(typeof cursor?.createdAt === 'string' && typeof cursor.id === 'string'
      ? [noteIdValue, cursor.createdAt, cursor.createdAt, cursor.id, limit + 1] : [noteIdValue, limit + 1])) as Record<string, unknown>[]
  const hasMore = rows.length > limit
  const items = rows.slice(0, limit).map(versionFromRow)
  const last = items.at(-1)
  return { items, nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null }
}

export function setNoteVersionPinned(noteId: unknown, versionId: unknown, pinned: unknown): boolean {
  if (typeof noteId !== 'string' || typeof versionId !== 'string' || typeof pinned !== 'boolean') return false
  const target = currentDatabase(); ensureNoteVersionSchema(target)
  return target.prepare('UPDATE note_versions SET pinned=? WHERE id=? AND note_id=?').run(pinned ? 1 : 0, versionId, noteId).changes === 1
}

export function deleteNoteVersion(noteId: unknown, versionId: unknown): boolean {
  if (typeof noteId !== 'string' || typeof versionId !== 'string') return false
  const target = currentDatabase(); ensureNoteVersionSchema(target)
  return target.prepare('DELETE FROM note_versions WHERE id=? AND note_id=? AND pinned=0').run(versionId, noteId).changes === 1
}

export function restoreNoteVersion(noteIdValue: unknown, versionIdValue: unknown): StoredNoteDocument {
  if (typeof noteIdValue !== 'string' || typeof versionIdValue !== 'string') throw new TypeError('Invalid note version')
  const database = currentDatabase(); ensureNoteVersionSchema(database)
  const row = database.prepare('SELECT * FROM note_versions WHERE id=? AND note_id=?').get(versionIdValue, noteIdValue) as Record<string, unknown> | undefined
  if (!row) throw new Error('The note version could not be found')
  const version = versionFromRow(row)
  const currentDocument = loadNoteDocument(noteIdValue)
  captureCurrentNoteVersion(noteIdValue, 'protection', 'Before restore')
  return saveNoteBlockDocument(noteIdValue, {
    document: version.document, markdownProjection: version.markdown,
    plainTextProjection: version.plainText, expectedRevision: currentDocument.revision
  })
}

function versionFromRow(row: Record<string, unknown>): NoteVersion {
  if (row.format !== 'blocks_v1' || typeof row.document_json !== 'string' || !row.document_json) {
    throw new Error('Unsupported note version format')
  }
  const document = parseNoteBlockDocument(JSON.parse(row.document_json) as unknown)
  let assetNames: string[] = []
  try {
    const parsed = JSON.parse(typeof row.asset_manifest_json === 'string' ? row.asset_manifest_json : '[]') as unknown
    if (Array.isArray(parsed)) assetNames = parsed.filter((name): name is string => typeof name === 'string')
  } catch { /* Older or damaged manifests are treated as empty, not as document loss. */ }
  return {
    id: String(row.id), noteId: String(row.note_id), format: 'blocks_v1',
    schemaVersion: Number(row.schema_version) || 1, document, markdown: String(row.markdown || ''),
    plainText: String(row.plain_text || ''), sourceRevision: Number(row.source_revision) || 0,
    kind: row.kind === 'manual' || row.kind === 'protection' ? row.kind : 'automatic',
    name: typeof row.name === 'string' ? row.name : null, pinned: Number(row.pinned) === 1,
    assetNames, missingAssetNames: missingVersionAssetNames(assetNames), createdAt: String(row.created_at)
  }
}
