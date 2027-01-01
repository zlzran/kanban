import type { BoardCard } from '../../shared/types'

/** Apply the shared authoritative/legacy card-field invariants for a mutation. */
export function applyCardPatch(card: BoardCard, patch: Partial<BoardCard>, updatedAt: string): BoardCard {
  const statusChanged = patch.status !== undefined && patch.status !== card.status
  const repeatEnabled = patch.repeatEnabled ?? card.repeatEnabled
  const isDirectory = repeatEnabled
    ? true
    : patch.repeatEnabled === false
      ? false
      : patch.isDirectory ?? card.isDirectory
  const cardType = repeatEnabled
    ? 'recurrence_rule'
    : patch.repeatEnabled === false
      ? 'task'
      : patch.cardType ?? (isDirectory ? 'directory' : card.cardType)
  return {
    ...card,
    ...patch,
    executionStatus: patch.status === 'abandoned' ? 'paused'
      : patch.status === 'staged' || patch.status === 'in_progress' || patch.status === 'done'
        ? patch.status
        : card.executionStatus,
    lifecycleStatus: card.lifecycleStatus || 'normal',
    cardType,
    isDirectory,
    statusChangedAt: statusChanged ? updatedAt : patch.statusChangedAt ?? card.statusChangedAt,
    updatedAt
  }
}
