import type { DatabaseSync } from 'node:sqlite'
import type { NoteOutlinePage, NotePath, CreateNotesCommand, MoveNoteCommand, MoveNoteResult, NoteOutlineQuery } from '../../shared/types'
import { INBOX_BOARD_ID, isProjectInboxBoardId } from '../../shared/constants'
import { newCard } from '../../shared/normalizers/state'
import { currentDatabase, inImmediateTransaction } from './connection'
import { readNoteSnapshots, readOutlineSnapshots } from './noteSnapshots'
import { loadProjectBoardShells } from './reader'
import { createCards } from './writer'
import { enqueueSyncChange } from './syncOutbox'

const maxDepth = 20
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const nullableId = (value: unknown) => value === null || id(value)
const visible = "card_type IN ('note','directory') AND deleted_at IS NULL AND lifecycle_status='normal' AND status<>'deleted' AND note_archived_at IS NULL"

// One bounded root-to-entry path, with no neighboring task branches or execution checks.
export function loadNotePath(entryId: unknown): NotePath | null {
  if (!id(entryId)) throw new TypeError('Invalid outline entry')
  const db = currentDatabase()
  const path = db.prepare(`WITH RECURSIVE path(id, parent_id, board_id, depth) AS (
    SELECT id, parent_id, board_id, 1 FROM workspace_items WHERE id=? AND ${visible}
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.board_id, path.depth+1
      FROM workspace_items parent JOIN path ON parent.id=path.parent_id AND parent.board_id=path.board_id
      WHERE path.depth<? AND ${visible}
  )
  SELECT path.id, path.parent_id, path.board_id, b.project_id
    FROM path JOIN boards b ON b.id=path.board_id
    WHERE b.status='active' ORDER BY path.depth DESC`).all(entryId, maxDepth)
  const root = path[0]
  if (!root || root.parent_id !== null || typeof root.project_id !== 'string' || path.at(-1)?.id !== entryId) return null
  const [shell] = loadProjectBoardShells(root.project_id, String(root.board_id))
  if (!shell) return null
  return { board: shell, entries: readOutlineSnapshots(db, path.map(row => String(row.id))) }
}

export function loadNoteOutlinePage(input: unknown): NoteOutlinePage {
  const query = input as NoteOutlineQuery
  if (!query?.target || typeof query.target !== 'object') throw new TypeError('Invalid outline target')
  const { target, cursor } = query
  if (cursor !== null && (!id(cursor?.id) || !Number.isFinite(cursor.sort))) throw new TypeError('Invalid outline cursor')
  const limit = Number.isInteger(query.limit) ? Math.max(1, Math.min(query.limit, 100)) : 30
  const db = currentDatabase()
  const parentId = 'parentId' in target ? target.parentId : null
  if (!nullableId(parentId)) throw new TypeError('Invalid parent')
  const boardId = parentId ? db.prepare(`SELECT board_id FROM workspace_items WHERE id=? AND ${visible}`).get(parentId)?.board_id
    : 'boardId' in target ? target.boardId : null
  if (!id(boardId)) throw new TypeError('Invalid outline kanban')
  const where = `board_id=? AND parent_id IS ? AND id NOT GLOB 'ys-home-v1:*' AND ${visible}`
  const rows = db.prepare(`SELECT id, sort FROM workspace_items WHERE ${where} ${cursor ? 'AND (sort,id) > (?,?)' : ''} ORDER BY sort,id LIMIT ?`)
    .all(boardId, parentId, ...(cursor ? [cursor.sort, cursor.id] : []), limit + 1) as Array<{ id: string; sort: number }>
  const rootCount = Number(db.prepare('SELECT COUNT(*) AS n FROM workspace_items WHERE ' + where).get(boardId, parentId)?.n)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return { boardId, rootCount, entries: readOutlineSnapshots(db, page.map(row => row.id)),
    nextCursor: rows.length > limit && last ? { id: last.id, sort: last.sort } : null }
}

function placement(db: DatabaseSync, command: CreateNotesCommand | MoveNoteCommand, height: number) {
  const { boardId, parentId, beforeId } = command
  const moving = 'sourceBoardId' in command
  const board = db.prepare("SELECT execution_mode,project_id FROM boards WHERE id=? AND status='active'").get(boardId)
  if (!board && (moving || (boardId !== INBOX_BOARD_ID && !isProjectInboxBoardId(boardId))
    || db.prepare('SELECT 1 FROM boards WHERE id=?').get(boardId))) return null
  let serial = board?.execution_mode === 'serial'
  const seen = new Set<string>()
  const read = db.prepare(`SELECT parent_id,status,child_mode FROM cards WHERE id=? AND board_id=? AND ${visible}`)
  for (let next = parentId; next;) {
    if (seen.has(next) || (moving && next === command.id) || seen.size + height >= maxDepth) return null
    seen.add(next)
    const parent = read.get(next, boardId)
    if (!parent || (!moving && parent.status === 'done')) return null
    if (next === parentId) serial = parent.child_mode === 'serial'
    next = parent.parent_id as string | null
  }
  const scope = 'board_id=? AND parent_id IS ? AND id<>?'
  const args = [boardId, parentId, moving ? command.id : '']
  const count = moving ? 1 : command.entries.length
  if (beforeId) {
    const before = db.prepare(`SELECT sort FROM workspace_items WHERE ${scope} AND id=? AND ${visible}`).get(...args, beforeId)
    if (!before) return null
    const previous = db.prepare(`SELECT sort FROM workspace_items WHERE ${scope} AND (sort,id)<(?,?) ORDER BY sort DESC,id DESC LIMIT 1`)
      .get(...args, before.sort, beforeId)
    const end = Number(before.sort)
    const start = previous ? Number(previous.sort) : end - count - 1
    return { sort: start + (end - start) / (count + 1), step: (end - start) / (count + 1) }
  }
  const append = moving || serial
  const edge = db.prepare(`SELECT sort FROM workspace_items WHERE ${scope} ORDER BY sort ${append ? 'DESC' : 'ASC'} LIMIT 1`).get(...args)
  return { sort: append ? Number(edge?.sort ?? -1) + 1 : Number(edge?.sort ?? 0) - count, step: 1 }
}

