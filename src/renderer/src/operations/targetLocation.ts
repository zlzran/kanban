import type { Board, BoardCard, Project } from '../../../shared/types'
import { lifecycleStatusOf } from '../../../shared/utils/cardModel'
import type { BoardAppOperations } from './boardAppOperations'
import { captureWorkspaceGuard } from '../platform/electronWorkspaceRepository'

export type LocationKind = 'card' | 'board' | 'project' | 'global'

// Every source shares one request sequence. A late read cannot redirect a newer visit.
export function createTargetLocator() {
  let serial = 0
  return {
    cancel() { serial++ },
    async locate(resolve: (current: () => boolean) => Promise<boolean>, failed: (missing: boolean) => void) {
      const request = ++serial
      const active = captureWorkspaceGuard()
      const current = () => request === serial && active()
      try {
        if (!await resolve(current) && current()) failed(true)
      } catch {
        if (current()) failed(false)
      }
    }
  }
}

export function canRevealBranch(cards: BoardCard[], target: BoardCard): boolean {
  const branch = new Map(cards.map(item => [item.id, item]))
  const visited = new Set<string>()
  let card: BoardCard | undefined = target
  while (card) {
    if (visited.has(card.id) || lifecycleStatusOf(card) !== 'normal') return false
    if (!card.parentId) return true
    visited.add(card.id)
    card = branch.get(card.parentId)
  }
  return false
}

export function bindTargetLocation(
  locator: ReturnType<typeof createTargetLocator>,
  ops: Pick<BoardAppOperations, 'locateProjectTask' | 'openSearchResult'>,
  boards: readonly Board[], projects: ReadonlyMap<string, Project>, retain: (board: Board) => void,
  openRecords: () => void, failed: (missing: boolean) => void
) {
  return (id: string, kind: LocationKind = 'card'): void => {
    void locator.locate(async current => {
      if (kind === 'global') {
        openRecords()
        return true
      }
      if (kind === 'card') return ops.locateProjectTask(id, current, retain)
      const board = kind === 'board' ? boards.find(b => b.id === id && b.status === 'active') : undefined
      const project = projects.get(kind === 'project' ? id : board?.projectId || '')
      if (!project || project.deletedAt || project.archivedAt) return false
      ops.openSearchResult({ id, type: kind, title: board?.title ?? project.title, content: '', lifecycle: 'active',
        projectId: project.id, boardId: board?.id ?? null, cardStatus: null, cardKind: null, updatedAt: null, navigable: true })
      return true
    }, failed)
  }
}
