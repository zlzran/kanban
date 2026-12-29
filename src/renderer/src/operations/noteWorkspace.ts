import type { BoardCard, CreateNotesCommand, NoteMetadataCommand } from '../../../shared/types'
import type { Note } from '../../../shared/types/note'
import { noteWorkspaceRow } from '../domain/noteWorkspaceProjection'
import { mergeCommittedCards } from '../domain/mergeCommittedCards'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'
import type { BoardAppOperationsCtx } from './boardAppOperations'

interface Dependencies {
  renameDirectory(item: BoardCard, title: string): Promise<boolean>
  applyAuthoritativeCard(item: BoardCard): void
  reconcileCardFromStorage(id: string): Promise<void>
  moveItem(id: string, board: string, before?: string | null, parent?: string | null): Promise<boolean>
  maxDepth: number
}

// Keep compatibility rows and shared workspace caches outside note commands.
export function createNoteWorkspace(ctx: BoardAppOperationsCtx, deps: Dependencies) {
  async function move(item: Note, board: string, before?: string | null, parent?: string | null) {
    const active = captureWorkspaceGuard()
    const id = item.id
    const residentIds = new Set([id])
    if (item.boardId !== board) {
      for (const key of residentIds) {
        for (const child of ctx.childrenByParentId.get(key) ?? []) residentIds.add(child.id)
      }
    }
    const result = await workspaceRepository.moveNote({
      id, sourceBoardId: item.boardId, sourceParentId: item.parentId, sourceSort: item.sort,
      boardId: board, parentId: parent ?? null, beforeId: before ?? null
    }, [...residentIds])
    if (active() && result.status === 'applied') {
      const versions = new Map(result.changed.map(row => [row.id, row.version]))
      const refreshed = new Map(result.refreshed.map(row => [row.id, row]))
      ctx.setState(current => {
        if (!current || !active()) return current
        const old = current.boards.find(candidate => candidate.id === item.boardId)
        const moved = (old?.cards ?? []).filter(row => versions.has(row.id)).map(row => {
          const version = versions.get(row.id)!
          const saved = refreshed.get(row.id)
          if (saved && saved.metadataVersion >= version) return noteWorkspaceRow(saved)
          if ((row.recordVersion ?? 0) >= version) return row
          // A concurrent rename may have advanced the version before the move.
          // Never assign an unseen metadata version to a stale local title.
          return { ...row, boardId: board, recordVersion: row.recordVersion === version - 1 ? version : row.recordVersion,
            ...(row.id === id ? { parentId: parent ?? null, sort: result.sort } : {}) }
        })
        return { ...current, boards: mergeCommittedCards(current.boards, moved, [], () => item.boardId),
          incrementalPersistenceVersion: (current.incrementalPersistenceVersion ?? 0) + 1 }
      })
    }
    return result.status
  }

  return {
    move,
    maxDepth: deps.maxDepth,
    entry: (id: string) => ctx.noteEntriesById.get(id) ?? null,
    notice: (message: string) => ctx.showImportantNotice(message),
    hierarchyChanged: (ids: Array<string | null | undefined>) => ctx.onCardHierarchyChanged(ids),
    reload: deps.reconcileCardFromStorage,
    moveDirectory: deps.moveItem,
    renameDirectory(id: string, title: string) {
      const item = ctx.cardsById.get(id)
      if (!item || ctx.noteEntriesById.get(id)?.kind !== 'directory') return Promise.resolve(false)
      return deps.renameDirectory(item, title)
    },
    canCreate(boardId: string) {
      return Boolean(ctx.state?.boards.some(item => item.id === boardId))
    },
    async create(command: CreateNotesCommand, edit: boolean) {
      const requestInlineEdit = ctx.requestInlineEdit
      const active = captureWorkspaceGuard()
      const created = await workspaceRepository.createNotes(command)
      if (!active()) return false
      ctx.setState(current => current && active() ? {
        ...current, boards: mergeCommittedCards(current.boards, created.map(noteWorkspaceRow), [], id => ctx.boardIdByCardId.get(id))
      } : current)
      if (command.parentId) ctx.onCardHierarchyChanged([command.parentId])
      if (edit) {
        requestInlineEdit(command.entries[0].id, 'title')
      }
      return true
    },
    async commit(id: string, command: NoteMetadataCommand, version: number) {
      const active = captureWorkspaceGuard()
      const result = await workspaceRepository.updateNoteMetadata(id, command, version)
      if (active()) deps.applyAuthoritativeCard(noteWorkspaceRow(result.note))
      return result.status
    },
    async unfinishedChildren(id: string) {
      return (await workspaceRepository.loadCardHierarchySummary(id)).unfinishedDescendantCount
    }
  }
}

export type NoteWorkspace = ReturnType<typeof createNoteWorkspace>