export function createNotes(input: unknown): import('../../shared/types').NoteSnapshot[] {
  const command = input as CreateNotesCommand
  if (!id(command?.boardId) || !nullableId(command.parentId) || !nullableId(command.beforeId)
    || !Array.isArray(command.entries) || !command.entries.length || command.entries.length > 500
    || command.entries.some(entry => !id(entry?.id) || typeof entry.title !== 'string' || typeof entry.text !== 'string')) {
    throw new TypeError('Invalid note creation')
  }
  const db = currentDatabase()
  return inImmediateTransaction(db, () => {
    const order = placement(db, command, 1)
    if (!order) throw new Error('Invalid note placement')
    const notes = command.entries.map((entry, index) => ({
      ...newCard(command.boardId, command.parentId, 'note'), id: entry.id, title: entry.title || '未命名',
      titleAutoGenerated: !entry.title, sort: order.sort + index * order.step
    }))
    createCards(notes, new Map(command.entries.map(entry => [entry.id, entry.text])))
    return readNoteSnapshots(db, notes.map(note => note.id))
  })
}

export function moveNote(input: unknown): MoveNoteResult {
  const command = input as MoveNoteCommand
  if (!id(command?.id) || !id(command.sourceBoardId) || !id(command.boardId) || !Number.isFinite(command.sourceSort)
    || !nullableId(command.sourceParentId) || !nullableId(command.parentId) || !nullableId(command.beforeId)) throw new TypeError('Invalid note move')
  const db = currentDatabase()
  return inImmediateTransaction(db, () => {
    const { id: root, boardId, parentId, sourceBoardId } = command
    const current = db.prepare(`SELECT board_id,parent_id,sort FROM workspace_items WHERE id=? AND card_type='note' AND ${visible}`).get(root)
    if (!current || current.board_id !== sourceBoardId || current.parent_id !== command.sourceParentId || current.sort !== command.sourceSort) {
      return { status: 'conflict' }
    }
    // Include soft-deleted children; a later restore must preserve the branch.
    const tree = db.prepare(`WITH RECURSIVE branch(id,depth) AS (
      SELECT ?,1 UNION ALL SELECT child.id,branch.depth+1 FROM workspace_items child JOIN branch ON child.parent_id=branch.id
      WHERE branch.depth<=?
    ) SELECT MAX(depth) height,
      MAX(card_type<>'note' OR board_id<>?) invalid FROM branch JOIN workspace_items USING(id)`)
      .get(root, maxDepth, sourceBoardId)!
    if (tree.invalid || Number(tree.height) > maxDepth) return { status: 'invalid' }
    const order = placement(db, command, Number(tree.height))
    if (!order) return { status: 'invalid' }
    const cross = boardId !== sourceBoardId
    const changed: Array<{ id: string; version: number }> = []
    const updatedAt = new Date().toISOString()
    const patch: Record<string, unknown> = {}
    if (cross) patch.boardId = boardId
    if (parentId !== current.parent_id) patch.parentId = parentId
    if (order.sort !== current.sort) patch.sort = order.sort
    if (Object.keys(patch).length) {
      const row = db.prepare(`UPDATE workspace_items SET board_id=?,parent_id=?,sort=?,updated_at=?,record_version=record_version+1
        WHERE id=? RETURNING record_version`).get(boardId, parentId, order.sort, updatedAt, root)!
      enqueueSyncChange(db, 'card', root, 'patch', { ...patch, updatedAt })
      changed.push({ id: root, version: Number(row.record_version) })
    }
    if (cross) {
      const rows = db.prepare(`WITH RECURSIVE children(id) AS (
        SELECT id FROM workspace_items WHERE parent_id=? UNION ALL SELECT i.id FROM workspace_items i JOIN children ON i.parent_id=children.id
      ) UPDATE workspace_items SET board_id=?,updated_at=?,record_version=record_version+1
        WHERE id IN (SELECT id FROM children) RETURNING id,record_version`).all(root, boardId, updatedAt)
      for (const row of rows) {
        enqueueSyncChange(db, 'card', String(row.id), 'patch', { boardId, updatedAt })
        changed.push({ id: String(row.id), version: Number(row.record_version) })
      }
    }
    return { status: 'applied', sort: order.sort, changed }
  })
}
