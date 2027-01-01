import type { DatabaseSync } from 'node:sqlite'

// Always run inside the owning note transaction. The preview is local,
// rebuildable and must never advance the metadata concurrency token.
export function refreshNoteProjection(db: DatabaseSync, id: string, markdown: string, updatedAt: string): void {
  if (hasSplitItems(db)) {
    const row = db.prepare('UPDATE notes SET markdown_projection=? WHERE id=? RETURNING 1').get(markdown, id)
    if (!row) throw new Error('Missing note payload')
    db.prepare('UPDATE workspace_items SET updated_at=MAX(updated_at,?) WHERE id=?').run(updatedAt, id)
    return
  }
  // During legacy bootstrap only. Normal opens migrate before writes.
  db.prepare('UPDATE cards SET content=?,updated_at=MAX(updated_at,?) WHERE id=?').run(markdown, updatedAt, id)
}

export function hasSplitItems(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_items'").get())
}

export function hasNote(db: DatabaseSync, id: string): boolean {
  const source = hasSplitItems(db) ? 'workspace_items JOIN notes USING(id)' : 'cards'
  return Boolean(db.prepare(`SELECT 1 FROM ${source} WHERE id=? AND card_type='note'`).get(id))
}
