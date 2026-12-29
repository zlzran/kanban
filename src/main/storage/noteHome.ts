import type { DatabaseSync } from 'node:sqlite'
import { homeDocumentId, homeOwner } from '../../shared/noteHome'
import { currentDatabase } from './connection'

// Called inside the write transaction, or as a read-only existence check.
// An owner that disappeared must never turn into a root note in another kanban.
export function homeMetadata(db: DatabaseSync, documentId: string) {
  const owner = homeOwner(documentId)
  if (!owner) return null
  const row = owner.kind === 'directory'
    ? db.prepare(`SELECT c.board_id, c.title, c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id
        WHERE c.id=? AND c.card_type='directory' AND c.lifecycle_status='normal'
          AND c.deleted_at IS NULL AND b.status='active'`).get(owner.id)
    : db.prepare("SELECT id AS board_id,title,updated_at FROM boards WHERE id=? AND status='active' AND project_id IS NOT NULL").get(owner.id)
  if (!row) throw new Error('Missing note home owner')
  return { boardId: String(row.board_id), parentId: owner.kind === 'directory' ? owner.id : null,
    title: String(row.title), updatedAt: String(row.updated_at) }
}

// Read identities only when filtering empty containers. Avoid fetching every
// document (and its potentially large projection) on a project switch.
export function loadNoteHomeIds(projectId: unknown): string[] {
  if (typeof projectId !== 'string' || !projectId) throw new TypeError('Invalid project')
  return currentDatabase().prepare(`SELECT h.id FROM workspace_items h JOIN boards b ON b.id=h.board_id
    WHERE h.id GLOB 'ys-home-v1:*' AND h.card_type='note' AND b.project_id=? AND b.status='active'
      AND h.lifecycle_status='normal' AND h.deleted_at IS NULL`).all(projectId).map(row => String(row.id))
}

// Home titles are derived search/reference labels. Never bump the owner's
// metadata or the block revision for this projection.
export function refreshHomeLabel(db: DatabaseSync, type: 'board' | 'card', id: string): void {
  const board = type === 'board'
  const key = homeDocumentId(board ? 'kanban' : 'directory', id)
  db.prepare(`UPDATE cards SET title=(SELECT title FROM ${board ? 'boards' : 'cards'} WHERE id=?)
    WHERE id=? AND card_type='note'`).run(id, key)
}
