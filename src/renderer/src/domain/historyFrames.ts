import type { BoardState } from '../../../shared/types'

export type HistoryFrame = { state: BoardState | null }
type Edit = { before: BoardState; after: BoardState }

// Only new frames are linked. Abandoned renders are collectible and committing
// a frame cuts its incoming link, so this is not a second undo stack.
const parents = new WeakMap<HistoryFrame, HistoryFrame>()

export function nextFrame(parent: HistoryFrame, state: BoardState | null): HistoryFrame {
  if (state === parent.state) return parent
  const frame = { state }
  parents.set(frame, parent)
  return frame
}

export function committedEdits(previous: HistoryFrame | null, frame: HistoryFrame): Edit[] {
  let cursor = parents.get(frame)
  parents.delete(frame)
  if (!previous?.state || !frame.state || previous === frame) return []
  if (previous.state.deferredHydrationVersion === frame.state.deferredHydrationVersion) {
    return [{ before: previous.state, after: frame.state }]
  }
  const edits: Edit[] = []
  let end = frame.state
  let after = end
  while (cursor?.state) {
    const before = cursor.state
    if (before.deferredHydrationVersion !== after.deferredHydrationVersion) {
      if (after !== end) edits.push({ before: after, after: end })
      end = before
    }
    if (cursor === previous) {
      if (before !== end) edits.push({ before, after: end })
      return edits.reverse()
    }
    after = before
    cursor = parents.get(cursor)
  }
  // A rebase without a common committed parent cannot safely infer deletion.
  return []
}
