import { displayLocationPath, isInboxBoardId } from '../../shared/constants/specialIds'
import { mainLocalize } from '../system/localize'
import { lstatSync } from 'node:fs'
import type { LibraryEntry, LibraryQuery } from '../../shared/noteLibrary'
import { currentDatabase } from './connection'
import { resolveNoteImage } from './databaseManager'
import { homeOwner } from '../../shared/noteHome'
import type { NoteBlock, NoteBlockDocument } from '../../shared/types'

export function imageNames(json: string): string[] {
  return [
    ...new Set(
      Array.from(
        json.matchAll(/yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpe?g|gif|webp|avif))\b/g),
        (m) => m[1]
      )
    )
  ]
}

export function noteLibrary({ projectId, mode }: LibraryQuery): LibraryEntry[] {
  const db = currentDatabase()
  const rows = db
    .prepare(
      `WITH RECURSIVE visible(id,board_id,parent_id,title,card_type,updated_at,path,depth) AS (
    SELECT c.id,c.board_id,c.parent_id,c.title,c.card_type,c.updated_at,b.title,0
    FROM cards c JOIN boards b ON c.board_id=b.id JOIN projects p ON p.id=b.project_id
    WHERE p.id=? AND p.deleted_at IS NULL AND p.archived_at IS NULL AND b.status='active'
      AND c.parent_id IS NULL AND c.lifecycle_status='normal' AND c.deleted_at IS NULL AND c.note_archived_at IS NULL
    UNION ALL
    SELECT c.id,c.board_id,c.parent_id,c.title,c.card_type,c.updated_at,v.path||' / '||v.title,v.depth+1
    FROM cards c JOIN visible v ON v.id=c.parent_id AND v.board_id=c.board_id
    WHERE v.depth<32 AND c.lifecycle_status='normal' AND c.deleted_at IS NULL AND c.note_archived_at IS NULL
  ) SELECT v.id,v.board_id boardId,v.parent_id parentId,v.title,v.card_type kind,v.path,b.title board,v.updated_at updated,
    json_extract(d.document_json,'$.blocks[0].props.noteFields') fields, CASE WHEN ? <> 'index' THEN d.document_json END AS documentJson
    FROM visible v JOIN boards b ON b.id=v.board_id LEFT JOIN note_documents d ON d.note_id=v.id
    WHERE v.card_type IN ('note','directory','task') ORDER BY v.updated_at DESC`
    )
    .all(projectId, mode)
  const inbox = mainLocalize('收件箱', 'Inbox')
  const names = new Map(rows.map((r) => [r.id, r.title]))
  return rows.map(({ documentJson, ...row }) => {
    const owner = homeOwner(String(row.id))
    const board = isInboxBoardId(String(row.boardId)) ? inbox : String(row.board)
    const item = {
      ...row,
      board,
      path: displayLocationPath(String(row.path), inbox),
      title: owner ? (owner.kind === 'kanban' ? board : names.get(owner.id)) : row.title,
      fields: typeof row.fields === 'string' && row.fields.startsWith('{') ? JSON.parse(row.fields) : null,
      blocks: [],
      assets: []
    } as unknown as LibraryEntry
    if (item.kind !== 'note' || mode === 'index') return item
    const json = String(documentJson || '{}')
    if (mode === 'assets')
      item.assets = imageNames(json).map((name) => {
        const path = resolveNoteImage(name)
        const stat = path && lstatSync(path, { throwIfNoEntry: false })
        return { name, size: stat && stat.isFile() ? stat.size : null }
      })
    if (mode === 'search') {
      const visit = (block: NoteBlock): void => {
        const text = (block.content || []).map((i) => (i.type === 'text' ? i.text : '\n')).join('')
        const aliases = [block.metadata?.name, ...(block.metadata?.aliases || [])].filter((x): x is string => !!x)
        if (text || aliases.length) item.blocks.push({ id: block.id, text, aliases })
        block.children?.forEach(visit)
      }
      ;(JSON.parse(json) as NoteBlockDocument).blocks?.forEach(visit)
    }
    return item
  })
}
