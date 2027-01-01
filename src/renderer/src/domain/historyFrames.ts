import type { BoardState } from '../../../shared/types'

export type HistoryFrame = { state: BoardState | null }
type Edit = { before: BoardState; after: BoardState }

// A dispatch keeps its identity across React priority replays. Only committed
// renders consume dispatches. Abandoned frames and finished updates can be GC'd.
const steps = new WeakMap<HistoryFrame, { parent: HistoryFrame; dispatch: object; ignored: boolean }>()
const recorded = new WeakSet<object>()

export function nextFrame(parent: HistoryFrame, state: BoardState | null, dispatch: object = {}, ignored = false): HistoryFrame {
  if (state === parent.state) return parent
  const frame = { state }
  steps.set(frame, { parent, dispatch, ignored })
  return frame
}

export function committedEdits(previous: HistoryFrame | null, frame: HistoryFrame): Edit[] {
  if (previous === frame) return []
  let cursor = frame
  const edits: Edit[] = []
  let end = frame.state
  let replay = false
  while (cursor !== previous) {
    const step = steps.get(cursor)
    if (!step) break
    const { parent, dispatch } = step
    const alreadyApplied = recorded.has(dispatch)
    recorded.add(dispatch)
    replay ||= alreadyApplied
    const before = parent.state
    const after = cursor.state
    if (!before || !after) {
      end = null
      break
    }
    if (step.ignored || alreadyApplied || before.deferredHydrationVersion !== after.deferredHydrationVersion) {
      if (end && after !== end) edits.push({ before: after, after: end })
      end = before
    }
    cursor = parent
  }
  steps.delete(frame)
  // Without a shared frame or replayed dispatch, there is no safe baseline.
  if (!previous?.state || !end || !cursor.state || (cursor !== previous && !replay)) return []
  if (cursor.state !== end) edits.push({ before: cursor.state, after: end })
  return edits.reverse()
}
