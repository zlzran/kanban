import type { BoardCard, BoardState, WorkspaceMutationBatch } from '../../../shared/types'
import type { CardEdit } from './cardHistory'
import type { UndoableState } from './history'

type Today = Partial<Pick<BoardState['pageFilterSettings'], 'nowTodayDate' | 'nowTodayCardIds' | 'nowSkippedUntil'>>
type Times = Pick<BoardCard, 'availableAt' | 'dueAt'>
export type HistoryCommand =
  | { kind: 'today'; before: Today; after: Today }
  | { kind: 'calendar'; id: string; before: Times; after: Times }
  | { kind: 'habit'; habitId: string; date: string; note: string; target: number; before: number; after: number }

type Info = { createdAt: number; label: string; detail?: string; projectIds?: string[] }
type Rows = Pick<UndoableState, 'boards' | 'projects' | 'tags'>
export type HistoryEntry = Info & ({ external: HistoryCommand } | { edit: CardEdit } |
  { inverse: UndoableState; forward: UndoableState; rows?: [Rows, Rows] })
type Saved = Info & ({ external: HistoryCommand } | { fields: Array<[string, { before: Partial<BoardCard>; after: Partial<BoardCard> }]> } | { rows: [Rows, Rows] })

// Retain only affected entities. Never persist a page snapshot or use a partial
// set of descendants to undo creation/deletion of an entire container.
export function changedRows(before: UndoableState, after: UndoableState, batch: WorkspaceMutationBatch): [Rows, Rows] | undefined {
  if (batch.appStates || batch.permanentDeletes || batch.projectCreates || batch.boardCreates ||
      batch.tagCreates || batch.projectLifecycles) return
  const ids = new Set([...batch.cards.patches.map(p => p.cardId), ...batch.cards.creates.map(c => c.id),
    ...batch.cards.deletes ?? [], ...(batch.cards.positions ?? []).map(p => p.id)])
  const boardIds = new Set(batch.boards?.map(b => b.boardId))
  const projects = new Set(batch.projects?.map(p => p.projectId))
  const tags = new Set(batch.tags?.map(t => t.tagId))
  for (const state of [before, after]) {
    for (const board of state.boards) {
      if (!ids.size) break
      if (board.cards.some(c => ids.has(c.id))) boardIds.add(board.id)
    }
  }
  const pick = (state: UndoableState): Rows => ({
    projects: state.projects.filter(p => projects.has(p.id)),
    tags: state.tags.filter(t => tags.has(t.id)),
    boards: state.boards.filter(b => boardIds.has(b.id)).map(b => ({ ...b, cards: b.cards.filter(c => ids.has(c.id)) }))
  })
  const left = pick(before)
  const right = pick(after)
  if (left.boards.length !== boardIds.size || right.boards.length !== boardIds.size) return
  return [left, right]
}

const cache = new WeakMap<HistoryEntry, string>()
export function invalidateHistoryEntry(entry: HistoryEntry): void { cache.delete(entry) }
function encode(entry: HistoryEntry): string | undefined {
  const cached = cache.get(entry)
  if (cached) return cached
  const { createdAt, label, detail, projectIds } = entry
  const info = { createdAt, label, detail, projectIds }
  const value: Saved | undefined = 'external' in entry ? { ...info, external: entry.external }
    : 'edit' in entry ? { ...info, fields: [...entry.edit.fields] }
      : entry.rows ? { ...info, rows: entry.rows } : undefined
  if (!value) return
  const data = JSON.stringify(value)
  cache.set(entry, data)
  return data
}

export function packHistory(undo: HistoryEntry[], redo: HistoryEntry[]): string | null {
  let budget = 4_000_000
  let remaining = 100
  function pack(stack: HistoryEntry[]) {
    const result: string[] = []
    for (let i = stack.length - 1; i >= 0 && remaining > 0; i--) {
      const data = encode(stack[i])
      if (!data) continue
      if (data.length > budget) break
      remaining--
      budget -= data.length
      result.push(data)
    }
    return result.reverse().join(',')
  }
  const left = pack(undo)
  const right = pack(redo)
  return left || right ? '{"undo":[' + left + '],"redo":[' + right + ']}' : null
}

export function unpackHistory(data: string, current: UndoableState) {
  const parsed = JSON.parse(data) as { undo: Saved[]; redo: Saved[] }
  if (!Array.isArray(parsed.undo) || !Array.isArray(parsed.redo) || parsed.undo.length + parsed.redo.length > 100) {
    throw new Error('Invalid local history')
  }
  function unpack(items: Saved[]): HistoryEntry[] {
    return items.slice(-100).map(item => {
      if (!Number.isFinite(item.createdAt) || typeof item.label !== 'string') throw new Error('Invalid history entry')
      if ('fields' in item) {
        const { fields, ...info } = item
        return { ...info, edit: { fields: new Map(fields), mergeKey: null } }
      }
      if ('rows' in item) {
        const [before, after] = item.rows
        return { ...item, inverse: { ...current, ...before }, forward: { ...current, ...after } }
      }
      if (!['habit', 'today', 'calendar'].includes(item.external.kind)) throw new Error('Invalid command')
      return item
    })
  }
  return { undo: unpack(parsed.undo), redo: unpack(parsed.redo) }
}
