import type { NoteSearchHit, SearchResult } from '../../../shared/types/search'

export function noteSearchHit(result: SearchResult): NoteSearchHit | null {
  if (result.type !== 'card' || result.cardKind !== 'note') return null
  const { id, title, content, lifecycle, projectId, boardId, updatedAt } = result
  return { type: 'note', id, title, content, lifecycle, projectId, boardId, updatedAt }
}

export function searchPresentation(result: SearchResult): SearchResult | NoteSearchHit {
  return noteSearchHit(result) ?? result
}
