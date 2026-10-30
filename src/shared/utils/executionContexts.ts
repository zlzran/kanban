import type { BoardCard, CardExecutionContext, ChildMode, RemoteEntityChange } from '../types'

export interface ExecutionCheck {
  status: 'loading' | 'error'
  retry: () => void
  classified?: boolean
}

/**
 * Only fields that can change a card's execution classification belong here.
 * SQLite record versions also advance for presentation/statistics writes such
 * as focus totals; using the record version as this stamp makes an otherwise
 * instant focus completion flash the execution loading control.
 */
export function executionContextCardStamp(card: BoardCard): string {
  return JSON.stringify([
    card.id,
    card.boardId,
    card.parentId,
    card.status,
    card.executionStatus,
    card.lifecycleStatus,
    card.cardType,
    card.availableAt,
    card.sort,
    card.generatedByRuleId,
    card.repeatInstance
  ])
}

/** Parallel root tasks can be classified locally unless their start is still in the future. */
export function requiresExecutionContext(
  card: BoardCard,
  boardExecutionMode: ChildMode | undefined,
  minuteNow: number
): boolean {
  if (card.status !== 'in_progress') return false
  if (card.parentId || boardExecutionMode !== 'parallel') return true
  if (!card.availableAt) return false
  const availableAt = new Date(card.availableAt).getTime()
  return !Number.isFinite(availableAt) || availableAt > minuteNow
}

const executionMetadataOnlyFields = new Set(['content', 'flagged', 'tagIds', 'referenceCount', 'focusMinutes', 'pomodoroCount', 'sourceNoteMissing'])

/** Dependency changes matter even when the displayed card itself is unchanged. */
export function executionChangesAffectCards(
  changes: RemoteEntityChange[], cards: BoardCard[], contexts: Record<string, CardExecutionContext> | null
): boolean {
  const boardIds = new Set(cards.map((card) => card.boardId))
  const relatedIds = new Set(cards.map((card) => card.id))
  for (const context of Object.values(contexts || {})) {
    for (const card of context.board.cards) relatedIds.add(card.id)
    for (const dependency of context.unfinishedDependencies) relatedIds.add(dependency.id)
  }
  return changes.some((change) => {
    // Text/focus-only writes cannot change execution eligibility. Unknown or
    // structural fields remain conservative (including remote snake_case fields).
    if (change.fields?.length && change.fields.every((field) => executionMetadataOnlyFields.has(field))) return false
    if (change.entityType === 'project') return true
    if (change.entityType === 'board') return boardIds.has(change.entityId)
    if (change.entityType === 'card_relation') return true
    if (change.entityType !== 'card') return false
    // A completed cross-kanban prerequisite is absent from unfinishedDependencies.
    // Reopening it can block a consumer again, even with an unchanged target.
    if (!change.fields?.length || change.fields.some((field) => ['*', 'status', 'executionStatus', 'execution_status', 'lifecycleStatus', 'lifecycle_status', 'deletedAt', 'deleted_at'].includes(field))) return true
    // Deletions/moves may omit the old kanban. Missing scope is not irrelevance.
    return !change.boardId || boardIds.has(change.boardId) || relatedIds.has(change.entityId)
  })
}

export function unresolvedExecutionContextCardIds(
  cards: BoardCard[],
  contexts: Record<string, CardExecutionContext> | null
): Set<string> {
  if (contexts !== null) return new Set()
  return new Set(cards.filter((card) => card.status === 'in_progress').map((card) => card.id))
}

export function executionContextBatches(ids: string[], limit = 120): string[][] {
  const boundedLimit = Math.max(1, Math.floor(limit))
  const uniqueIds = [...new Set(ids.filter(Boolean))]
  const result: string[][] = []
  for (let index = 0; index < uniqueIds.length; index += boundedLimit) {
    result.push(uniqueIds.slice(index, index + boundedLimit))
  }
  return result
}

export function replaceExecutionContexts(
  current: Record<string, CardExecutionContext>,
  refreshedIds: Iterable<string>,
  replacements: Record<string, CardExecutionContext>
): Record<string, CardExecutionContext> {
  const next = { ...current }
  for (const id of refreshedIds) delete next[id]
  return Object.assign(next, replacements)
}
