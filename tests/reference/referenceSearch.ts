import type { NoteReferenceTarget } from '../../src/shared/types'
import { currentDatabase } from '../../src/main/storage/connection'

export function searchNoteReferenceTargets(queryValue: unknown, limitValue: unknown): NoteReferenceTarget[] {
  if (typeof queryValue !== 'string') throw new TypeError('Invalid reference query')
  const query = queryValue.trim()
  const limit = Math.min(30, Math.max(1, Math.floor(Number(limitValue) || 12)))
  const blockLimit = Math.max(1, Math.ceil(limit / 2))
  if (!query) return []
  const target = currentDatabase()
  const blocks = query.length >= 3 ? target.prepare(`
    SELECT f.block_id, f.note_id, nb.text_preview, nb.block_name, c.title,
      trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
    FROM note_blocks_fts f
    JOIN note_blocks nb ON nb.block_id = f.block_id
    JOIN cards c ON c.id = f.note_id
    JOIN boards kb ON kb.id = c.board_id
    LEFT JOIN projects p ON p.id = kb.project_id
    WHERE note_blocks_fts MATCH ?
      AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
    ORDER BY rank LIMIT ?
  `).all(`"${query.replaceAll('"', '""')}"`, blockLimit) as unknown as Array<{
    block_id: string; note_id: string; text_preview: string; block_name: string; title: string; path: string
  }> : target.prepare(`
    SELECT nb.block_id, nb.note_id, nb.text_preview, nb.block_name, c.title,
      trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
    FROM note_blocks nb JOIN cards c ON c.id = nb.note_id
    JOIN boards kb ON kb.id = c.board_id
    LEFT JOIN projects p ON p.id = kb.project_id
    WHERE (nb.text_preview LIKE ? ESCAPE '\\' OR nb.block_name LIKE ? ESCAPE '\\'
      OR nb.aliases_json LIKE ? ESCAPE '\\' OR nb.memo LIKE ? ESCAPE '\\')
      AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
    ORDER BY c.updated_at DESC, nb.note_id, nb.sort LIMIT ?
  `).all(...Array(4).fill(`%${query.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`), blockLimit) as unknown as Array<{
    block_id: string; note_id: string; text_preview: string; block_name: string; title: string; path: string
  }>
  const results: NoteReferenceTarget[] = blocks.map((row) => ({
    targetType: 'note_block', targetId: row.block_id, noteId: row.note_id,
    title: row.block_name || row.title, preview: row.text_preview, path: row.path
  }))
  if (results.length < limit) {
    const cards = target.prepare(`
      SELECT c.id, c.title, c.content, c.card_type,
        trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
      FROM cards_fts f JOIN cards c ON c.rowid = f.rowid
      JOIN boards kb ON kb.id = c.board_id
      LEFT JOIN projects p ON p.id = kb.project_id
      WHERE cards_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal'
        AND c.note_archived_at IS NULL AND c.status <> 'deleted'
      ORDER BY c.updated_at DESC LIMIT ?
    `).all(`"${query.replaceAll('"', '""')}"`, limit - results.length) as unknown as Array<{
      id: string; title: string; content: string; card_type: string; path: string
    }>
    results.push(...cards.map((row) => ({
      targetType: row.card_type === 'note' ? 'note' as const : 'card' as const,
      targetId: row.id,
      noteId: row.card_type === 'note' ? row.id : null,
      title: row.title,
      preview: row.content.slice(0, 180), path: row.path
    })))
  }
  return results
}
