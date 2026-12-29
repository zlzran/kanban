import type { DataManagementPage, ManagedNoteTarget, NoteLocationOwner } from '../../shared/types/search'
import { currentDatabase, inImmediateTransaction } from './connection'
import { enqueueSyncChange } from './syncOutbox'
import { permanentlyDelete } from './writer'

const identity = `SELECT w.id, w.record_version AS version, d.revision,
  CASE WHEN w.lifecycle_status='deleted' OR w.status='deleted' OR w.deleted_at IS NOT NULL THEN 'deleted'
    WHEN w.lifecycle_status='archived' OR w.note_archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS lifecycle
  FROM workspace_items w LEFT JOIN note_documents d ON d.note_id=w.id WHERE w.card_type='note'`

// Both SQLite and Kernel pages retain their existing pagination and sync identities.
export function attachManagedNotes(page: DataManagementPage): DataManagementPage {
  const rows = page.located ? [...page.records, page.located] : page.records
  const ids = [...new Set(rows.filter(row => row.type === 'card').map(row => row.id))]
  if (!ids.length) return page
  const notes = currentDatabase().prepare(`${identity} AND w.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as unknown as ManagedNoteTarget[]
  const byId = new Map(notes.map(note => [note.id, note]))
  for (const row of rows) {
    const note = row.type === 'card' && byId.get(row.id)
    if (note) row.noteTarget = { ...note, lifecycle: row.lifecycle }
  }
  return page
}

export function manageNote(action: unknown, input: unknown): boolean {
  const target = input as ManagedNoteTarget
  if ((action !== 'restore' && action !== 'purge') || typeof target?.id !== 'string' || !target.id
    || !Number.isSafeInteger(target.version) || !['deleted', 'archived'].includes(target.lifecycle)
    || (action === 'purge' && target.lifecycle !== 'deleted')) return false
  const db = currentDatabase()
  return inImmediateTransaction(db, () => {
    const row = db.prepare(identity + ' AND w.id=?').get(target.id)
    if (!row || row.lifecycle !== target.lifecycle || row.version !== target.version || row.revision !== target.revision) return false
    if (action === 'purge') return permanentlyDelete('card', target.id)

    // Descendants inherit visibility. Never restore an independently deleted child.
    const now = new Date().toISOString()
    db.prepare(`UPDATE workspace_items SET lifecycle_status='normal', deleted_at=NULL, note_archived_at=NULL,
      status=CASE WHEN status='deleted' AND status_before_delete IN ('done','abandoned','staged','in_progress')
        THEN status_before_delete WHEN execution_status='paused' THEN 'abandoned' ELSE execution_status END,
      execution_status=CASE WHEN status='deleted' AND status_before_delete='abandoned' THEN 'paused'
        WHEN status='deleted' AND status_before_delete IN ('done','staged','in_progress') THEN status_before_delete ELSE execution_status END,
      status_before_delete=NULL, status_changed_at=NULL,
      record_version=record_version+1, updated_at=? WHERE id=?`).run(now, target.id)
    enqueueSyncChange(db, 'card', target.id, 'patch', { restoredAt: now })
    return true
  })
}

// Return the closest explicit owner without hydrating a deleted branch.
export function locateInactiveNote(id: unknown, lifecycle: unknown): NoteLocationOwner | null {
  if (typeof id !== 'string' || !id || (lifecycle !== 'archived' && lifecycle !== 'deleted')) return null
  const rows = currentDatabase().prepare(`WITH RECURSIVE path(id,parent_id,board_id) AS (
    SELECT id,parent_id,board_id FROM workspace_items WHERE id=? AND card_type='note'
    UNION
    SELECT w.id,w.parent_id,w.board_id FROM workspace_items w JOIN path ON w.id=path.parent_id AND w.board_id=path.board_id
    WHERE w.card_type IN ('directory','note')
  )
  SELECT c.id,COALESCE(n.title,folder.title,'') AS title,c.parent_id,
    CASE WHEN c.lifecycle_status='deleted' OR c.status='deleted' OR c.deleted_at IS NOT NULL THEN 'deleted'
      WHEN c.lifecycle_status='archived' OR c.note_archived_at IS NOT NULL THEN 'archived' END AS lifecycle,
    b.id AS boardId,b.title AS boardTitle,b.status AS boardStatus,b.deleted_at AS boardDeleted,
    p.id AS projectId,p.title AS projectTitle,p.deleted_at AS projectDeleted,p.archived_at AS projectArchived
  FROM path JOIN workspace_items c ON path.id=c.id
  LEFT JOIN notes n ON n.id=c.id LEFT JOIN directories folder ON folder.id=c.id
  JOIN boards b ON b.id=path.board_id LEFT JOIN projects p ON p.id=b.project_id`).all(id)
  const byId = new Map(rows.map(item => [item.id, item]))
  const start = byId.get(id)
  if (!start) return null
  for (let item = start; item;) {
    if (item.lifecycle === lifecycle) return { type: 'card', id: String(item.id), title: String(item.title), lifecycle }
    byId.delete(item.id)
    if (item.parent_id === null) break
    const parent = byId.get(item.parent_id)
    if (!parent) return null
    item = parent
  }
  if ((start.boardDeleted ? 'deleted' : start.boardStatus) === lifecycle)
    return { type: 'board', id: String(start.boardId), title: String(start.boardTitle), lifecycle }
  if (start.projectId && (lifecycle === 'deleted' ? start.projectDeleted : start.projectArchived))
    return { type: 'project', id: String(start.projectId), title: String(start.projectTitle), lifecycle }
  return null
}
